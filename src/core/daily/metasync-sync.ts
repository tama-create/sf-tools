/**
 * sft metasync の反映の段階: 計画を作業ツリーに反映し、状態ファイルを書き、Git へコミット・push する。
 * 反映の前に、パッケージのフォルダが取得の間に変わっていないかを確かめる（変わっていれば、何もせずに止める）。
 * 反映のあと・コミットの前に、計画にない変更があれば、何も消さずに止める。
 * 反映を始めたら c.applied を立てる（コミット前に止まったとき、後始末が元に戻す）。
 *
 * @packageDocumentation
 */
import { EXIT } from "../shared/exit-codes.ts";
import { COMMIT_SUBJECT_PREFIX, type Ctx, FP_STATE_FILE, METASYNC_EXIT, STATE_FILE, Stop } from "./metasync-context.ts";
import type { DetectResult } from "./metasync-detect.ts";
import type { PlanResult } from "./metasync-plan.ts";

/** パッケージのフォルダの中の、未コミットの変更（リポジトリのルートからのパス）。読めなければ止める */
async function changedPaths(c: Ctx): Promise<string[]> {
    const r = await c.git("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--", c.pkgPath);
    if (r.code !== 0) throw new Stop(EXIT.failure, "作業フォルダの状態を確かめられません（git status）。");
    return r.stdout
        .split("\0")
        .filter((l) => l !== "")
        .map((l) => l.slice(3));
}

/**
 * 反映のあと、コミットの前に、計画にない変更がないかを確かめる（add -A で巻き込まないように）。
 * あれば、何も消さずに止める（反映した変更は、残る。確かめて戻すのは、人が行う）
 */
async function refuseUnplanned(c: Ctx, plan: PlanResult): Promise<void> {
    // 確かめ終わるまで、後始末に何も戻させない（ここで失敗しても、計画にないファイルを消さない）
    c.applied = false;
    c.leaveTree = true;
    const planned = new Set(
        c.box.files
            .readText(plan.planFile)
            .split("\n")
            .map((l) => l.replace(/\r$/, "").split("\t"))
            .filter((cols) => cols[0] === "A" || cols[0] === "M" || cols[0] === "D")
            .map((cols) => cols[1]),
    );
    const others = (await changedPaths(c)).filter((p) => !planned.has(p));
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

/** 計画を作業ツリーへ反映し、検知・指紋の状態ファイルを書く */
export async function applyPlan(c: Ctx, plan: PlanResult, d: DetectResult): Promise<void> {
    const { box, log, modes } = c;
    // 取得の間（数分）に作られたファイルは、コミットに含めない。反映の前なら、後始末でも消えない
    const changed = await changedPaths(c);
    if (changed.length > 0) {
        for (const p of changed) box.output.err(`  ${p}`);
        throw new Stop(
            EXIT.failure,
            `取得の間に、${c.pkgPath} が変更されました。退避するか戻してから、もう一度実行してください。`,
        );
    }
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
    await refuseUnplanned(c, plan);
    await must("Git への同期中にエラーが発生しました（git add）。", "add", "-A", "--", ...addPaths);
    // 同期の対象だけを比べて、コミットする（ほかにステージされたものを、巻き込まない）
    if (await gitOk("diff-index", "--quiet", "HEAD", "--", ...addPaths)) {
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
            await must("Git への同期中にエラーが発生しました（push）。", "push", "--no-verify", "origin", "main");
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
        await must("Git への同期中にエラーが発生しました（push）。", "push", "--no-verify", "origin", "main");
        log("SUCCESS", "完了: リポジトリを最新に更新しました。");
        log(
            "INFO",
            "main の変更は、staging・develop のブランチへは伝播しません（開発のブランチが、sft push で main を取り込みます）。",
        );
    }
    if (plan.planRc === METASYNC_EXIT.held) {
        log(
            "WARNING",
            "削除を保留したものがあります（ファイルは残しています）。原因を確かめてください（手元で --dry-run、必要なら --allow-mass-delete）。",
        );
        return METASYNC_EXIT.held;
    }
    return EXIT.ok;
}
