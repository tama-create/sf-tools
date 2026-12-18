/**
 * sft metasync の反映の段階: 計画を作業ツリーに反映し、状態ファイルを書き、Git へコミット・push する。
 * 反映の直前・反映のあと・git add のあとに、ブランチと HEAD、パッケージのフォルダの変更を確かめる。だめなら、何も消さず、
 * ブランチも切り替えずに止める（c.leaveTree）。取得した中身が除外の設定にかかるときは、知らせる（終了コード 3）。
 * 反映を始めたら c.applied を立てる（コミット前に止まったとき、後始末が元に戻す）。
 *
 * @packageDocumentation
 */
import { EXIT } from "../shared/exit-codes.ts";
import {
    COMMIT_SUBJECT_PREFIX,
    type Ctx,
    FP_STATE_FILE,
    inWork,
    METASYNC_EXIT,
    STATE_FILE,
    Stop,
} from "./metasync-context.ts";
import type { DetectResult } from "./metasync-detect.ts";
import type { PlanResult } from "./metasync-plan.ts";

/** パッケージのフォルダの中の、未コミットの変更（リポジトリのルートからのパス）。読めなければ止める */
async function changedPaths(c: Ctx): Promise<string[]> {
    return (await statusEntries(c)).map((l) => l.slice(3));
}

/** git status の行（XY とパス） */
async function statusEntries(c: Ctx): Promise<string[]> {
    const r = await c.git("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--", c.pkgPath);
    if (r.code !== 0) throw new Stop(EXIT.failure, "作業フォルダの状態を確かめられません（git status）。");
    return r.stdout.split("\0").filter((l) => l !== "");
}

/** いまのステージの中身の印（調べられなければ "?"） */
async function indexTree(c: Ctx): Promise<string> {
    const r = await c.git("write-tree").catch(() => null);
    return r?.code === 0 ? r.stdout.trim() : "?";
}

/** 取得や確認の待ちのあいだに、ブランチや HEAD が変わっていたら、何も戻さずに止める */
async function requireSameHead(c: Ctx): Promise<void> {
    const branch = (await c.git("symbolic-ref", "-q", "--short", "HEAD").catch(() => null))?.stdout.trim() ?? "";
    const r = await c.git("rev-parse", "HEAD").catch(() => null);
    const head = r?.code === 0 ? r.stdout.trim() : null; // 調べられなければ、止める
    if (branch === "main" && head === c.baseHead) return;
    c.applied = false;
    c.leaveTree = true;
    throw new Stop(
        EXIT.failure,
        `実行のあいだに、ブランチか HEAD が変わりました（今のブランチ: ${branch || "不明"}）。コミット・push せずに止めます。`,
    );
}

/** 同期の計画にあるファイル（A・M・D） */
function plannedPaths(c: Ctx, plan: PlanResult): Set<string> {
    return new Set(
        c.box.files
            .readText(plan.planFile)
            .split("\n")
            .map((l) => l.replace(/\r$/, "").split("\t"))
            .filter((cols) => cols[0] === "A" || cols[0] === "M" || cols[0] === "D")
            .map((cols) => cols[1] as string),
    );
}

/**
 * コミットの前後に、計画にない変更がないかを確かめる（staged のときは、ステージしていない変更もないこと）。
 * あれば（調べられなければ）、何も消さず、ブランチも切り替えずに止める
 */
async function refuseUnplanned(c: Ctx, staged: boolean): Promise<void> {
    // 確かめ終わるまで、後始末に何も戻させない（ここで失敗しても、計画にないファイルを消さない）
    c.applied = false;
    c.leaveTree = true;
    const others = (await statusEntries(c))
        .filter((l) => !c.planned?.has(l.slice(3)) || (staged && l[1] !== " "))
        .map((l) => l.slice(3));
    if (others.length === 0) {
        c.applied = true;
        c.leaveTree = false;
        return;
    }
    for (const p of others) c.box.output.err(`  ${p}`);
    throw new Stop(
        EXIT.failure,
        `同期の計画にない変更が、${c.pkgPath} にあります。コミットせずに止めます（反映した変更は残っています。git status で確かめてください）。`,
    );
}

const IGNORED_FIX =
    "直すには、除外の設定の修正を main に入れ（手元だけの設定なら、そのまま直し）、手元に残ったファイルは消してから、もう一度実行してください（取得し直してコミットします）。";

/**
 * 取得した中身が、除外の設定（.gitignore など）にかかってコミットに入らないときは知らせる（最後に。コミット・push があれば、そのあと。確認と
 * コミットの間に、通知の待ちを挟まない）。計画ではなく取得結果と比べるので、直るまで、同期まで進んだ回は毎回知らせる。
 * 入っていないものがある（調べられない）なら true
 */
async function warnIgnored(c: Ctx): Promise<boolean> {
    const r = await c
        .git("ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", c.pkgPath)
        .catch(() => null);
    if (r === null || r.code !== 0) {
        c.log("WARNING", "除外の設定にかかるファイルがないかを、確かめられませんでした。");
        return true;
    }
    const ignored = r.stdout.split("\0").filter((p) => p !== "" && c.box.files.exists(inWork(c, p)));
    if (ignored.length === 0) return false;
    for (const p of ignored) c.box.output.err(`  ${p}`);
    const why = `除外の設定（.gitignore など）にかかるため、コミットに入らないファイルが ${ignored.length} 件あります`;
    c.log("WARNING", `${why}。手元では、ファイルは作業ツリーに残ります（元のブランチにも残ります）。${IGNORED_FIX}`);
    await c.notifySlack(`:warning: [metasync] ${why}`, [...ignored.slice(0, 10), IGNORED_FIX].join("\n"));
    return true;
}

/** 計画を作業ツリーへ反映し、検知・指紋の状態ファイルを書く */
export async function applyPlan(c: Ctx, plan: PlanResult, d: DetectResult): Promise<void> {
    const { box, log, modes } = c;
    // 取得の間（数分）に作られたファイルは、コミットに含めない。反映の前なら、後始末でも消えない
    await requireSameHead(c);
    // ここで止まるときは、作業フォルダをそのまま残す（取得の間の手元の変更を、別のブランチへ運ばない）
    c.leaveTree = true;
    const changed = await changedPaths(c);
    if (changed.length > 0) {
        for (const p of changed) box.output.err(`  ${p}`);
        throw new Stop(
            EXIT.failure,
            `取得の間に、${c.pkgPath} が変更されました。退避するか戻してから、もう一度実行してください。`,
        );
    }
    c.leaveTree = false;
    c.planned = plannedPaths(c, plan);
    c.applied = true;
    const ap = await c.node("apply", ["--plan", plan.planFile, "--repo", ".", "--fetched", c.workDir]);
    if (ap.code !== 0) {
        log("ERROR", ap.stdout);
        throw new Stop(EXIT.failure, "計画の反映に失敗しました。");
    }
    log("INFO", ap.stdout);
    if (
        modes.detect !== "off" &&
        (d.detectRc === 10 || d.detectRc === 11) &&
        d.detectStateNew !== "" &&
        box.files.exists(d.detectStateNew)
    ) {
        c.stateWritten = true;
        box.files.makeDir("sf-tools/metasync");
        box.files.writeText(STATE_FILE, box.files.readText(d.detectStateNew));
        log("INFO", `検知の状態を更新しました: ${STATE_FILE}`);
    }
    if (
        modes.fp !== "off" &&
        (d.fpRc === 10 || d.fpRc === 11) &&
        d.fpStateNew !== "" &&
        box.files.exists(d.fpStateNew)
    ) {
        c.fpWritten = true;
        box.files.makeDir("sf-tools/metasync");
        box.files.writeText(FP_STATE_FILE, box.files.readText(d.fpStateNew));
        log("INFO", `指紋の状態を更新しました: ${FP_STATE_FILE}`);
    }
}

/** Git へ反映する（変更があればコミットして push／変更がなく未プッシュがあれば push だけ）。終了コードを返す */
export async function commitAndPush(c: Ctx, plan: PlanResult): Promise<number> {
    const { box, log, git, gitOk, must } = c;
    log("INFO", "Git リポジトリへ反映中...");
    const addPaths = [c.pkgPath, ...(c.stateWritten ? [STATE_FILE] : []), ...(c.fpWritten ? [FP_STATE_FILE] : [])];
    await requireSameHead(c);
    if (c.planned !== null) await refuseUnplanned(c, false);
    await must("Git への同期中にエラーが発生しました（git add）。", "add", "-A", "--", ...addPaths);
    if (c.planned !== null) await refuseUnplanned(c, true);
    await requireSameHead(c);
    c.stagedTree = await indexTree(c);
    c.staged = true;
    // 同期の対象だけを比べて、コミットする（ほかにステージされたものを、巻き込まない）
    if (await gitOk("diff-index", "--quiet", "HEAD", "--", ...addPaths)) {
        c.applied = false; // コミットするものがないので、戻すものもない（確認待ちの間の編集を消さない）
        const ahead = (await git("rev-list", "--count", "origin/main..HEAD").catch(() => null))?.stdout.trim() ?? "0";
        if (/^\d+$/.test(ahead) && Number(ahead) > 0) {
            log(
                "INFO",
                `未プッシュのコミットが ${ahead} 件あります（前回の同期のコミットの push が、失敗した可能性があります）。push だけ行います。`,
            );
            if (!c.isActions) {
                const list = await git("log", "--oneline", "origin/main..HEAD").catch(() => null);
                if (list !== null) box.output.err(list.stdout.trimEnd());
                await c.ask("上記のコミットを main にプッシュします。よろしいですか？");
            }
            await must(
                "Git への同期中にエラーが発生しました（push）。",
                "push",
                "--no-verify",
                "origin",
                "refs/heads/main:refs/heads/main",
            );
            log("SUCCESS", "完了: リポジトリを最新に更新しました。");
        } else {
            log("SUCCESS", "完了: Salesforce 組織側に変更はありませんでした。");
        }
    } else {
        let body = plan.planCounts;
        if (c.stateWritten || c.fpWritten) {
            const label = c.fpWritten ? (c.stateWritten ? "検知・指紋の状態" : "指紋の状態") : "検知の状態";
            body += plan.planChanges === 0 ? `（${label}の更新のみ）` : `（${label}も更新）`;
        }
        await must(
            "Git への同期中にエラーが発生しました（commit）。",
            "commit",
            "-m",
            `${COMMIT_SUBJECT_PREFIX} (${c.deps.today()})`,
            "-m",
            body,
            "--",
            ...addPaths,
        );
        c.committed = true;
        await must(
            "Git への同期中にエラーが発生しました（push）。",
            "push",
            "--no-verify",
            "origin",
            "refs/heads/main:refs/heads/main",
        );
        log("SUCCESS", "完了: リポジトリを最新に更新しました。");
        log(
            "INFO",
            "main の変更は、staging・develop のブランチへは伝播しません（開発のブランチが、sft push で main を取り込みます）。",
        );
    }
    const ignored = await warnIgnored(c);
    if (plan.planRc === METASYNC_EXIT.held) {
        log(
            "WARNING",
            "削除を保留したものがあります（ファイルは残しています）。原因を確かめてください（手元で --dry-run、必要なら --allow-mass-delete）。",
        );
        return METASYNC_EXIT.held;
    }
    if (ignored) return METASYNC_EXIT.held;
    return EXIT.ok;
}
