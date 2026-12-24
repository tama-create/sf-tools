/**
 * sft project upgrade [<版>]: force-* に固定した SF-TOOLS の版を、予行演習をしてから、全段階まで一気に上げる（管理者向け。architecture.md 4.3）。
 * sft project upgrade --rollback: 全段階を、前の版に一度で戻す（予行演習はしない。固定した版が壊れていても動くように、全体の sft で動く: launch.ts）。
 *   0. 引数・force-*・固定した版の形を手元だけで確かめ、始めの確認（admin-gate.ts: 警告 → gh の認証ユーザーがオーナーか組織の管理者か →
 *      「続けますか？」。Actions の上でも省かない）を、npm・GitHub を調べる前に通す
 *   1. 確かめ（その版が npm にあるか・origin/main の段階の一覧・各段階が固定している版）。全段階がその版なら、何もせず終了。
 *      --rollback の戻し先は、段階の版がそろっていれば、main で最後に版を変える前の版（Git の履歴）。そろっていないときは、
 *      下の段階だけが上がって止まっていれば main の版、戻しが途中で止まっていれば（main の前の版なら）その版。どちらでもなければ、版の指定を求める。
 *      版の作業ブランチが残っていて、その版の段階があり、ブランチの PR がマージ済みなら、最後の wf-release の成功を確かめる。
 *      成功していない・実行がない・読めないときは、何もせず止める
 *      <版> を省くと、npm の公開中の最新の安定版（latest）にする。試験版（-dev.N）は、版を指定したときだけ。この指定なしでは、版を下げない
 *      （全段階が安定版以上なら「上げる版はありません」で終了。新しい段階と古い段階が混ざっていれば、版の指定を求めて止める）
 *   2. 段階ごとの版の変わり方を表示して、実行の確認（「予行演習を始めますか？」。--rollback は「戻しますか？」）
 *   3. 作業ブランチ system-upgrade-sft-<版> を用意する（origin にあれば、そのまま使う = 続きから）。origin/main から作り（下の段階だけが別の版で
 *      止まっているときは、その版の作業ブランチから）、package.json の版を書き換え、ロックを作り直し、新しい版を入れて（npm ci）、ワークフローを
 *      **その版の雛形**で上書きし、commit・push（--no-verify）。追跡しているファイルに未コミットの変更があれば、作る前に止める。
 *      終わったら（失敗しても）、実行前のブランチに戻る。コミットするのは、版のファイルと、書き換えたワークフローだけ。
 *      残っている作業ブランチが main より古く、どの段階もその版でないときは、消して作り直す
 *   4. 予行演習（--rollback 以外）: 段階ごとに、作業ブランチに確認用の Apex を足した一時的なブランチと PR を作り、wf-validate（組織は変えない）の
 *      成功を確かめる。PR は閉じ、ブランチは消す（失敗しても）。1 つでも失敗したら、何も上げずに止める。
 *      staging・main への PR は順序の検査に掛かるが、通知とコメントは出ない（ci-sequence-steps.ts）
 *   5. 「develop → staging → main を上げますか？」（y で残りの段階を続けて上げ、n で中止する。--rollback は聞かない）→ 下の段階から順に: PR（開いていれば使う）→ 検査（wf-validate、staging・main は
 *      wf-sequence も）の成功を待つ → マージ（検査したコミットが先端のときだけ）→ wf-release の成功を待つ。失敗したら、そこで止める。
 *      開いていた PR の検査が失敗していれば、1 回だけ動かし直す。実行が始まってもいないとき（Actions の無料枠・支払い）は、そう表示する（4 も）
 *   6. 版上げの作業ブランチ（どれかの段階に取り込まれたもの）を消し、admin ブランチの上なら main を取り込む（早送りだけ）。
 *      最後に、このパソコンの全体の sft が古ければ、同じ版にそろえる（matchGlobal。shared/self-update.ts。--rollback では、古くしない）
 * CLAUDE.md・AGENTS.md の「sf-tools の案内」の行が古い形（\~/sf-tools を指す）なら、警告と置き換えの手順を出す（書き換えない。判定は shared/ai-guide.ts）
 * 引数: [<版>]（例 1.4.0-dev.6。省くと最新の安定版）／ --rollback ／ --check は、固定している版・公開されている版・段階と作業ブランチの版を表示するだけ（変更なし。<版> を一緒に指定しても使わない）
 * 終了コード: 0 = 完了 / 1 = 止めた・失敗 / 2 = --check で札を取れない / 20 = AI 操作の確認待ち
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { AI_GUIDE_TEMPLATES, aiGuidanceMissing } from "../shared/ai-guide.ts";
import { type Tier, tierList } from "../shared/branches.ts";
import { isNewer, npmJson } from "../shared/new-version.ts";
import { projectHere } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { adminGate } from "./admin-gate.ts";
import { EMPTY_TARGET, HELLO_SET, VerifyGh, verifyTiming } from "./verify-gh.ts";
import { projectVersions, publishedVersions, versionHistory } from "./version-report.ts";

const PACKAGE = "@tama-create/sf-tools";
const PKG = "sf-tools/package.json";
const LOCK = "sf-tools/package-lock.json";
const WORKFLOWS = ".github/workflows";
const TEMPLATES = `sf-tools/node_modules/${PACKAGE}/templates/.github/workflows`;
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
/** 実行が始まってもいないとき（VerifyGh.notStarted）の説明。後ろに「待ってから…」を続ける */
const NOT_STARTED =
    "GitHub Actions のジョブが始まりませんでした（無料枠の使い切りか、支払いの問題です。コードの不具合ではありません）。組織の請求の設定を直すか、無料枠が戻るのを";

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

async function npmVersionExists(box: Toolbox, version: string): Promise<boolean> {
    const r = await box
        .run("npm", ["view", `${PACKAGE}@${version}`, "version"], { timeoutMs: 30_000 })
        .catch(() => null);
    return r !== null && r.code === 0 && r.stdout.trim() === version;
}

/** 公開中の最新の安定版（npm の latest の札） */
async function latestStable(box: Toolbox): Promise<string> {
    const r = await box.run("npm", ["view", PACKAGE, "dist-tags", "--json"], { timeoutMs: 30_000 }).catch(() => null);
    if (r !== null && r.code === 0) {
        try {
            const v = (npmJson(r.stdout) as { latest?: unknown }).latest;
            if (typeof v === "string" && VERSION_RE.test(v) && !v.includes("-")) return v;
        } catch {
            // 読めなければ、下で止める
        }
    }
    throw new Stop(1, "公開中の安定版を確かめられません。版を指定して実行してください（sft project upgrade <版>）。");
}

async function upgrade(
    args: readonly string[],
    box: Toolbox,
    ask: Ask,
    matchGlobal: (version: string) => Promise<void>,
): Promise<number> {
    const { files, output } = box;
    const err = (l: string) => output.err(l);
    let version = "";
    let check = false;
    let rollback = false;
    for (const a of args) {
        if (a === "--check") check = true;
        else if (a === "--rollback") rollback = true;
        else if (a === "-v" || a === "--verbose") continue;
        else if (a.startsWith("-")) throw new Stop(1, `不明なオプションです: ${a}`);
        else if (version === "") version = a;
        else throw new Stop(1, "版は 1 つだけ指定してください。");
    }
    if (rollback && version !== "")
        throw new Stop(1, "--rollback には、版を指定しません（版を選ぶときは、版だけを指定してください）。");
    if (version !== "" && !VERSION_RE.test(version))
        throw new Stop(1, `版の形が正しくありません（1.2.3 または 1.2.3-dev.4）: ${version}`);
    const origin = await projectHere(box);
    if (origin.kind !== "ok") throw new Stop(1, origin.reason);
    if (!files.exists(PKG)) throw new Stop(1, `${PKG} がありません（SF-TOOLS の版を固定していないプロジェクトです）。`);
    let pkg: { dependencies?: Record<string, string> };
    try {
        pkg = JSON.parse(files.readText(PKG)) as typeof pkg;
    } catch {
        throw new Stop(1, `${PKG} を読めません（JSON の形が正しくありません）。`);
    }
    if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg))
        throw new Stop(1, `${PKG} を読めません（JSON の形が正しくありません）。`);
    const now = pkg.dependencies?.[PACKAGE];
    if (typeof now !== "string" || !VERSION_RE.test(now))
        throw new Stop(1, `${PKG} に、${PACKAGE} の固定した版（1.2.3 の形）がありません。`);

    if (check) {
        const published = await publishedVersions(box);
        err(`[INFO] 固定している版: ${now}`);
        if (published === null) throw new Stop(2, "npm の札の一覧を取得できません。");
        err(`[INFO] ${published}`);
        for (const line of await projectVersions(box)) err(`[INFO] ${line}`);
        return 0;
    }
    const repo = `${origin.owner}/${origin.repo}`;
    const stopped = await adminGate(
        box,
        ask,
        [
            rollback
                ? "SF-TOOLS の版を、前の版に戻します"
                : `SF-TOOLS の版を、${version === "" ? "公開中の最新の安定版" : version} にします`,
            "CI/CD（リリース・検証）の動作が変わります",
        ],
        repo,
    );
    if (stopped !== null) throw new Stop(stopped.code, stopped.message);
    await git(box, ["fetch", "--prune", "origin"], "origin の取得に失敗しました。");
    const list = tierList(await show(box, "origin/main", "sf-tools/config/branches.txt"), { strict: true });
    if (!list.ok) throw new Stop(1, list.error);
    // 下の段階から順に（develop → staging → main）
    const tiers = [...list.tiers].reverse();
    const pinned = new Map<Tier, string>();
    for (const t of tiers) pinned.set(t, pinnedIn(await show(box, `origin/${t}`, PKG)));
    if (rollback) version = await previousVersion(box, pinned);
    else if (version === "") {
        version = await latestStable(box);
        // 版の指定がないときは、下げない
        const at = (t: Tier) => pinned.get(t) ?? "";
        if (tiers.some((t) => isNewer(at(t), version))) {
            const now = tiers.map((t) => `${t} ${at(t) || "不明"}`).join("・");
            if (!tiers.every((t) => at(t) === version || isNewer(at(t), version)))
                throw new Stop(
                    1,
                    `最新の安定版 ${version} より新しい段階と、古い段階があります（${now}）。版を指定して実行してください。`,
                );
            err(`[SUCCESS] 上げる版はありません（最新の安定版は ${version}。今の版: ${now}）。`);
            err("[INFO] 試験版にするときは、版を指定してください（sft project upgrade <版>）。");
            await refreshAdminBranch(box);
            return 0;
        }
        err(`[INFO] 版の指定がないので、公開中の最新の安定版 ${version} にします。`);
    }
    // 存在の確認は読み取りのみ。質問の前に済ませる（ない版で、確認だけさせない）
    if (!(await npmVersionExists(box, version))) throw new Stop(1, `${PACKAGE}@${version} が、npm に見つかりません。`);
    const todo = tiers.filter((t) => pinned.get(t) !== version);
    const work = `system-upgrade-sft-${version}`;
    const known = async (name: string) =>
        (await optional(box, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${name}`])) !== null;
    const g = new VerifyGh(box, repo, verifyTiming(box));
    // マージしたあとのリリースが終わっていないのに、「済み」として進まないようにする
    if (todo.length < tiers.length && (await known(work))) await ensureReleased(g, work);
    if (todo.length === 0) {
        err(`[SUCCESS] すべての段階（${tiers.join("・")}）が、${version} です。`);
        await removeWorkBranches(box, g, tiers);
        await refreshAdminBranch(box);
        await matchGlobal(version);
        return 0;
    }

    // 版を下げるとき（--rollback を含む）は、「下げ」と言う
    const word = (from: string) => (isNewer(from, version) ? "下げ" : "上げ");
    const verb = word(todo.map((t) => pinned.get(t) ?? "").find((v) => isNewer(v, version)) ?? "");
    for (const l of [
        "",
        `  SF-TOOLS の版を、${version} に${rollback ? "戻し" : verb}ます`,
        `  リポジトリ: ${repo}`,
        ...tiers.map(
            (t) =>
                `    ${t}: ${pinned.get(t) === version ? `${version}（済み）` : `${pinned.get(t) || "不明"} → ${version}`}`,
        ),
        ...(rollback
            ? ["    戻るのはツールの版だけです（組織にリリースした内容は、戻りません）"]
            : [
                  `    はじめに予行演習（検証だけ。組織は変えません）をして、すべて成功したら、確認のうえ、続けて${verb}ます`,
              ]),
        ...(!rollback && todo.some((t) => isNewer(pinned.get(t) ?? "", version))
            ? ["    注意: 今より古い版に下げる段階があります"]
            : []),
        "",
    ])
        err(l);
    await confirm(ask, rollback ? "戻しますか？" : "予行演習を始めますか？");

    // 前に途中でやめた作業ブランチは、main が進んでいたら、作り直す（古い中身を、検査済みとして続けない）
    let reuse = await known(work);
    if (
        todo.length === tiers.length &&
        reuse &&
        (await optional(box, ["merge-base", "--is-ancestor", "origin/main", `origin/${work}`])) === null
    ) {
        err(`[INFO] 残っていた作業ブランチ ${work} は main より古いので、作り直します。`);
        if (!(await g.branchDelete(work)))
            throw new Stop(1, `作業ブランチ ${work} を消せません。GitHub の画面で消してから、実行してください。`);
        await git(box, ["fetch", "--prune", "origin"], "origin の取得に失敗しました。");
        reuse = false;
    }
    if (reuse) err(`[INFO] 作業ブランチ ${work} が残っているので、続きから進めます。`);
    else {
        // 下の段階だけが別の版で止まっているとき（直した版に上げ直す・戻す）は、その作業ブランチから作る（main から作ると、ぶつかる）
        const low = pinned.get(tiers[0] as Tier) ?? "";
        const previous = `system-upgrade-sft-${low}`;
        const from = low !== pinned.get("main") && (await known(previous)) ? `origin/${previous}` : "origin/main";
        await prepareBranch(box, work, version, from, verb);
    }

    if (!rollback) {
        await rehearse(box, g, todo, work, version);
        err(`[INFO] 予行演習は、${todo.join("・")} のすべてで成功しました。`);
        const note = todo.length > 1 ? "途中の段階で止める指定はできません。" : "";
        await confirm(ask, `${todo.join(" → ")} を${verb}ますか？（${note}n: ここで中止します）`);
    }
    for (const t of todo) await stage(box, g, t, work, version, word(pinned.get(t) ?? ""));

    await removeWorkBranches(box, g, tiers);
    err(`[SUCCESS] ${tiers.join(" → ")} のすべてが、${version} になりました。`);
    if (!rollback) err("[INFO] 不具合があったときは、sft project upgrade --rollback で、前の版に一度で戻せます。");
    await refreshAdminBranch(box);
    await matchGlobal(version);
    err("[INFO] 開発者のパソコンでは、main を取り込んだあと、次に sft を実行したときに、この版が自動で入ります。");
    // 古い形のままだと、AI が SF-TOOLS の手順書を読めない（書き換えない）
    const stale = aiGuidanceMissing(box);
    if (stale.length > 0) {
        err(
            `[WARNING] ${stale.join("・")} の「sf-tools の案内」の行が、古い形です（AI が SF-TOOLS の手順書を読めません）。`,
        );
        err(
            `[INFO]   ${AI_GUIDE_TEMPLATES.join(" ・ ")} の中身で、「ここから sf-tools の案内」から「ここまで sf-tools の案内」までの行を置き換えてください（その外に書いたプロジェクト独自の決まりは、そのまま）`,
        );
    }
    return 0;
}

/** 作業ブランチの PR がマージ済みなら、そのリリースが成功していることを確かめる。確かめられなければ止める */
async function ensureReleased(g: VerifyGh, work: string): Promise<void> {
    const merged = await g.gh([
        "pr",
        "list",
        "-R",
        g.repo,
        "--head",
        work,
        "--state",
        "merged",
        "--json",
        "number",
        "--jq",
        "length",
    ]);
    if (merged !== null && ["", "0"].includes(merged.trim())) return; // まだ何もマージしていない
    const id = merged === null ? null : await g.latestRanPrRun("wf-release.yml", work);
    if (id && (await g.conclusion(id)) === "success") return;
    const where = id ? `runs/${id}` : "workflows/wf-release.yml";
    throw new Stop(
        1,
        `前回のリリースが終わっていないか、確かめられません（https://github.com/${g.repo}/actions/${where}）。画面で確かめて（失敗していれば「Re-run jobs」でやり直して）、成功してから、もう一度実行してください。実行がないときは、作業ブランチ ${work} を消してから実行します。`,
    );
}

/** --rollback で戻す版（冒頭の説明）。決められないときは止める */
async function previousVersion(box: Toolbox, pinned: ReadonlyMap<Tier, string>): Promise<string> {
    const main = pinned.get("main") ?? "";
    const others = [...new Set(pinned.values())].filter((v) => v !== main);
    const before = (await versionHistory(box, "main"))[0]?.from;
    let previous: string | null | undefined = before;
    if (others.length > 0) {
        // 下の段階だけが上がって止まった → main の版へ。戻しが途中で止まった（下の段階が main の前の版）→ 続きを戻す
        if (others.every((v) => isNewer(v, main))) previous = main;
        else if (others.length !== 1 || others[0] !== before)
            throw new Stop(
                1,
                `段階の版が混ざっていて、戻し先を決められません（${[...pinned].map(([t, v]) => `${t} ${v || "不明"}`).join("・")}）。版を指定して実行してください（sft project upgrade <版>）。`,
            );
    }
    if (!previous || !VERSION_RE.test(previous))
        throw new Stop(1, "前の版が分かりません。版を指定して実行してください（sft project upgrade <版>）。");
    return previous;
}

/** 予行演習: 段階ごとに、一時的な PR で検証（wf-validate。組織は変えない）だけを動かす。作ったものは、必ず片付ける */
async function rehearse(
    box: Toolbox,
    g: VerifyGh,
    tiers: readonly Tier[],
    work: string,
    version: string,
): Promise<void> {
    const err = (l: string) => box.output.err(l);
    const base = (await git(box, ["rev-parse", `origin/${work}`], `origin/${work} を読めません。`)).trim();
    const made: { tier: Tier; branch: string; pr: string | null; before: number | null }[] = [];
    const failed: string[] = [];
    let blocked = false;
    err("[INFO] 予行演習: 段階ごとに、新しい版で検証だけを動かします（組織は変えません）...");
    try {
        for (const tier of tiers) {
            const branch = `system-rehearsal-sft-${version}-${tier}`;
            await g.branchDelete(branch); // 前回の残り（なければ、何もしない）
            const item = { tier, branch, pr: null as string | null, before: null as number | null };
            if (!(await g.branchCreate(branch, base))) throw new Stop(1, `予行演習のブランチを作れません: ${branch}`);
            made.push(item);
            const dir = `sf-tools/release/${branch}`;
            const add: [string, string][] = [
                ...HELLO_SET.paths("all").map((p): [string, string] => [p, HELLO_SET.content(p) ?? ""]),
                [`${dir}/deploy-target.txt`, HELLO_SET.deployTarget()],
                [`${dir}/remove-target.txt`, EMPTY_TARGET],
            ];
            for (const [path, text] of add)
                if (!(await g.filePut(branch, path, text, "予行演習（マージしない）")))
                    throw new Stop(1, `予行演習のファイルを置けません: ${path}`);
            item.before = await g.latestPrRun("wf-validate.yml", branch);
            item.pr = await g.prCreate(
                branch,
                `予行演習: SF-TOOLS ${version}（${tier}。マージしません）`,
                "sft project upgrade の予行演習です。検証だけを動かし、自動で閉じます。",
                tier,
            );
            if (item.pr === null) throw new Stop(1, `予行演習の PR を作れません: ${tier}`);
        }
        for (const { tier, branch, pr, before } of made) {
            const head = await g.prHead(pr as string);
            const id = head === null ? null : await g.waitPrRun("wf-validate.yml", branch, before, head);
            const ok = id !== null && (await g.conclusion(id)) === "success";
            err(
                `[INFO] 予行演習 ${tier}: ${ok ? "✓ 成功" : "✗ 失敗"}${id === null ? "" : `（https://github.com/${g.repo}/actions/runs/${id}）`}`,
            );
            if (!ok) failed.push(tier);
            if (!ok && id !== null && (await g.notStarted(id))) blocked = true;
        }
    } finally {
        for (const { branch, pr } of made) {
            if (pr !== null) await g.prClose(pr);
            if (!(await g.branchDelete(branch)))
                err(`[WARNING] 予行演習のブランチ ${branch} を消せませんでした（GitHub の画面で消してください）。`);
        }
    }
    if (blocked) throw new Stop(1, `${NOT_STARTED}待ってから、もう一度実行してください。どの段階も上げていません。`);
    if (failed.length > 0)
        throw new Stop(1, `予行演習が失敗しました（${failed.join("・")}）。どの段階も上げていません。`);
}

/** どれかの段階に取り込まれた、版上げの作業ブランチを消す（戻し・上げ直しで残ったものも） */
async function removeWorkBranches(box: Toolbox, g: VerifyGh, tiers: readonly Tier[]): Promise<void> {
    const err = (l: string) => box.output.err(l);
    await git(box, ["fetch", "--prune", "origin"], "origin の取得に失敗しました。");
    const refs = await git(
        box,
        ["for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes/origin"],
        "ブランチの一覧を取得できません。",
    );
    for (const name of refs.split("\n").filter((b) => b.startsWith("system-upgrade-sft-"))) {
        for (const t of tiers) {
            if ((await optional(box, ["merge-base", "--is-ancestor", `origin/${name}`, `origin/${t}`])) === null)
                continue;
            if (await g.branchDelete(name)) err(`[INFO] 作業ブランチ ${name} を消しました。`);
            else err(`[WARNING] 作業ブランチ ${name} を消せませんでした（GitHub の画面で消してください）。`);
            await optional(box, ["branch", "-D", name]);
            break;
        }
    }
}

/** 管理者用のクローン（admin ブランチ）にも main を取り込む。古いままだと、管理者は古い版の sft で操作することになる */
async function refreshAdminBranch(box: Toolbox): Promise<void> {
    if ((await optional(box, ["symbolic-ref", "--short", "HEAD"]))?.trim() !== "admin") return;
    if ((await optional(box, ["fetch", "origin", "main"])) === null) {
        box.output.err(
            "[WARNING] このフォルダ（admin ブランチ）の main を取得できませんでした。git fetch と git merge origin/main を実行してください（古い版のままになります）。",
        );
        return;
    }
    const head = () => optional(box, ["rev-parse", "HEAD"]);
    const before = await head();
    if ((await optional(box, ["merge", "--ff-only", "origin/main"])) !== null) {
        // 何も変わらなかったときは、知らせない
        if ((await head()) !== before)
            box.output.err("[INFO] このフォルダ（admin ブランチ）にも、main を取り込みました。");
    } else
        box.output.err(
            "[WARNING] このフォルダ（admin ブランチ）に main を取り込めませんでした。git merge origin/main を実行してください（古い版のままになります）。",
        );
}

async function optional(box: Toolbox, args: string[]): Promise<string | null> {
    const r = await box.run("git", args, { env: { MSYS_NO_PATHCONV: "1" } }).catch(() => null);
    return r !== null && r.code === 0 ? r.stdout : null;
}

async function git(box: Toolbox, args: string[], failure: string): Promise<string> {
    const out = await optional(box, args);
    if (out === null) throw new Stop(1, failure);
    return out;
}

const show = (box: Toolbox, ref: string, path: string): Promise<string> =>
    git(box, ["show", `${ref}:${path}`], `${ref} の ${path} を読めません。`);

/** package.json の文字列から、固定している版（読めなければ空） */
function pinnedIn(text: string): string {
    try {
        const v = (JSON.parse(text) as { dependencies?: Record<string, unknown> }).dependencies?.[PACKAGE];
        return typeof v === "string" ? v : "";
    } catch {
        return "";
    }
}

async function confirm(ask: Ask, question: string): Promise<void> {
    const a = await ask("", question);
    if (a === "need") throw new Stop(20, "");
    if (a !== "yes") throw new Stop(1, "中断しました。続けるときは、同じコマンドをもう一度実行してください。");
}

/** 作業ブランチを from（ふつうは origin/main）から作り、版とワークフローを書き換えて push する。終わったら、実行前のブランチに戻る */
async function prepareBranch(box: Toolbox, work: string, version: string, from: string, verb: string): Promise<void> {
    const { files, output } = box;
    const dirty = await git(box, ["status", "--porcelain", "--untracked-files=no"], "git status を取得できません。");
    if (dirty.trim() !== "")
        throw new Stop(
            1,
            "追跡しているファイルに、未コミットの変更があります。コミットするか退避してから、実行してください。",
        );
    const before = (await optional(box, ["symbolic-ref", "--short", "HEAD"]))?.trim() || "main";
    await git(box, ["checkout", "-B", work, from], `作業ブランチの作成に失敗しました: ${work}`);
    try {
        const pkg = JSON.parse(files.readText(PKG)) as { dependencies?: Record<string, string> };
        pkg.dependencies = { ...pkg.dependencies, [PACKAGE]: version };
        files.writeText(PKG, `${JSON.stringify(pkg, null, 2)}\n`);
        for (const [args, failure] of [
            [["install", "--package-lock-only"], "ロックファイルの作成に失敗しました。"],
            [["ci", "--no-audit", "--no-fund"], "新しい版を入れられませんでした（npm ci）。"],
        ] as const) {
            const r = await box
                .run("npm", [...args, "--ignore-scripts", "--prefix", "sf-tools"], { timeoutMs: 600_000 })
                .catch(() => null);
            if (r === null || r.code !== 0) throw new Stop(1, failure);
        }
        // 新しい版の雛形は、入れたばかりの版の中にある
        if (!files.isDir(TEMPLATES)) throw new Stop(1, `新しい版の雛形が見つかりません: ${TEMPLATES}`);
        files.makeDir(WORKFLOWS);
        const written: string[] = [];
        for (const name of files.listDir(TEMPLATES).filter((n) => n.endsWith(".yml"))) {
            const text = files.readText(`${TEMPLATES}/${name}`);
            const to = `${WORKFLOWS}/${name}`;
            if (files.exists(to) && files.readText(to).replace(/\r/g, "") === text.replace(/\r/g, "")) continue;
            files.writeText(to, text);
            written.push(to);
            output.err(`[INFO] ワークフローを新しい版に合わせます: ${name}`);
        }
        // 書き換えたものだけ（管理者のクローンに置いた、別のワークフローを混ぜない）
        await git(box, ["add", PKG, LOCK, ...written], "git add に失敗しました。");
        if ((await optional(box, ["diff", "--cached", "--quiet"])) !== null)
            throw new Stop(
                1,
                `main は、すでに ${version} です。下の段階には、ふつうの PR で main の内容を入れてください。`,
            );
        await git(
            box,
            ["commit", "--no-verify", "-m", `chore: SF-TOOLS の版を ${version} に${verb}る`],
            "git commit に失敗しました。",
        );
        // --no-verify: 版とワークフローだけの、管理者による自動の操作のため
        await git(
            box,
            ["push", "--no-verify", "-u", "origin", `refs/heads/${work}:refs/heads/${work}`],
            "git push に失敗しました（ワークフローを変える push には、gh の workflow の権限が要ります）。",
        );
    } finally {
        // 変更を始める前に、未コミットの変更がないことを確かめてあるので、捨ててよいのは、ここで作った変更だけ
        await optional(box, ["checkout", "-f", before]);
    }
}

/** 1 つの段階: PR → 検査 → マージ → リリース */
async function stage(
    box: Toolbox,
    g: VerifyGh,
    tier: Tier,
    work: string,
    version: string,
    verb: string,
): Promise<void> {
    const err = (l: string) => box.output.err(l);
    const checks = tier === "develop" ? ["wf-validate.yml"] : ["wf-sequence.yml", "wf-validate.yml"];
    const resume = "原因を直したら、同じコマンドをもう一度実行すると、ここから続けます。";
    const found = await g.gh([
        "pr",
        "list",
        "-R",
        g.repo,
        "--head",
        work,
        "--base",
        tier,
        "--state",
        "open",
        "--json",
        "number",
        "--jq",
        ".[0].number // empty",
    ]);
    if (found === null) throw new Stop(1, "PR の一覧を取得できません。");
    let n = found.trim();
    const reused = n !== "";
    // 同じコミットを段階ごとに出すので、前の段階の実行と取り違えないように、PR を作る前の実行の番号を控える
    const before = new Map<string, number | null>();
    for (const wf of checks) before.set(wf, n === "" ? await g.latestPrRun(wf, work) : 0);
    if (n === "") {
        const made = await g.prCreate(
            work,
            `chore: SF-TOOLS の版を ${version} に${verb}る`,
            `sft project upgrade ${version}`,
            tier,
        );
        if (made === null) throw new Stop(1, `${tier} への PR を作れませんでした。`);
        n = made;
    }
    const head = await g.prHead(n);
    if (head === null) throw new Stop(1, `PR #${n} を読めません。`);
    err(`[INFO] ${tier}: PR #${n} の検査を待っています...`);
    for (const wf of checks) {
        const id = await g.waitPrRun(wf, work, before.get(wf) ?? null, head);
        if (id === null) throw new Stop(1, `${tier}: ${wf} の実行を確かめられません。${resume}`);
        let ok = (await g.conclusion(id)) === "success";
        // 開いていた PR の失敗した実行は、1 回だけ動かし直す（そのまま読むと、前の失敗がいつまでも返る）
        if (!ok && reused) {
            err(`[INFO] ${tier}: 前に失敗した ${wf} を、もう一度動かします...`);
            ok = (await g.rerunAndWait(id)) && (await g.conclusion(id)) === "success";
        }
        if (ok) continue;
        const url = `https://github.com/${g.repo}/actions/runs/${id}`;
        if (await g.notStarted(id))
            throw new Stop(1, `${tier}: ${NOT_STARTED}待ってから、同じコマンドをもう一度実行してください（${url}）。`);
        throw new Stop(1, `${tier}: ${wf} が失敗しました（${url}）。${resume}`);
    }
    const beforeRelease = await g.latestPrRun("wf-release.yml", work);
    if (!(await g.prMerge(n, head)))
        throw new Stop(
            1,
            `${tier}: PR #${n} をマージできませんでした（レビューが要る設定なら、GitHub の画面でマージしてから、同じコマンドを実行してください）。`,
        );
    err(`[INFO] ${tier}: リリースの完了を待っています...`);
    const id = await g.waitPrRun("wf-release.yml", work, beforeRelease, head);
    if (id === null)
        throw new Stop(
            1,
            `${tier}: wf-release の実行を確かめられません。Actions の画面で確かめてから、もう一度実行してください。`,
        );
    if ((await g.conclusion(id)) !== "success") {
        if (await g.notStarted(id))
            throw new Stop(
                1,
                `${tier}: ${NOT_STARTED}待ってから、画面の「Re-run jobs」でやり直して、もう一度実行してください（https://github.com/${g.repo}/actions/runs/${id}）。`,
            );
        throw new Stop(
            1,
            `${tier}: wf-release が失敗しました（https://github.com/${g.repo}/actions/runs/${id}）。画面の「Re-run jobs」でやり直してから、もう一度実行してください。`,
        );
    }
    err(`[SUCCESS] ${tier}: ${version} に${verb}ました。`);
}

/**
 * sft project upgrade の本体。force-* に固定した SF-TOOLS の版を上げる。終了コードを返す。
 * matchGlobal は、上げ終わったあとに、このパソコンの全体の sft を同じ版にそろえる部品（省くと、何もしない）
 */
export async function runProjectUpgrade(
    args: readonly string[],
    box: Toolbox,
    ask: Ask,
    matchGlobal: (version: string) => Promise<void> = async () => {},
): Promise<number> {
    try {
        return await upgrade(args, box, ask, matchGlobal);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
