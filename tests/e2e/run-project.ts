// tests/e2e/run-project.ts - e2e の通し検証の第 1 段: プロジェクトの作成（sft project create）と、できたものの確認
// tests/e2e/run.sh の _set_project・_fresh_start・「確認」の前半（Secret・Variable・ブランチ・ワークフロー・管理者用フォルダ・Token の漏れ）の移し先
// （段階 6 の C。doc/stage6-plan.md）。外との出入りは、RunCtx で受け取る（テストで偽物にするため）。
//
// 質問への答えは、標準入力に流す（run-input.ts）。ブラウザは開かない（差し替え: shims.ts）。

import { delimiter } from "node:path";
import { ghOwnerCandidates } from "../../src/core/shared/gh-identity.ts";
import type { Toolbox } from "../../src/core/shared/toolbox.ts";
import { type CleanupCtx, cleanupAll } from "./cleanup.ts";
import { E2eRepo } from "./github.ts";
import { isTargetProject, nativePath, newProjectName } from "./guards.ts";
import { RepoState } from "./repo-state.ts";
import { scanSecrets } from "./report.ts";
import { type Checker, type ExecCtx, execSft, runOk, runRefused, showFileTail } from "./run-core.ts";
import { makeIdentityInput, makeInput, makeResumeInput, type ToolsBranch, toStdin } from "./run-input.ts";
import { installShims } from "./shims.ts";

/** run.ts の、実行時の選択（コマンドラインのオプション） */
export type RunOpts = {
    keep: boolean;
    noActions: boolean;
    resume: boolean;
    interrupt: boolean;
    addTierCheck: boolean;
    withArgs: boolean;
    layout: number | null;
    yes: boolean;
};

export type RunCtx = CleanupCtx &
    ExecCtx & {
        box: Toolbox;
        /** y/N の確認。q は例外 */
        askYn: (question: string) => Promise<boolean>;
        makeDir: (path: string) => void;
        /** 手元の sf-tools（このリポジトリ）のフォルダ */
        toolsRoot: string;
    };

/** 作ったプロジェクトの、名前と場所 */
export type ProjectInfo = {
    project: string;
    repoName: string;
    repoFull: string;
    /** 作業フォルダ（{E2E_HOME_ROOT}/{E2E_OWNER}/{project}。Git Bash の形でよい） */
    work: string;
    /** sft job に渡す引数。既定は空（作業フォルダの下のクローンの git remote から決まる） */
    jobArgs: string[];
};

export function projectInfo(
    env: Readonly<Record<string, string | undefined>>,
    withArgs: boolean,
    project: string,
): ProjectInfo {
    const owner = env.E2E_OWNER ?? "";
    const root = (env.E2E_HOME_ROOT ?? "").replace(/\/+$/, "");
    const repoName = `force-${project}`;
    return {
        project,
        repoName,
        repoFull: `${owner}/${repoName}`,
        work: `${root}/${owner}/${project}`,
        jobArgs: withArgs ? ["--owner", owner, "--project", project] : [],
    };
}

/** 段階の、Secret・Variable の名前の末尾 */
export const suffixOf = (tier: string): string =>
    tier === "main" ? "PROD" : tier === "staging" ? "STG" : tier === "develop" ? "DEV" : "";

/** 層数（1・2・3）から、リリースの順（develop → staging → main）の段階 */
export function tiersOf(layout: number): string[] {
    return layout === 3 ? ["develop", "staging", "main"] : layout === 2 ? ["staging", "main"] : ["main"];
}

/** 中断→再開（--interrupt）の 1 回目が止まった時点の状態（再開すると変わるため、止まった直後に記録する） */
export type MidState = {
    /** 1 回目の終了コード（失敗のはず） */
    rc1: number;
    out1: string;
    /** git の差し替えが、main への push を 1 回だけ止めたか */
    pushBlocked: boolean;
    repoExists: boolean;
    mainExists: boolean;
    /** 進捗ファイルの SF_INIT_DONE_PHASE（なければ空） */
    progress: string;
};

export type FreshResult = { info: ProjectInfo; initOut: string; initRc: number; mid?: MidState };

/**
 * 前掃除 → 新しいプロジェクトの作成。作業フォルダを作り、sft project create に、質問への答えを流す（出力は ${tmp}/sft-create.out にも残す）。
 * 前掃除の失敗・オーナーの選択の不可は、例外
 */
export async function freshStart(
    rc: RunCtx,
    opts: RunOpts,
    layout: number,
    tools: ToolsBranch,
    interrupt = false,
): Promise<FreshResult> {
    if (!(await cleanupAll(rc, "delete"))) throw new Error("前回のテスト用リソースを削除できませんでした。");
    const info = projectInfo(rc.env, opts.withArgs, newProjectName(new Date(rc.now())));
    if (!isTargetProject(info.project)) throw new Error(`プロジェクト名が不正です: ${info.project}`);
    rc.makeDir(info.work);
    rc.log("HEADER", `sft project create を実行します（${info.repoFull}。${layout} 層）`);

    const env = rc.env;
    let identity: string[] = [];
    const args = ["project", "create"];
    if (opts.withArgs) args.push("--owner", env.E2E_OWNER ?? "", "--project", info.project);
    else {
        const cands = await ghOwnerCandidates(rc.box, "admin");
        const ident = makeIdentityInput(env.E2E_OWNER ?? "", info.project, cands);
        if (ident === null)
            throw new Error(
                `対話の入力（オーナーの選択）を作れません: gh のログインの候補に、${env.E2E_OWNER ?? ""} がありません。`,
            );
        identity = ident;
    }
    // sft は、手元の sf-tools のブランチを聞かない（シェル版の Phase 2 の確認はない）ため、localBranch は渡さない
    const body = makeInput(
        layout,
        tools,
        { pat: env.E2E_PAT_TOKEN ?? "", slack: env.E2E_SLACK_BOT_TOKEN ?? "", channel: env.E2E_SLACK_CHANNEL_ID ?? "" },
        null,
    );
    if (body === null) throw new Error(`層数が不正です: ${layout}`);
    if (interrupt) return interruptedStart(rc, info, args, identity, body, layout);
    // 管理者向けの確認（先頭の identity。--with-args のときは、引数で指定するため、なし）を含め、すべて標準入力で流す
    const initRc = await execSft(rc, "sft-create", info.work, args, {
        input: toStdin([...identity, ...body]),
        tee: true,
        env: { SFT_SECRET_STDIN: "1" },
    });
    return { info, initOut: `${rc.tmp}/sft-create.out`, initRc };
}

/** 本物の git の場所（where・which の最初の行）。見つからなければ例外 */
export async function findRealGit(rc: Pick<RunCtx, "run" | "platform">): Promise<string> {
    const r = await rc
        .run(rc.platform === "win32" ? "where" : "which", ["git"], { timeoutMs: 30_000 })
        .catch(() => null);
    const first = r !== null && r.code === 0 ? (r.stdout.replace(/\r/g, "").split("\n")[0] ?? "").trim() : "";
    if (first === "") throw new Error("git が見つかりません。");
    return first;
}

/**
 * 中断→再開（--interrupt）: ① git の差し替えで、main への push を 1 回だけ失敗させ、sft project create を、初回コミットの push（Phase 8）で止める。
 * 止まった時点の状態（リポジトリ・main・進捗）を記録する（再開すると、変わるため）。② 「続きをやる」で再開する。
 * 差し替えは、1 回目だけ、PATH の先頭に置く（ほかは本物の git）
 */
async function interruptedStart(
    rc: RunCtx,
    info: ProjectInfo,
    args: readonly string[],
    identity: readonly string[],
    body: readonly string[],
    layout: number,
): Promise<FreshResult> {
    const gdir = `${rc.tmp}/gitfail`;
    const mark = `${rc.tmp}/git-push-failed`;
    installShims(gdir, (rc.platform ?? process.platform) as NodeJS.Platform, ["git"]);
    const realGit = await findRealGit(rc);
    const basePath = rc.env.PATH ?? rc.env.Path ?? "";
    const path = `${gdir}${delimiter}${rc.shimDir}${delimiter}${basePath}`;
    rc.log("HEADER", "（中断→再開）1 回目: Phase 8 の push を、わざと失敗させます");
    const rc1 = await execSft(rc, "sft-create-1", info.work, args, {
        input: toStdin([...identity, ...body]),
        env: { SFT_SECRET_STDIN: "1", E2E_REAL_GIT: realGit, E2E_GIT_FAIL_MARK: mark, PATH: path, Path: path },
    });
    const { state } = openRepo(rc, info.repoFull);
    const progressText = rc.readFile(nativePath(`${info.work}/admin/.sf-init-${info.project}.progress`)) ?? "";
    const mid: MidState = {
        rc1,
        out1: `${rc.tmp}/sft-create-1.out`,
        pushBlocked: rc.exists(mark),
        repoExists: (await state.gh.gh(["repo", "view", info.repoFull, "--json", "name"])) !== null,
        mainExists: await state.hasBranch("main"),
        progress: /^SF_INIT_DONE_PHASE=(\d+)/m.exec(progressText)?.[1] ?? "",
    };
    rc.log("HEADER", "sft project create を再開します（「続きをやる」を選びます）");
    // 再開の入力: [オーナーの選択・XXXX・確認] → 管理者向けの警告の確認 Y → 「続きをやる」1 → Phase 10 のログイン先（段階の数だけ 1）
    const initRc = await execSft(rc, "sft-create", info.work, args, {
        input: toStdin(makeResumeInput(identity, layout)),
        tee: true,
        env: { SFT_SECRET_STDIN: "1" },
    });
    return { info, initOut: `${rc.tmp}/sft-create.out`, initRc, mid };
}

/** 中断→再開の確認（止まった時点の状態と、再開が正しかったこと） */
export async function verifyInterrupt(
    rc: RunCtx,
    chk: Checker,
    repo: RepoState,
    mid: MidState,
    initOut: string,
): Promise<void> {
    const out1 = rc.readFile(mid.out1) ?? "";
    const resumed = rc.readFile(initOut) ?? "";
    await chk.chk(
        `（中断→再開）1 回目の sft project create は、push の失敗で、失敗した（終了コード ${mid.rc1}）`,
        () => mid.rc1 !== 0,
    );
    await chk.chk("（中断→再開）git の差し替えが、main への push を 1 回だけ止めた", () => mid.pushBlocked);
    await chk.chk("（中断→再開）失敗の画面に、復旧の手順（「続きをやる」を選ぶ）が案内された", () =>
        out1.includes("「続きをやる」を選ぶと"),
    );
    await chk.chk("（中断→再開）中断した時点で、リポジトリは作成済み（作成後の失敗）", () => mid.repoExists);
    await chk.chk("（中断→再開）中断した時点で、GitHub に main がない（push は届いていない）", () => !mid.mainExists);
    await chk.chk(
        `（中断→再開）進捗は、Phase 7 まで（Phase 8 は、記録されない。いま: ${mid.progress === "" ? "なし" : mid.progress}）`,
        () => mid.progress === "7",
    );
    for (const [name, value] of [
        ["PAT", rc.env.E2E_PAT_TOKEN],
        ["Slack Token", rc.env.E2E_SLACK_BOT_TOKEN],
        ["認証 URL", rc.env.E2E_SFDX_AUTH_URL],
    ] as const)
        await chk.chk(
            `（中断→再開）1 回目の出力に、${name} が出ていない`,
            () => (value ?? "") === "" || !out1.includes(value as string),
        );
    await chk.chk("（中断→再開）再開の画面に、前回の続きの案内が出た（前回のセットアップは）", () =>
        resumed.includes("前回のセットアップは"),
    );
    // 初回コミット（chore: sf-tools 初期セットアップ）のあと、最初の同期のコミット（定期更新）も作る。重複を疑うのは、初回コミットが 2 つ以上あるとき
    await chk.chk("（中断→再開）再開で、初回コミットは 1 つ（重複しない）", async () => {
        const n = await repo.gh.gh([
            "api",
            `repos/${repo.gh.repo}/commits?sha=main&per_page=100`,
            "--jq",
            '[.[] | select(.commit.message | startswith("chore: sf-tools 初期セットアップ"))] | length',
        ]);
        return n?.trim() === "1";
    });
}

// ------------------------------------------------------------------------------
// 確認
// ------------------------------------------------------------------------------

/** git を、フォルダ dir で動かし、標準出力（末尾の空白を除く）を返す。失敗は null */
export async function gitOut(
    rc: Pick<RunCtx, "run">,
    dir: string,
    args: readonly string[],
    nativeDir: (p: string) => string,
): Promise<string | null> {
    const r = await rc.run("git", ["-C", nativeDir(dir), ...args], { timeoutMs: 120_000 }).catch(() => null);
    return r !== null && r.code === 0 ? r.stdout.replace(/\r/g, "").trim() : null;
}

/** リポジトリの構成（層数）を、ブランチから判定する（1 = main のみ / 2 = + staging / 3 = + staging・develop） */
export async function detectLayout(repo: RepoState): Promise<number> {
    const staging = await repo.hasBranch("staging");
    if (staging && (await repo.hasBranch("develop"))) return 3;
    return staging ? 2 : 1;
}

/** Secret・Variable・ブランチ・ワークフローの確認（リポジトリの状態） */
export async function verifyBasics(
    rc: RunCtx,
    chk: Checker,
    repo: RepoState,
    tools: ToolsBranch,
    tiers: readonly string[],
): Promise<void> {
    void rc;
    for (const s of ["PAT_TOKEN", "SF_PRIVATE_KEY", "SLACK_BOT_TOKEN"])
        await chk.chk(`Secret ${s} が登録されている`, () => repo.hasSecret(s));
    // SF_TOOLS_BRANCH は、開発版のときだけ登録される（配布版は、未設定 = Actions が main を使う）
    if (tools === "main")
        await chk.chk("Variable SF_TOOLS_BRANCH が登録されていない（配布版）", () =>
            repo.noVariable("SF_TOOLS_BRANCH"),
        );
    else await chk.chk("Variable SF_TOOLS_BRANCH が登録されている", () => repo.hasVariable("SF_TOOLS_BRANCH"));
    await chk.chk("Variable SLACK_CHANNEL_ID が登録されている", () => repo.hasVariable("SLACK_CHANNEL_ID"));
    for (const t of tiers) {
        const sfx = suffixOf(t);
        await chk.chk(`Secret SF_CONSUMER_KEY_${sfx} が登録されている`, () => repo.hasSecret(`SF_CONSUMER_KEY_${sfx}`));
        await chk.chk(`Variable SF_USERNAME_${sfx} が登録されている`, () => repo.hasVariable(`SF_USERNAME_${sfx}`));
        await chk.chk(`Variable SF_INSTANCE_URL_${sfx} が登録されている`, () =>
            repo.hasVariable(`SF_INSTANCE_URL_${sfx}`),
        );
        await chk.chk(`ブランチ ${t} がある`, () => repo.hasBranch(t));
    }
    if (tools === "main")
        await chk.chk("SF_TOOLS_BRANCH が未設定（配布版。Actions は main を使う）", () =>
            repo.noVariable("SF_TOOLS_BRANCH"),
        );
    else await chk.chk("SF_TOOLS_BRANCH が development", () => repo.varEquals("SF_TOOLS_BRANCH", "development"));
    await chk.chk("SLACK_CHANNEL_ID が入力した共有チャンネルの ID", () =>
        repo.varEquals("SLACK_CHANNEL_ID", rc.env.E2E_SLACK_CHANNEL_ID ?? ""),
    );
    for (const w of ["wf-metasync.yml", "wf-release.yml", "wf-sequence.yml", "wf-validate.yml"])
        await chk.chk(`ワークフロー ${w} がある`, () => repo.hasWorkflow(w));
    await chk.chk("廃止したワークフロー wf-propagate.yml がない（下りの伝播はしない）", () =>
        repo.noWorkflow("wf-propagate.yml"),
    );
}

/** 管理者用のクローンに、固定した版が入っていないと、最初の sft の実行が「npm ci で入れますか？」と聞く（受け渡し: 設計 4.2）。その答え（Y）の入力 */
export function delegInput(rc: Pick<RunCtx, "isDir">, clone: string): string {
    return rc.isDir(`${clone}/sf-tools/node_modules/@tama-create/sf-tools`) ? "" : "Y\n";
}

/** 管理者用フォルダ（admin）と、admin ブランチの確認（新しく作ったときだけ） */
export async function verifyAdmin(
    rc: RunCtx,
    chk: Checker,
    repo: RepoState,
    info: ProjectInfo,
    initOut: string,
    opts: RunOpts,
    nativeDir: (p: string) => string,
): Promise<void> {
    const clone = `${info.work}/admin/${info.repoName}`;
    const envFile = `${info.work}/admin/.sf-init-${info.project}.env`;
    const progress = `${info.work}/admin/.sf-init-${info.project}.progress`;
    const out = rc.readFile(initOut) ?? "";
    const git = (...a: string[]): Promise<string | null> => gitOut(rc, clone, a, nativeDir);
    const noStateFiles = (): boolean =>
        !rc.fs.listDir(nativeDir(`${info.work}/admin`)).some((n) => n.startsWith(".sf-init"));
    const noOldDirs = (): boolean =>
        !rc.fs.listDir(nativeDir(info.work)).some((n) => n === "init" || n.startsWith("init-"));
    const inOut = (text: string): boolean => out.includes(text);
    const branchIs = async (name: string): Promise<boolean> => (await git("symbolic-ref", "--short", "HEAD")) === name;

    await chk.chk(
        `管理者用フォルダ admin/${info.repoName} ができた（作業フォルダは、フォルダ構成に頼らない場所）`,
        () => rc.fs.kind(nativeDir(`${clone}/.git`)) !== "missing",
    );
    await chk.chk(
        "完了の印（クローンの git config sf-tools.setup-complete）が付いている（状態ファイルを消しても、完了済みと判定できる）",
        async () => (await git("config", "--get", "sf-tools.setup-complete")) === "1",
    );
    await chk.chk(
        `完了後、状態ファイル（.sf-init-${info.project}.env / .progress）が、admin から消えている`,
        () => rc.fs.kind(nativeDir(envFile)) === "missing" && rc.fs.kind(nativeDir(progress)) === "missing",
    );
    await chk.chk("admin に、状態ファイルの残骸（.sf-init-*）がない", noStateFiles);
    // 完了済みの判定は、クローンで行う: 同じオーナー・XXXX で、もう一度 sft project create を実行すると、完了済みの案内が出る
    //   （入力: [オーナーの番号] XXXX、Y（続行の確認）、q（終了））
    const env = rc.env;
    let rerunInput: string;
    let rerunArgs: string[];
    if (opts.withArgs) {
        rerunInput = "Y\nq\n";
        rerunArgs = ["project", "create", "--owner", env.E2E_OWNER ?? "", "--project", info.project];
    } else {
        const ident = makeIdentityInput(env.E2E_OWNER ?? "", info.project, await ghOwnerCandidates(rc.box, "admin"));
        rerunInput = `${toStdin(ident ?? [])}q\n`;
        rerunArgs = ["project", "create"];
    }
    await chk.chk(
        "完了済みのプロジェクトで、sft project create をもう一度実行すると、完了済みの案内が出る（クローンで判定）",
        () =>
            runOk(rc, "sft-create-rerun", info.work, rerunArgs, { input: rerunInput, env: { SFT_SECRET_STDIN: "1" } }),
    );
    await chk.chk("完了済みの案内の文言が出た（セットアップが、すでに完了しています）", () =>
        (rc.readFile(`${rc.tmp}/sft-create-rerun.out`) ?? "").includes("セットアップが、すでに完了しています"),
    );
    await chk.chk("案内を終了（q）しても、状態ファイルは作られない（何も実行されていない）", noStateFiles);
    await chk.chk("古い形のフォルダ（init / init-*）ができていない", noOldDirs);
    await chk.chk("管理者用のクローンが、admin ブランチにいる（main の上で作業しない）", () => branchIs("admin"));
    await chk.chk("GitHub にも、admin ブランチがある", () => repo.hasBranch("admin"));
    await chk.chk(
        "ローカルの admin が、origin/admin を追跡している（push -u）",
        async () => (await git("rev-parse", "--abbrev-ref", "admin@{upstream}")) === "origin/admin",
    );
    await chk.chk("完了画面に、admin ブランチの案内が出た（ローカルと GitHub の両方）", () =>
        inOut("ブランチは admin です（このコンピューターと GitHub の両方にあります）"),
    );
    await chk.chk("完了画面に、admin は main から古くなる旨が出た", () => inOut("main から古くなります"));
    // 最初のメタデータの同期: セットアップが終わった瞬間に、クローンへ、同期済みのメタデータが、全部入っている
    await chk.chk("完了画面に、メタデータが同期済みである旨が出た", () => inOut("メタデータは、同期済みです"));
    await chk.chk(
        "完了直後のクローン（admin ブランチ）に、同期済みのメタデータが入っている（force-app が、空のひな型ではない）",
        async () => {
            const tree = await git("ls-tree", "-r", "--name-only", "admin");
            return (
                tree !== null &&
                tree.split("\n").some((f) => f.startsWith("force-app/") && !f.endsWith("/.gitkeep")) === true
            );
        },
    );
    await chk.chk("GitHub の main に、同期のコミット（定期更新: Salesforce変更の自動反映）がある", async () => {
        const msgs = await repo.gh.gh([
            "api",
            `repos/${info.repoFull}/commits?sha=main&per_page=10`,
            "--jq",
            ".[].commit.message",
        ]);
        return msgs?.includes("定期更新: Salesforce変更の自動反映") === true;
    });
    await chk.chk("ローカルの main が、origin/main と一致している（同期した内容を、取り込み済み）", async () => {
        const local = await git("rev-parse", "main");
        const remote = (await git("ls-remote", "origin", "refs/heads/main"))?.split(/\s+/)[0] ?? "";
        return local !== null && local !== "" && local === remote;
    });
    if (!opts.withArgs)
        await chk.chk("対話: 「force- は自動で付く。XXXX の部分だけ入力」の案内が出た", () =>
            inOut("XXXX の部分だけを入力してください"),
        );
    // sft project update-workflows: admin ブランチでは実行できる（--check は、読み取りのみ）。main（保護ブランチ）では断られる
    await chk.chk("admin ブランチで、sft project update-workflows --check が実行できる", () =>
        runOk(rc, "sft-update-wf-admin", clone, ["project", "update-workflows", "--check"], {
            input: delegInput(rc, clone),
        }),
    );
    if (
        await chk.chk(
            "管理者用のクローンを、一時的に main に切り替えた（確認のため）",
            async () => (await git("checkout", "-q", "main")) !== null,
        )
    ) {
        await chk.chk("main ブランチ（保護ブランチ）では、sft project update-workflows が断られる", () =>
            runRefused(rc, "sft-update-wf-main", clone, ["project", "update-workflows", "--check"], {
                input: delegInput(rc, clone),
            }),
        );
        await chk.chk("断られた理由が、保護ブランチ（環境ブランチ）である", () =>
            (rc.readFile(`${rc.tmp}/sft-update-wf-main.out`) ?? "").includes("では実行できません"),
        );
        await chk.chk(
            "管理者用のクローンを、admin ブランチに戻した",
            async () => (await git("checkout", "-q", "admin")) !== null,
        );
    }
}

/**
 * Token・認証 URL が、sft の出力・ログに出ていないことの確認。
 * 出力のファイルがない（text が null）ときは、optional でなければ、失敗（検査できなかったものを、「出ていない」と数えない）
 */
export async function verifyNoLeaks(
    rc: RunCtx,
    chk: Checker,
    files: readonly { name: string; text: string | null; optional?: boolean }[],
): Promise<void> {
    for (const f of files) {
        if (f.text === null) {
            if (f.optional !== true)
                await chk.chk(
                    `秘密の値（Token・認証 URL）を、${f.name} で検査できた（出力のファイルがある）`,
                    () => false,
                );
            continue;
        }
        const found = scanSecrets(f.text, rc.env);
        await chk.chk(`秘密の値（Token・認証 URL）が ${f.name} に出ていない`, () => found.length === 0);
        if (found.length > 0) rc.log("WARNING", `    見つかったもの（値は出しません）: ${found.join("、")}`);
    }
}

/** プロジェクト作成の失敗時に、出力の末尾を見せる */
export function showCreateFailure(rc: RunCtx, initOut: string): void {
    showFileTail(rc, initOut, "sft-create");
}

/** E2eRepo と RepoState を、まとめて作る（ガードを通った ctx と、リポジトリ名から） */
export function openRepo(rc: RunCtx, repoFull: string): { repo: E2eRepo; state: RepoState } {
    const repo = new E2eRepo(rc.box, rc.guardOk, repoFull);
    return { repo, state: new RepoState(repo.gh) };
}
