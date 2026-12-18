/**
 * sft project upgrade <版>: force-* に固定した sf-tools の版を上げる（管理者向け。architecture.md 4.3）。
 *   1. 警告と確認（Actions の上でも省かない。環境ブランチの上では動かさない。追跡しているファイルに未コミットの変更があれば止める）
 *   2. その版が npm にあるか確かめる（npm view <名前>\@<版> version。読み取りのみ。確認の質問の前）。ない版には書き換えない。今より古い版へは、警告に書く
 *   3. sf-tools/package.json の依存の版を書き換え、sf-tools/package-lock.json を作り直す（npm install --package-lock-only --ignore-scripts）。
 *      失敗・中断なら、package.json とロックを元に戻して止める（ロックが元からなければ、作りかけを消す）
 * コミット・プッシュはしない（update-workflows と同じ）。**ワークフローは、ここでは書き換えない**: 新しい版の雛形を知っているのは新しい版だけのため
 *   （architecture.md 4.3 の「古い版から新しい版への受け渡し --finish」は、ない）。続きの手順を表示する:
 *   npm ci --prefix sf-tools --ignore-scripts → sft project update-workflows → 同じ作業ブランチで sft push → PR（develop → staging → main の順。一方通行の規則）
 * 終わりに、CLAUDE.md・AGENTS.md の「sf-tools の案内」の行が古い形（\~/sf-tools を指す）なら、警告と置き換えの手順を出す（書き換えない。判定は shared/ai-guide.ts）
 * 引数: <版>（例 1.4.0-dev.6）。--check は、固定している版と、npm の札の一覧を表示するだけ（変更なし。<版> を一緒に指定しても使わない）
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { AI_GUIDE_TEMPLATES, aiGuidanceMissing } from "../shared/ai-guide.ts";
import { branchList, isProtectedBranch } from "../shared/branches.ts";
import { isNewer, npmJson } from "../shared/new-version.ts";
import type { Toolbox } from "../shared/toolbox.ts";

const PACKAGE = "@tama-create/sf-tools";
const PKG = "sf-tools/package.json";
const LOCK = "sf-tools/package-lock.json";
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
        const r = await box
            .run("npm", ["view", PACKAGE, "dist-tags", "--json"], { timeoutMs: 30_000 })
            .catch(() => null);
        err(`[INFO] 固定している版: ${now}`);
        if (r === null || r.code !== 0) throw new Stop(2, "npm の札の一覧を取得できません。");
        // npm の版で出力の形が違う（npmJson）ので、読み直してから 1 行にする。読めなければ、出力のまま表示する
        let tags = r.stdout;
        try {
            tags = JSON.stringify(npmJson(r.stdout), null, 1);
        } catch {
            // 表示だけなので、止めない
        }
        err(`[INFO] npm の札: ${tags.replace(/\s+/g, " ").trim()}`);
        return 0;
    }
    if (version === now) {
        err(`[SUCCESS] すでに ${now} に固定しています。`);
        return 0;
    }

    const head = await box.run("git", ["symbolic-ref", "--short", "HEAD"]).catch(() => null);
    const branch = head !== null && head.code === 0 ? head.stdout.trim() : "";
    if (branch === "") throw new Stop(1, "現在のブランチを取得できません。");
    const cfg = "sf-tools/config/branches.txt";
    const list = branchList(files.exists(cfg) ? files.readText(cfg) : null);
    for (const w of list.warnings) err(`[WARNING] ${w}`);
    if (isProtectedBranch(branch, list.branches))
        throw new Stop(
            1,
            `${branch} ブランチでは実行できません（環境ブランチです。作業用のブランチを切ってください）。`,
        );
    const st = await box.run("git", ["status", "--porcelain", "--untracked-files=no"]).catch(() => null);
    if (st === null || st.code !== 0) throw new Stop(1, "git status を取得できません。");
    if (st.stdout.trim() !== "")
        throw new Stop(
            1,
            "追跡しているファイルに、未コミットの変更があります。コミットするか退避してから、実行してください。",
        );

    // 存在の確認は読み取りのみ。質問の前に済ませる（ない版で、確認だけさせない）
    if (!(await npmVersionExists(box, version))) throw new Stop(1, `${PACKAGE}@${version} が、npm に見つかりません。`);
    for (const l of [
        "!!  force-* に固定した sf-tools の版を上げます",
        `    ${now} → ${version}（package.json・package-lock.json を書き換えます）`,
        ...(isNewer(now, version)
            ? ["    注意: 今より古い版に下げます。段階ごとの版がそろわなくなるおそれがあります"]
            : []),
        "    CI/CD（リリース・検証）の動作が変わります。管理者以外は、実行しないでください",
    ])
        err(l);
    const a = await ask("", "続行しますか？");
    if (a === "need") throw new Stop(20, "");
    if (a !== "yes") throw new Stop(1, "中断しました。");

    const before = files.readText(PKG);
    const hadLock = files.exists(LOCK);
    const beforeLock = hadLock ? files.readText(LOCK) : "";
    const next = { ...pkg, dependencies: { ...pkg.dependencies, [PACKAGE]: version } };
    // 失敗でも中断でも、書き換え前に戻す（ロックが元からなければ、作りかけを消す）
    let r: Awaited<ReturnType<Toolbox["run"]>> | null = null;
    try {
        files.writeText(PKG, `${JSON.stringify(next, null, 2)}\n`);
        r = await box
            .run("npm", ["install", "--package-lock-only", "--ignore-scripts", "--prefix", "sf-tools"], {
                timeoutMs: 300_000,
            })
            .catch(() => null);
    } finally {
        if (r === null || r.code !== 0) {
            files.writeText(PKG, before);
            if (hadLock) files.writeText(LOCK, beforeLock);
            else if (files.exists(LOCK)) files.removeFile(LOCK);
        }
    }
    if (r === null || r.code !== 0)
        throw new Stop(
            1,
            "ロックファイルの作成に失敗したため、元に戻しました（npm install --package-lock-only --prefix sf-tools）。",
        );
    err(`[SUCCESS] ${PACKAGE} の固定を ${now} → ${version} に書き換えました（${PKG}・${LOCK}）。`);
    err("[INFO] 続きの手順（ワークフローは、新しい版の雛形で書き換えます。コミット・プッシュは、行いません）:");
    err("[INFO]   1. npm ci --prefix sf-tools --ignore-scripts");
    err("[INFO]   2. sft project update-workflows（新しい版の雛形と合わせる）");
    err("[INFO]   3. sft push → PR（develop → staging → main の順に、同じコミットを出す。一方通行の規則）");
    // 古い形のままだと、AI が sf-tools の手順書を読めない（書き換えない。新しい版の雛形は、npm ci のあとで、固定した版の中に入る）
    const stale = aiGuidanceMissing(box);
    if (stale.length > 0) {
        err(
            `[WARNING] ${stale.join("・")} の「sf-tools の案内」の行が、古い形です（AI が sf-tools の手順書を読めません）。`,
        );
        err(
            `[INFO]   4. npm ci のあと、${AI_GUIDE_TEMPLATES.join(" ・ ")} の中身で、「ここから sf-tools の案内」から「ここまで sf-tools の案内」までの行を置き換える（その外に書いたプロジェクト独自の決まりは、そのまま）`,
        );
    }
    return 0;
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
