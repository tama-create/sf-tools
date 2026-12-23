/**
 * sft project create の Phase 1〜5。Phase は、admin/ の中で動く道具の箱（ctx.admin）で動く。
 *   1. 準備の確認: git・gh・node・npm・sf・code の有無と版、Java 17 以上・VS Code の Salesforce 拡張（足りなければ、案内を出して止める）、
 *      gh の認証（gh auth status が失敗したら止める。対話が要るため、gh auth login は動かさず、案内して止める）
 *   2. プロジェクトの確認: リポジトリ・クローン先の確認 → 状態ファイルを作り直す（GITHUB_OWNER・PROJECT_NAME・REPO_NAME・REPO_FULL_NAME・REPO_DIR）。
 *      SF-TOOLS の版は聞かない（GitHub Actions も、固定した npm の版の sft を使う）。sft 自身の更新はしない（版の固定: doc/design/architecture.md 2.4.2）
 *   3. リポジトリの作成: gh repo view → なければ gh repo create --private。クローン（あれば origin を確かめ、main にして pull --ff-only）。
 *      雛形（templates/）を全部コピー（コピーの前に、生成物でない未コミットの変更があれば止め、
 *      内容が違う既存のファイルは、一覧を示して確認してから上書きする）→ gitignore.template → .gitignore・sfdx-project.json の __REPO_NAME__ を置き換える
 *   4. 設定ファイルの作成: sf-tools/package.json（自分の版の固定）と package-lock.json（npm install --package-lock-only。
 *      なければ作る・あれば触らない。ロックだけがなければ作る）・sf-tools/config の metadata.txt・branches.txt（ないものだけ雛形から）・
 *      フック（sft の凍結した入口があれば）・release/ の準備・.gitmessage と commit.template
 *   5. ブランチの構成: 1) main / staging / develop 2) main / staging 3) main。branches.txt は、# の行だけを残して書き直し、
 *      BRANCH_COUNT を状態ファイルに追記する
 *
 * @packageDocumentation
 */

import { contentLines } from "../shared/branches.ts";
import { redactedOrigin } from "../shared/origin.ts";
import { joinPath, scopeBox } from "../shared/scoped-box.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { cloneMatchesRepo } from "./admin-clone.ts";
import { type CreateCtx, CreateStop, confirmYes, exec, kvLine, must, state } from "./create-state.ts";
import { checkJava, setupHooks, setupReleaseDir } from "./doctor.ts";

const OWNER_RE = /^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
/** リポジトリの中の、段階（ブランチ）の一覧の場所 */
export const BRANCHES_REL = "sf-tools/config/branches.txt";

/** クローン（REPO_DIR）の中で動く道具の箱 */
export const repoBox = (ctx: CreateCtx, repoDir: string): Toolbox => scopeBox(ctx.admin, repoDir);

/** Phase 1: 準備の確認（git・gh・node・npm・sf・code・openssl の有無と版、Java・VS Code の拡張、gh の認証）。足りなければ案内を出して止める */
export async function phaseCheckEnv(ctx: CreateCtx): Promise<void> {
    const box = ctx.admin;
    const err = (l: string) => box.output.err(l);
    err("[HEADER] 環境チェック");
    if (!/[\\/]admin$/.test(ctx.adminDir))
        throw new CreateStop(1, "このスクリプトは、管理者用の作業フォルダ（admin）から実行してください。");
    err("[INFO] 必要なツールを確認中...");
    let missing = false;
    for (const cmd of ["git", "gh", "node", "npm", "sf", "code", "openssl"]) {
        // code は Windows で code.cmd（決まった引数だけを渡す）
        const r = await exec(
            box,
            cmd,
            cmd === "openssl" ? ["version"] : ["--version"], // openssl は、古い版だと --version がない
            cmd === "code" ? { allowCmdShell: true, timeoutMs: 60_000 } : { timeoutMs: 60_000 },
        );
        if (r === null) {
            err(`[ERROR]   ❌ ${cmd} が見つかりません`);
            missing = true;
        } else err(`[INFO]   ✅ ${cmd}: ${r.output.replace(/\r/g, "").split("\n")[0] ?? ""}`);
    }
    // Java 17 以上と、VS Code の Salesforce 拡張（Apex 拡張の要件）。管理者が、開発者と同じ環境をそろえてから始めるため、止める
    if (box.env("GITHUB_ACTIONS") !== "true") {
        // 記録（24 時間の省略）は使わない: 新しいプロジェクトを作る前に、必ず確かめる
        const { platform, isExecutable } = ctx.deps.doctor;
        if (!(await checkJava(box, { platform, isExecutable }, "ERROR"))) missing = true;
        if (!(await vscodeExtension(box))) missing = true;
    }
    if (missing) throw new CreateStop(1, "必要なツールが不足しています。インストール後に再実行してください。");
    err("[INFO] GitHub CLI の認証状態を確認中...");
    const auth = await exec(box, "gh", ["auth", "status"]);
    if (auth === null || auth.code !== 0)
        throw new CreateStop(
            1,
            "GitHub CLI が未認証です。gh auth login でログインしてから、もう一度実行してください。",
        );
    err("[SUCCESS] 完了: 環境チェック OK。");
}

const VSCODE_EXT = "salesforce.salesforcedx-vscode";

/** VS Code に Salesforce の拡張があるか（code がない・SF_TOOLS_SKIP_VSCODE_CHECK=1 は確かめない） */
async function vscodeExtension(box: Toolbox): Promise<boolean> {
    if (box.env("SF_TOOLS_SKIP_VSCODE_CHECK") === "1") return true;
    const r = await exec(box, "code", ["--list-extensions"], { allowCmdShell: true });
    if (r === null) return true; // code がない（上で、ないことを出している）
    const list = r.code === 0 ? r.stdout.replace(/\r/g, "").split("\n") : [];
    if (list.some((l) => l.trim().toLowerCase() === VSCODE_EXT)) return true;
    const e = (s: string) => box.output.err(`[ERROR] ${s}`);
    e(`VS Code に、Salesforce の拡張機能（Salesforce Extension Pack: ${VSCODE_EXT}）が入っていません。`);
    e("  対処: 次のコマンドで入れてください（入れたあと、VS Code を開き直します）。");
    e(`    code --install-extension ${VSCODE_EXT}`);
    e(
        "  別の VS Code（Insiders など）に入れていて、この確認を省くときは、環境変数 SF_TOOLS_SKIP_VSCODE_CHECK=1 を設定します。",
    );
    return false;
}

/** Phase 2: リポジトリ・クローン先の確認と、状態ファイルの作り直し */
export async function phaseProjectInfo(ctx: CreateCtx): Promise<void> {
    const box = ctx.admin;
    const err = (l: string) => box.output.err(l);
    err("[HEADER] プロジェクト情報の確認");
    const { owner, project } = ctx;
    if (project === "") throw new CreateStop(1, "プロジェクト名が設定されていません。");
    const repoName = `force-${project}`;
    const full = `${owner}/${repoName}`;
    const repoDir = `${ctx.adminDir}/${repoName}`;
    if (!OWNER_RE.test(owner))
        throw new CreateStop(
            1,
            `GitHub オーナー名が無効です: "${owner}"\n  オーナー名は、英数字とハイフンのみ使えます（先頭・末尾は英数字）。`,
        );
    err(`[INFO]   GitHub オーナー: ${owner}`);
    err(`[INFO]   リポジトリ名: ${repoName}（force- + ${project}）`);
    for (const l of [
        "",
        "  --------------------------------------------------",
        `  リポジトリ : ${full}`,
        `  クローン先 : ${repoDir}`,
        "  --------------------------------------------------",
        "",
    ])
        err(l);
    if (!(await confirmYes(ctx.ask, "▶ よろしいですか？", "セットアップを中断しました。")))
        throw new CreateStop(1, "セットアップを中断しました。");

    const text = [
        kvLine("GITHUB_OWNER", owner),
        kvLine("PROJECT_NAME", project),
        kvLine("REPO_NAME", repoName),
        kvLine("REPO_FULL_NAME", full),
        kvLine("REPO_DIR", repoDir),
    ].join("");
    try {
        box.files.writeText(ctx.envFile, text);
    } catch {
        throw new CreateStop(1, `状態ファイルに書き込めません: ${ctx.adminDir}/${ctx.envFile}`);
    }
    ctx.deps.restrict(joinPath(ctx.adminDir, ctx.envFile));
    err("[SUCCESS] 完了: プロジェクト情報の確認 OK。");
}

/** 雛形の相対パス → 置き先の相対パス（gitignore.template → .gitignore。npm は .gitignore という名前を公開物に入れないため） */
const placedAs = (rel: string): string => (rel === "gitignore.template" ? ".gitignore" : rel);

/** 雛形の置き先のほかに、sft project create がリポジトリに作るファイル */
const GENERATED_FILES = [
    "sfdx-project.json",
    ".gitmessage",
    "sf-tools/package.json",
    "sf-tools/package-lock.json",
    "sf-tools/config/metadata.txt",
    "sf-tools/config/branches.txt",
];

/** ブランチごとのリリースのファイル（Phase 4 が、今のブランチの分を置く） */
const RELEASE_FILE = /^sf-tools\/release\/.+\/(deploy-target\.txt|remove-target\.txt|README\.md)$/;

/**
 * クローンの未コミットの変更が、sft project create が作るファイル（雛形の置き先・GENERATED_FILES）だけかを確かめる。
 * ほかの変更があれば止める（初回のコミットに巻き込まない）。状態を読めないときも止める
 */
export async function assertOnlyGeneratedChanges(ctx: CreateCtx, dir: string): Promise<void> {
    const box = ctx.admin;
    const r = await exec(box, "git", [
        "-C",
        dir,
        "status",
        "--porcelain",
        "-z",
        "--untracked-files=all",
        "--no-renames",
    ]);
    if (r === null || r.code !== 0) throw new CreateStop(1, `クローンの状態を確かめられません（git status）: ${dir}`);
    const generated = new Set(box.files.walkFiles(ctx.deps.templatesDir).map(placedAs));
    for (const path of GENERATED_FILES) generated.add(path);
    const others = r.stdout
        .split("\0")
        .filter((l) => l !== "")
        .map((l) => l.slice(3))
        .filter((path) => !generated.has(path) && !RELEASE_FILE.test(path));
    if (others.length > 0)
        throw new CreateStop(
            1,
            `クローンに、sft project create が作るものではない、未コミットの変更があります: ${dir}\n${others
                .slice(0, 20)
                .map((path) => `  ${path}`)
                .join("\n")}\nコミットするか退避してから、もう一度実行してください。`,
        );
}

/** すでにあって、雛形と内容が違うファイルは、一覧を示して確認してから上書きする */
async function confirmOverwrite(ctx: CreateCtx, dir: string, repoName: string): Promise<void> {
    const box = ctx.admin;
    const tmpl = ctx.deps.templatesDir;
    const same = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");
    const differs = box.files.walkFiles(tmpl).filter((rel) => {
        const to = `${dir}/${placedAs(rel)}`;
        if (!box.files.exists(to)) return false;
        let text = box.files.readText(`${tmpl}/${rel}`);
        if (rel === "sfdx-project.json") text = text.split("__REPO_NAME__").join(repoName);
        return !same(box.files.readText(to), text);
    });
    if (differs.length === 0) return;
    box.output.err("[WARNING] 次のファイルは、すでにあり、雛形と内容が違います。続けると、雛形で上書きします:");
    for (const rel of differs) box.output.err(`[WARNING]   ${placedAs(rel)}`);
    if (!(await confirmYes(ctx.ask, "▶ 上書きしてよろしいですか？", "セットアップを中断しました。")))
        throw new CreateStop(1, "セットアップを中断しました。");
}

/** Phase 3: リポジトリの作成とクローン、雛形のコピー */
export async function phaseRepoCreate(ctx: CreateCtx): Promise<void> {
    const box = ctx.admin;
    const err = (l: string) => box.output.err(l);
    const s = state(ctx, "REPO_FULL_NAME", "REPO_DIR", "REPO_NAME");
    const full = s.REPO_FULL_NAME as string;
    const dir = s.REPO_DIR as string;
    const owner = s.GITHUB_OWNER ?? ctx.owner;
    err("[HEADER] リポジトリ作成");
    const view = async () => (await exec(box, "gh", ["repo", "view", full, "--json", "name"]))?.code === 0;
    if (await view()) err(`[WARNING] リポジトリはすでに存在します。作成をスキップします: ${full}`);
    else {
        err("[INFO] GitHub リポジトリを作成中...");
        // 常に Private で作る（作成の成否は、直後の gh repo view で確かめる）
        await exec(box, "gh", ["repo", "create", full, "--private"]);
        if (!(await view()))
            throw new CreateStop(
                1,
                `リポジトリの作成に失敗しました。\n考えられる原因:\n  - GitHub ユーザー名・組織名が誤っている（入力値: ${owner}）\n  - GitHub CLI の認証トークンの権限が不足している → gh auth status で確認`,
            );
        err(`[SUCCESS] リポジトリを作成しました: ${full}`);
    }

    // クローン（あれば使う）
    if (box.files.exists(`${dir}/.git`)) {
        // 別のリポジトリのクローン（オーナー違い・XXXX は同じ）に、このあとの Phase が、コミット・push しないため
        if (!(await cloneMatchesRepo(box, dir, owner, s.REPO_NAME as string)))
            throw new CreateStop(
                1,
                `クローン先（${dir}）は、${full} のクローンではありません（origin: ${await redactedOrigin(box, dir)}）。`,
            );
        err(`[WARNING] クローン先ディレクトリが既に存在します。クローンをスキップします: ${dir}`);
        // 途中の操作・人の変更があれば、切り替え・取り込みの前に止める
        if (["MERGE_HEAD", "rebase-merge", "rebase-apply"].some((n) => box.files.exists(`${dir}/.git/${n}`)))
            throw new CreateStop(
                1,
                `クローンで、マージかリベースが途中です。済ませるか取りやめてから、実行してください: ${dir}`,
            );
        await assertOnlyGeneratedChanges(ctx, dir);
        // main にいること（admin ブランチのまま、あとの Phase が commit すると、admin に入ってしまう）
        const cur = (await exec(box, "git", ["-C", dir, "symbolic-ref", "--short", "HEAD"]))?.stdout.trim() ?? "";
        if (cur !== "main")
            await must(
                box,
                "git",
                ["-C", dir, "checkout", "main"],
                `クローンを main に切り替えられません（現在: ${cur || "不明"}）: ${dir}`,
            );
        if ((await exec(box, "git", ["-C", dir, "ls-remote", "--exit-code", "--heads", "origin", "main"]))?.code === 0)
            await must(
                box,
                "git",
                ["-C", dir, "pull", "--ff-only", "origin", "main"],
                `main を最新にできません（git pull --ff-only に失敗）: ${dir}`,
            );
    } else if (box.files.exists(dir)) {
        throw new CreateStop(
            1,
            `クローン先ディレクトリが既に存在しますが Git リポジトリではありません: ${dir}\n手動で削除してから再実行してください。`,
        );
    } else {
        err("[INFO] リポジトリをクローン中...");
        // core.longpaths=true: Windows のパスの長さの上限（260 文字）対策。クローンの設定に残る（ほかの OS では無視される）
        await must(
            box,
            "git",
            ["clone", "-c", "core.longpaths=true", `https://github.com/${full}.git`, dir],
            "クローンに失敗しました。",
        );
        err(`[SUCCESS] リポジトリをクローンしました: ${dir}`);
    }

    // 再実行で、人の変更を上書き・巻き込まない
    await assertOnlyGeneratedChanges(ctx, dir);
    await confirmOverwrite(ctx, dir, s.REPO_NAME as string);

    // 雛形のコピー（templates/ には、force-* にそのまま置くものだけを入れる決まり。除外はしない。同名は上書き）
    const tmpl = ctx.deps.templatesDir;
    err(`[INFO] テンプレートファイルをコピー中: ${tmpl} → ${dir}`);
    const repo = repoBox(ctx, dir);
    try {
        const files = box.files.walkFiles(tmpl);
        if (files.length === 0) throw new Error("empty"); // 雛形がない（配置の誤り・公開物に入っていない）まま、成功にしない
        for (const rel of files) {
            const to = placedAs(rel);
            const slash = to.lastIndexOf("/");
            if (slash > 0) repo.files.makeDir(to.slice(0, slash));
            repo.files.writeText(to, box.files.readText(`${tmpl}/${rel}`));
        }
    } catch {
        throw new CreateStop(1, "テンプレートファイルのコピーに失敗しました。");
    }
    err("[SUCCESS] テンプレートファイルをコピーしました");
    if (repo.files.exists("sfdx-project.json")) {
        try {
            repo.files.writeText(
                "sfdx-project.json",
                repo.files
                    .readText("sfdx-project.json")
                    .split("__REPO_NAME__")
                    .join(s.REPO_NAME as string),
            );
        } catch {
            throw new CreateStop(1, "sfdx-project.json のプレースホルダー置換に失敗しました。");
        }
        err(`[SUCCESS] sfdx-project.json のプロジェクト名を設定しました: ${s.REPO_NAME}`);
    }
    err("[SUCCESS] 完了: リポジトリ作成 OK。");
}

/**
 * force-* に、この sft の版を固定する（architecture.md 4.2）: sf-tools/package.json に依存を書き、package-lock.json を作る。
 * GitHub Actions は `npm ci --prefix sf-tools` で、この版を入れる。すでに package.json があれば、上書きしない（版の更新は project upgrade）。
 * 開発中の版（0.0.0-dev.*。ソースから動かしたとき）は、npm にないため、固定しない（警告）
 */
async function pinSftVersion(ctx: CreateCtx, repo: Toolbox): Promise<void> {
    const err = (l: string) => repo.output.err(l);
    const pkg = "sf-tools/package.json";
    const lockTo = async (): Promise<void> => {
        const r = await exec(repo, "npm", [
            "install",
            "--package-lock-only",
            "--ignore-scripts",
            "--prefix",
            "sf-tools",
        ]);
        if (r === null || r.code !== 0)
            throw new CreateStop(
                1,
                "sf-tools/package-lock.json の作成に失敗しました（npm install --package-lock-only --prefix sf-tools）。",
            );
    };
    if (repo.files.exists(pkg)) {
        // 前回、ロックファイルの作成で止まったときは、package.json だけが残っている。ロックファイルがなければ、作る（Actions の npm ci に要る）
        if (!repo.files.exists("sf-tools/package-lock.json")) {
            err("[INFO] sf-tools/package-lock.json がないため、作ります。");
            await lockTo();
        } else err("[INFO] sf-tools/package.json があるため、SF-TOOLS の版の固定は、そのままにします。");
        return;
    }
    const version = ctx.deps.version;
    if (/^0\.0\.0-dev/.test(version)) {
        err(
            `[WARNING] この sft（${version}）は開発中の版のため、force-* に版を固定しません。GitHub Actions が動くように、sf-tools/package.json を、公開された版で作ってください。`,
        );
        return;
    }
    repo.files.writeText(
        pkg,
        `${JSON.stringify({ private: true, dependencies: { "@tama-create/sf-tools": version } }, null, 2)}\n`,
    );
    await lockTo();
    err(
        `[SUCCESS] SF-TOOLS の版を固定しました: @tama-create/sf-tools@${version}（sf-tools/package.json・package-lock.json）`,
    );
}

/** Phase 4: 設定ファイル（sf-tools/package.json・config・フック・release/ など）の作成 */
export async function phaseGenFiles(ctx: CreateCtx): Promise<void> {
    const s = state(ctx, "REPO_DIR");
    const repo = repoBox(ctx, s.REPO_DIR as string);
    const err = (l: string) => repo.output.err(l);
    err("[HEADER] ファイル生成");
    err("[INFO] SF-TOOLS の初期設定ファイルを生成中...");
    // 設定ファイル: ないものだけ、雛形からコピーする（失敗は止める）
    try {
        repo.files.makeDir("sf-tools/config");
        for (const name of ["metadata.txt", "branches.txt"]) {
            const to = `sf-tools/config/${name}`;
            if (!repo.files.exists(to))
                repo.files.writeText(to, repo.files.readText(`${ctx.deps.templatesDir}/sf-tools/config/${name}`));
        }
    } catch {
        throw new CreateStop(1, "設定ファイルの初期化に失敗しました。");
    }
    err("[SUCCESS] 設定ファイルの確認が完了しました。");
    await pinSftVersion(ctx, repo);
    await setupHooks(repo, ctx.deps.doctor);
    await setupReleaseDir(repo, ctx.deps.doctor);
    // コミットメッセージの雛形（失敗は警告で続ける）
    try {
        repo.files.writeText(".gitmessage", repo.files.readText(ctx.deps.gitmessageFile));
        if ((await exec(repo, "git", ["config", "commit.template", ".gitmessage"]))?.code !== 0)
            throw new Error("config");
        err("[SUCCESS] コミットメッセージテンプレートの設置が完了しました。");
    } catch {
        err("[WARNING] コミットメッセージテンプレートの設置に失敗しました（続行します）");
    }
    err("[SUCCESS] 完了: 設定ファイルの生成 OK。");
}

/** 選べる段階の構成（main・staging・develop の 3 段階・main と staging の 2 段階・main だけ） */
export const BRANCH_CHOICES: readonly (readonly string[])[] = [
    ["main", "staging", "develop"],
    ["main", "staging"],
    ["main"],
];

/** branches.txt の書き直し: # の行（先頭の空白は可）だけを残し、空行 1 行のあとに、選んだブランチを 1 行ずつ */
export function rewriteBranches(current: string | null, branches: readonly string[]): string {
    const comments = (current ?? "")
        .split("\n")
        .map((l) => l.replace(/\r$/, ""))
        .filter((l) => /^\s*#/.test(l));
    // ファイルの最後の行に改行がなくても読む。最後の空の要素は、# ではないので落ちる
    return [...comments, "", ...branches].map((l) => `${l}\n`).join("");
}

/** Phase 5: 段階（ブランチ）の構成を選び、branches.txt に書く */
export async function phaseSetupBranches(ctx: CreateCtx): Promise<void> {
    const s = state(ctx, "REPO_DIR");
    const repo = repoBox(ctx, s.REPO_DIR as string);
    const err = (l: string) => repo.output.err(l);
    err("[HEADER] ブランチ構成");
    for (const l of [
        "",
        "  ブランチ構成を選択してください:",
        "  ──────────────────────────────────────────────────────",
        "  [1] main / staging / develop",
        "      標準構成。develop → staging → main の3段階",
        "",
        "  [2] main / staging",
        "      develop を使わない場合。staging → main の2段階",
        "",
        "  [3] main",
        "      小規模プロジェクト・単独開発向け",
        "  [q] 中断",
        "  ──────────────────────────────────────────────────────",
        "",
    ])
        err(l);
    const k = await ctx.deps.prompts.key("  番号を入力 [1-3/q]: ", /^[1-3qQ]$/);
    if (k === "quit" || /^[qQ]$/.test(k)) throw new CreateStop(1, "中断しました。");
    const branches = BRANCH_CHOICES[Number(k) - 1] as readonly string[];
    try {
        repo.files.makeDir("sf-tools/config");
        const cur = repo.files.exists(BRANCHES_REL) ? repo.files.readText(BRANCHES_REL) : null;
        repo.files.writeText(BRANCHES_REL, rewriteBranches(cur, branches));
    } catch {
        throw new CreateStop(1, `branches.txt の更新に失敗しました: ${s.REPO_DIR}/${BRANCHES_REL}`);
    }
    err(`[SUCCESS] branches.txt を更新しました: ${branches.join(" ")}`);
    // 再実行のたびに追記する（読むときは最後の行の値）
    try {
        ctx.admin.files.appendText(ctx.envFile, kvLine("BRANCH_COUNT", String(branches.length)));
    } catch {
        throw new CreateStop(1, `状態ファイルに書き込めません: ${ctx.adminDir}/${ctx.envFile}`);
    }
    err(`[SUCCESS] 完了: ブランチ構成 OK（${branches.length} 階層）。`);
}

/** branches.txt の main 以外のブランチ（コメント・空行を除く） */
export function nonMainBranches(text: string): string[] {
    return contentLines(text).filter((b) => b !== "main");
}
