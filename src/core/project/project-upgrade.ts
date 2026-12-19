/**
 * sft project upgrade <版>: force-* に固定した sf-tools の版を上げる（管理者向け。architecture.md 4.3）。
 * **1 回の実行で上げるのは 1 段階だけ**（develop → staging → main）。版のバグが、そのまま本番に届かないように、段階ごとに確かめてから次を実行する。
 *   1. 確かめ（force-*・版の形・その版が npm にあるか・origin/main の段階の一覧・各段階が固定している版）。全段階がその版なら、何もせず終了
 *   2. 警告と確認（Actions の上でも省かない。staging・main のときは「前の段階で確かめ終えましたか」）→ gh の認証ユーザーがオーナーか組織の管理者か
 *   3. 作業ブランチ system-upgrade-sft-<版> を用意する（origin にあれば、そのまま使う）。origin/main から作り（下の段階だけが別の版で止まっているときは、
 *      その版の作業ブランチから）、package.json の版を書き換え、ロックを作り直し、新しい版を入れて（npm ci）、ワークフローを**新しい版の雛形**で上書きし、
 *      commit・push（--no-verify）。追跡しているファイルに未コミットの変更があれば、作る前に止める。終わったら（失敗しても）、実行前のブランチに戻る
 *   4. その版でない、いちばん下の段階について: PR（開いていれば使う）→ 検査（wf-validate、staging・main は wf-sequence も）の成功を待つ →
 *      「マージしますか？」→ マージ（検査したコミットが先端のときだけ）→ wf-release の成功を待つ。次の段階があれば、ここで終了
 *   5. 全段階が終わった回は、版上げの作業ブランチ（どれかの段階に取り込まれたもの）を消し、admin ブランチの上なら main を取り込む（早送りだけ）
 * CLAUDE.md・AGENTS.md の「sf-tools の案内」の行が古い形（\~/sf-tools を指す）なら、警告と置き換えの手順を出す（書き換えない。判定は shared/ai-guide.ts）
 * 引数: <版>（例 1.4.0-dev.6）。--check は、固定している版・公開されている版・段階と作業ブランチの版を表示するだけ（変更なし。<版> を一緒に指定しても使わない）
 * 終了コード: 0 = 完了 / 1 = 止めた・失敗 / 2 = --check で札を取れない / 20 = AI 操作の確認待ち
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { AI_GUIDE_TEMPLATES, aiGuidanceMissing } from "../shared/ai-guide.ts";
import { type Tier, tierList } from "../shared/branches.ts";
import { isNewer } from "../shared/new-version.ts";
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { ghOwnerProblem } from "./update-secret.ts";
import { VerifyGh, verifyTiming } from "./verify-gh.ts";
import { projectVersions, publishedVersions } from "./version-report.ts";

const PACKAGE = "@tama-create/sf-tools";
const PKG = "sf-tools/package.json";
const LOCK = "sf-tools/package-lock.json";
const WORKFLOWS = ".github/workflows";
const TEMPLATES = `sf-tools/node_modules/${PACKAGE}/templates/.github/workflows`;
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** sft project upgrade が使う部品（今いるフォルダの名前） */
export type ProjectUpgradeDeps = { folderName: string };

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

async function upgrade(args: readonly string[], box: Toolbox, deps: ProjectUpgradeDeps, ask: Ask): Promise<number> {
    const { files, output } = box;
    const err = (l: string) => output.err(l);
    let version = "";
    let check = false;
    for (const a of args) {
        if (a === "--check") check = true;
        else if (a === "-v" || a === "--verbose") continue;
        else if (a.startsWith("-")) throw new Stop(1, `不明なオプションです: ${a}`);
        else if (version === "") version = a;
        else throw new Stop(1, "版は 1 つだけ指定してください。");
    }
    if (!check && version === "") throw new Stop(1, "版を指定してください（例: sft project upgrade 1.4.0）。");
    if (version !== "" && !VERSION_RE.test(version))
        throw new Stop(1, `版の形が正しくありません（1.2.3 または 1.2.3-dev.4）: ${version}`);
    if (!deps.folderName.startsWith("force-")) throw new Stop(1, "force-* ディレクトリの中ではありません。");
    if (!files.exists(PKG)) throw new Stop(1, `${PKG} がありません（sft の版を固定していないプロジェクトです）。`);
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
    const origin = await originRepo(box);
    if (origin.kind !== "ok") throw new Stop(1, "origin から GitHub のリポジトリを特定できません。");
    const repo = `${origin.owner}/${origin.repo}`;
    // 存在の確認は読み取りのみ。質問の前に済ませる（ない版で、確認だけさせない）
    if (!(await npmVersionExists(box, version))) throw new Stop(1, `${PACKAGE}@${version} が、npm に見つかりません。`);
    await git(box, ["fetch", "--prune", "origin"], "origin の取得に失敗しました。");
    const list = tierList(await show(box, "origin/main", "sf-tools/config/branches.txt"), { strict: true });
    if (!list.ok) throw new Stop(1, list.error);
    // 下の段階から順に（develop → staging → main）
    const tiers = [...list.tiers].reverse();
    const pinned = new Map<Tier, string>();
    for (const t of tiers) pinned.set(t, pinnedIn(await show(box, `origin/${t}`, PKG)));
    if (tiers.every((t) => pinned.get(t) === version)) {
        err(`[SUCCESS] すべての段階（${tiers.join("・")}）が、${version} です。`);
        await refreshAdminBranch(box);
        return 0;
    }

    const work = `system-upgrade-sft-${version}`;
    // 1 回の実行で上げるのは、まだその版でない、いちばん下の 1 段階だけ
    const target = tiers.find((t) => pinned.get(t) !== version) as Tier;
    const tried = tiers[tiers.indexOf(target) - 1];
    const later = tiers.filter((t) => t !== target && pinned.get(t) !== version);
    const mark = (t: Tier) => (pinned.get(t) === version ? "（済み）" : t === target ? "（今回）" : "（次回以降）");
    for (const l of [
        "",
        `!!  ${repo} の sf-tools の版を ${version} に上げます（今回は ${target} だけ）`,
        ...tiers.map(
            (t) => `    ${t}: ${pinned.get(t) || "不明"}${pinned.get(t) === version ? "" : ` → ${version}`}${mark(t)}`,
        ),
        ...(tiers.some((t) => isNewer(pinned.get(t) ?? "", version))
            ? ["    注意: 今より古い版に下げる段階があります"]
            : []),
        "    CI/CD（リリース・検証）の動作が変わります。管理者以外は、実行しないでください",
        "",
    ])
        err(l);
    await confirm(ask, tried ? `${tried} で、新しい版の動作を確かめ終えましたか？ 続行しますか？` : "続行しますか？");
    const owner = await ghOwnerProblem(box, origin.owner);
    if (owner !== null) throw new Stop(1, owner);

    const known = async (name: string) =>
        (await optional(box, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${name}`])) !== null;
    if (await known(work)) err(`[INFO] 作業ブランチ ${work} が残っているので、続きから進めます。`);
    else {
        // 下の段階だけが別の版で止まっているとき（直した版に上げ直す・戻す）は、その作業ブランチから作る（main から作ると、ぶつかる）
        const low = pinned.get(tiers[0] as Tier) ?? "";
        const previous = `system-upgrade-sft-${low}`;
        const from = low !== pinned.get("main") && (await known(previous)) ? `origin/${previous}` : "origin/main";
        await prepareBranch(box, work, version, from);
    }

    await stage(box, new VerifyGh(box, repo, verifyTiming(box)), ask, target, work, version);

    // 古い形のままだと、AI が sf-tools の手順書を読めない（書き換えない）
    const stale = aiGuidanceMissing(box);
    if (stale.length > 0) {
        err(
            `[WARNING] ${stale.join("・")} の「sf-tools の案内」の行が、古い形です（AI が sf-tools の手順書を読めません）。`,
        );
        err(
            `[INFO]   ${AI_GUIDE_TEMPLATES.join(" ・ ")} の中身で、「ここから sf-tools の案内」から「ここまで sf-tools の案内」までの行を置き換えてください（その外に書いたプロジェクト独自の決まりは、そのまま）`,
        );
    }
    if (later.length > 0) {
        err(
            `[INFO] 次は ${later[0]} です。${target} で実際の変更を 1 つリリースして確かめてから、同じコマンドをもう一度実行してください（問題があれば、前の版を指定すると戻せます）。`,
        );
        return 0;
    }
    await removeWorkBranches(box, new VerifyGh(box, repo, verifyTiming(box)), tiers);
    err(`[SUCCESS] ${tiers.join(" → ")} のすべてが、${version} になりました。`);
    await refreshAdminBranch(box);
    err("[INFO] 各パソコンでは、main を取り込んだあと、次に sft を実行したときに、新しい版が自動で入ります。");
    return 0;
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
    if ((await optional(box, ["fetch", "origin", "main"])) === null) return;
    if ((await optional(box, ["merge", "--ff-only", "origin/main"])) !== null)
        box.output.err("[INFO] このフォルダ（admin ブランチ）にも、main を取り込みました。");
    else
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
async function prepareBranch(box: Toolbox, work: string, version: string, from: string): Promise<void> {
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
        for (const name of files.listDir(TEMPLATES).filter((n) => n.endsWith(".yml"))) {
            const text = files.readText(`${TEMPLATES}/${name}`);
            const to = `${WORKFLOWS}/${name}`;
            if (files.exists(to) && files.readText(to).replace(/\r/g, "") === text.replace(/\r/g, "")) continue;
            files.writeText(to, text);
            output.err(`[INFO] ワークフローを新しい版に合わせます: ${name}`);
        }
        await git(box, ["add", PKG, LOCK, WORKFLOWS], "git add に失敗しました。");
        if ((await optional(box, ["diff", "--cached", "--quiet"])) !== null)
            throw new Stop(
                1,
                `main は、すでに ${version} です。下の段階には、ふつうの PR で main の内容を入れてください。`,
            );
        await git(
            box,
            ["commit", "--no-verify", "-m", `chore: sf-tools の版を ${version} に上げる`],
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

/** 1 つの段階: PR → 検査 → 確認してマージ → リリース */
async function stage(box: Toolbox, g: VerifyGh, ask: Ask, tier: Tier, work: string, version: string): Promise<void> {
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
    // 同じコミットを段階ごとに出すので、前の段階の実行と取り違えないように、PR を作る前の実行の番号を控える
    const before = new Map<string, number | null>();
    for (const wf of checks) before.set(wf, n === "" ? await g.latestPrRun(wf, work) : 0);
    if (n === "") {
        const made = await g.prCreate(
            work,
            `chore: sf-tools の版を ${version} に上げる`,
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
        if ((await g.conclusion(id)) !== "success")
            throw new Stop(
                1,
                `${tier}: ${wf} が失敗しました（https://github.com/${g.repo}/actions/runs/${id}）。${resume}`,
            );
    }
    await confirm(ask, tier === "main" ? "本番（main）へマージしますか？" : `${tier} へマージしますか？`);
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
    if ((await g.conclusion(id)) !== "success")
        throw new Stop(
            1,
            `${tier}: wf-release が失敗しました（https://github.com/${g.repo}/actions/runs/${id}）。画面の「Re-run jobs」でやり直してから、もう一度実行してください。`,
        );
    err(`[SUCCESS] ${tier}: ${version} に上げました。`);
}

/** sft project upgrade の本体。force-* に固定した sf-tools の版を上げる。終了コードを返す */
export async function runProjectUpgrade(
    args: readonly string[],
    box: Toolbox,
    deps: ProjectUpgradeDeps,
    ask: Ask,
): Promise<number> {
    try {
        return await upgrade(args, box, deps, ask);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
