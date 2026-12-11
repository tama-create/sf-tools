// tests/e2e/doctor.ts - e2e を動かせる環境かを調べる（Windows・macOS・Linux・WSL 共通。読み取りのみ）
// tests/e2e/doctor.sh の移し先（段階 6 の C。doc/stage6-plan.md）。
// 新しい環境（Mac など）で e2e を動かす前に実行する。足りないものを、日本語で、対処つきで表示する。
// GitHub・Salesforce には何も作らず・変更せず、鍵一式の値は画面にもログにも出さない（有無と形式だけを確認する）。
// 作るのは、一時フォルダの中の、証明書の確認用ファイルだけ（終了時に削除する）。管理者向けコマンドではない（読み取りのみ）ため、警告ボックスは出さない。
//
// 【確認する内容】
//   1. 環境      : OS・Node・openssl の種類（検証の記録に書く内容）
//   2. コマンド  : git / gh / sf（npm 版）/ node / openssl
//   3. gh / git  : gh がログイン済みか・delete_repo の権限・git が GitHub に認証できるか（credential helper。無いと、https のクローンが
//                  パスワードを待って止まる。WSL・Linux で起こる）・git のユーザー名とメールアドレス（無いと、コミットで失敗する）
//   4. 鍵一式    : fixture.env の有無・権限（600。Windows は除く）・必須の項目・認証 URL の形式・gh のユーザーが E2E_GH_USER と同じか・作業フォルダ（E2E_HOME_ROOT）
//   5. openssl   : JWT 用の鍵と証明書を、sft project create と同じ関数で作れるか（PKCS#1 形式・発行先が空でないこと）
//   6. sf-tools  : 手元の sf-tools が development で、origin/development と一致しているか（GitHub Actions は origin を使うため）
//
// 【使い方】 node tests/e2e/doctor.ts
// 【戻り値】 0 = 要対応なし（注意があっても 0）/ 1 = 要対応あり
// 【次の手順】 すべて OK なら: node tests/e2e/run.ts（約 30 分。終わりに、検証の記録の 1 行が表示される）
//
// 【オプション】
//   -h, --help : このヘルプを表示する
import { accessSync, constants, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateJwtCert } from "../../src/core/project/create-connect.ts";
import type { RunResult, Toolbox } from "../../src/core/shared/toolbox.ts";
import { realToolbox } from "../../src/io/toolbox.ts";
import { type Env, FIXTURE_REQUIRED, isValidSfdxUrl, nativePath, parseFixture } from "./guards.ts";
import { type OsInfo, osLabel } from "./report.ts";

export type DoctorCtx = {
    box: Toolbox;
    /** 鍵一式のファイルの場所 */
    fixturePath: string;
    os: OsInfo;
    nodeVersion: string;
    /** 手元の sf-tools のフォルダ */
    sfToolsRoot: string;
    /** 権限（8 進の文字列。例 "600"）。Windows など、調べられない・意味がないときは null */
    fileMode: (path: string) => string | null;
    /** 書き込めるフォルダか */
    isWritableDir: (path: string) => boolean;
    makeTempDir: () => string;
    removeDir: (path: string) => void;
    /** 本人だけが使えるフォルダにする（JWT の鍵の置き場） */
    restrict: (path: string) => void;
    log: (level: string, text: string) => void;
};

export type DoctorResult = { ok: number; ng: number; warn: number };

const HINTS: Record<string, string> = {
    git: "https://git-scm.com/downloads（macOS: xcode-select --install）",
    gh: "https://cli.github.com/（macOS: brew install gh）",
    sf: "npm install -g @salesforce/cli（npm 版が前提。公式インストーラー版は非対応）",
    node: "https://nodejs.org/（macOS: brew install node）",
    openssl: "macOS は標準で入っている。Linux / WSL: sudo apt install openssl",
};

/** コマンドを動かす。起動できなければ null */
async function exec(
    box: Toolbox,
    cmd: string,
    args: string[],
    env?: Record<string, string>,
): Promise<RunResult | null> {
    return box.run(cmd, args, { timeoutMs: 60_000, ...(env === undefined ? {} : { env }) }).catch(() => null);
}

const firstLine = (r: RunResult): string =>
    (r.stdout + r.stderr)
        .split("\n")
        .find((l) => l.trim() !== "")
        ?.trim() ?? "";

export async function runDoctor(ctx: DoctorCtx): Promise<DoctorResult> {
    const res: DoctorResult = { ok: 0, ng: 0, warn: 0 };
    const ok = (t: string): void => {
        res.ok++;
        ctx.log("SUCCESS", `  [OK]   ${t}`);
    };
    const ng = (t: string, hint = ""): void => {
        res.ng++;
        ctx.log("ERROR", `  [要対応] ${t}`);
        if (hint !== "") ctx.log("ERROR", `           → ${hint}`);
    };
    const warn = (t: string, hint = ""): void => {
        res.warn++;
        ctx.log("WARNING", `  [注意] ${t}`);
        if (hint !== "") ctx.log("WARNING", `           → ${hint}`);
    };
    const box = ctx.box;

    // 1. 環境
    ctx.log("HEADER", "e2e の環境チェック（doctor.ts）");
    ctx.log("INFO", "1. 環境");
    ctx.log("INFO", `  OS     : ${osLabel(ctx.os)}`);
    ctx.log("INFO", `  Node   : ${ctx.nodeVersion}`);
    const ssl = await exec(box, "openssl", ["version"]);
    ctx.log(
        "INFO",
        `  openssl: ${ssl !== null && ssl.code === 0 ? ssl.stdout.trim().split(/\s+/).slice(0, 2).join(" ") : "openssl なし"}`,
    );

    // 2. コマンド
    ctx.log("INFO", "2. コマンド");
    const present: Record<string, boolean> = {};
    for (const cmd of ["git", "gh", "sf", "node", "openssl"]) {
        const r = await exec(box, cmd, [cmd === "openssl" ? "version" : "--version"]);
        present[cmd] = r !== null;
        if (r === null) ng(`${cmd} が見つかりません`, HINTS[cmd] ?? "");
        else if (r.code !== 0 && cmd === "sf")
            ng("sf の終了コードが 0 ではありません（インストーラー版の可能性）", HINTS.sf ?? "");
        else if (r.code !== 0) ng(`${cmd} を動かせません（終了コード ${r.code}）`, HINTS[cmd] ?? "");
        else ok(cmd === "sf" ? `sf: 終了コードが正しく返る（npm 版）。${firstLine(r)}` : `${cmd}: ${firstLine(r)}`);
    }

    // 3. gh / git
    ctx.log("INFO", "3. gh（GitHub CLI）");
    let ghLogin = "";
    if (present.gh === true) {
        const u = await exec(box, "gh", ["api", "user", "--jq", ".login"]);
        ghLogin = u !== null && u.code === 0 ? u.stdout.trim() : "";
        if (ghLogin === "")
            ng(
                "gh: ログインしていない、または GitHub に接続できません",
                "gh auth login（テスト用の組織の管理者のアカウントで）",
            );
        else {
            ok(`gh: ログイン済み（${ghLogin}）`);
            const st = await exec(box, "gh", ["auth", "status"]);
            if (st !== null && `${st.stdout}${st.stderr}`.includes("delete_repo"))
                ok("gh: delete_repo の権限がある（テスト用リポジトリの削除に必要）");
            else
                warn(
                    "gh: delete_repo の権限を確認できません（テスト用リポジトリを削除できない可能性）",
                    "gh auth refresh -h github.com -s delete_repo",
                );
        }
    }
    // git が GitHub の認証に使う仕組み（credential helper）。無いと、https で private のリポジトリをクローンするとき、パスワードの入力を待って止まる
    if (present.git === true) {
        const cred = await exec(box, "git", ["config", "--get-regexp", "^credential\\..*helper$"]);
        if (cred !== null && cred.code === 0 && cred.stdout.trim() !== "")
            ok("git: GitHub への認証の仕組み（credential helper）が設定されている");
        else
            ng(
                "git に、GitHub の認証の仕組み（credential helper）がありません。https のクローンが、パスワードを待って止まります",
                "gh auth setup-git（gh のログインを、git にも使う）。e2e だけなら、環境変数 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.https://github.com.helper GIT_CONFIG_VALUE_0='!gh auth git-credential' でも渡せる",
            );
        // 作者（ユーザー名・メールアドレス）。決まらないと、初回のコミットで「Author identity unknown」になる
        const a = await exec(box, "git", ["var", "GIT_AUTHOR_IDENT"]);
        const c = await exec(box, "git", ["var", "GIT_COMMITTER_IDENT"]);
        if (a !== null && a.code === 0 && c !== null && c.code === 0)
            ok("git: コミットの作者（ユーザー名・メールアドレス）が決まる");
        else
            ng(
                "git のユーザー名・メールアドレスが決まりません。コミットで「Author identity unknown」になります",
                'git config --global user.name "（名前）" と git config --global user.email "（メールアドレス）"',
            );
    }

    // 4. 鍵一式（値は表示しない。有無と形式だけ）
    ctx.log("INFO", "4. 鍵一式（e2e 用の認証情報）");
    const fixture = ctx.fixturePath;
    if (!box.files.exists(fixture)) {
        ng(
            `鍵一式のファイルがありません: ${fixture}`,
            "別のマシンで作ったものを、安全な方法（AirDrop・USB など。チャットや Git は不可）でコピーして chmod 600 にするか、node tests/e2e/bootstrap.ts で作る",
        );
    } else {
        ok(`鍵一式のファイルがある: ${fixture}`);
        const mode = ctx.fileMode(fixture);
        if (mode === null) ok("権限の確認は、この OS では行わない");
        else if (mode === "600") ok("権限が 600（本人のみ）");
        else ng(`鍵一式のファイルの権限が 600 ではありません（${mode}）`, `chmod 600 "${fixture}"`);
        let fx: Env = {};
        try {
            fx = parseFixture(box.files.readText(fixture));
        } catch {
            ng(`鍵一式のファイルを読めません: ${fixture}`);
        }
        const missing = FIXTURE_REQUIRED.filter((v) => (fx[v] ?? "") === "");
        if (missing.length === 0) ok("必須の項目が、すべて設定されている");
        else
            ng(
                `未設定の項目があります: ${missing.join(" ")}`,
                "node tests/e2e/bootstrap.ts で作り直すか、元のマシンの鍵一式をコピーする",
            );
        for (const v of ["E2E_SFDX_AUTH_URL", "E2E_SFDX_AUTH_URL_STG", "E2E_SFDX_AUTH_URL_DEV"] as const) {
            const value = fx[v] ?? "";
            if (value === "") {
                if (v !== "E2E_SFDX_AUTH_URL")
                    warn(
                        `${v}: 設定なし（${v.endsWith("STG") ? "STG" : "DEV"} の層を含む検証・--add-tier の確認が、できません）`,
                        "node tests/e2e/bootstrap.ts --add-orgs",
                    );
            } else if (isValidSfdxUrl(value)) ok(`${v}: 認証 URL の形式が正しい`);
            else ng(`${v} が認証 URL の形式ではありません`, "node tests/e2e/bootstrap.ts --refresh-orgs で取り直す");
        }
        const fxUser = fx.E2E_GH_USER ?? "";
        if (ghLogin !== "" && fxUser !== "") {
            if (ghLogin === fxUser) ok(`gh のログインユーザーが、E2E_GH_USER（${fxUser}）と一致している`);
            else
                ng(
                    `gh のログインユーザー（${ghLogin}）が、E2E_GH_USER（${fxUser}）と一致しません`,
                    `gh auth switch、または GH_TOKEN に ${fxUser} のトークンを設定して実行する`,
                );
        }
        const root = fx.E2E_HOME_ROOT ?? "";
        if (root !== "") {
            if (ctx.isWritableDir(root)) ok(`作業フォルダ（E2E_HOME_ROOT）がある: ${root}`);
            else
                ng(
                    `作業フォルダ（E2E_HOME_ROOT）がない、または書き込めません: ${root}`,
                    "このマシンの場所に直す（fixture.env の E2E_HOME_ROOT を書き換えて、フォルダを作る）",
                );
        }
    }

    // 5. openssl: sft project create と同じ関数で、JWT 用の鍵と証明書を作る（macOS の LibreSSL・Windows の Git Bash の差が出る所）
    ctx.log("INFO", "5. openssl（JWT 用の鍵と証明書）");
    if (present.openssl === true) {
        let tmp = "";
        try {
            tmp = ctx.makeTempDir();
        } catch {
            ng(`一時フォルダを作れません（${tmpdir()}）`);
        }
        if (tmp !== "") {
            try {
                const quiet: Toolbox = { ...box, output: { out: () => {}, err: () => {} } };
                const dir = `${tmp}/jwt`;
                await generateJwtCert(quiet, ctx.restrict, dir, "force-doctor");
                let key = "";
                try {
                    key = box.files.readText(`${dir}/server.key`);
                } catch {
                    key = "";
                }
                if (key.includes("BEGIN RSA PRIVATE KEY"))
                    ok("秘密鍵を作れた（PKCS#1 形式。Salesforce の JWT に必要）");
                else
                    ng(
                        "秘密鍵が PKCS#1 形式（BEGIN RSA PRIVATE KEY）ではありません",
                        "openssl のバージョンを確認する（sft project create の JWT の設定で失敗します）",
                    );
                ok("証明書を作れた（発行先が入っている）");
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                if (msg.includes("発行先"))
                    ng(
                        "証明書の発行先（subject）が空です",
                        "Salesforce が「証明書ではありません」と拒否します。openssl の -subj の扱いを確認する",
                    );
                else ng("JWT 用の鍵と証明書を作れませんでした", "openssl の動作を確認する");
            } finally {
                ctx.removeDir(tmp);
            }
        }
    }

    // 6. sf-tools
    ctx.log("INFO", `6. sf-tools（${ctx.sfToolsRoot}）`);
    const git = (args: string[]) => exec(box, "git", ["-C", ctx.sfToolsRoot, ...args]);
    const br = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
    const head = await git(["rev-parse", "HEAD"]);
    const origin = await git(["rev-parse", "origin/development"]);
    const branch = br !== null && br.code === 0 ? br.stdout.trim() : "";
    const h = head !== null && head.code === 0 ? head.stdout.trim() : "";
    const o = origin !== null && origin.code === 0 ? origin.stdout.trim() : "";
    if (branch === "development" && h !== "" && h === o)
        ok("development ブランチで、origin/development と一致している");
    else
        warn(
            `手元の sf-tools が、development / origin/development と一致していません（ブランチ: ${branch === "" ? "不明" : branch}）`,
            "GitHub Actions は origin/development を使うため、Actions の確認が、手元の変更を反映しません。git checkout development && git pull",
        );

    // 結果
    ctx.log("HEADER", "結果");
    ctx.log("INFO", `  OK ${res.ok} 件 / 要対応 ${res.ng} 件 / 注意 ${res.warn} 件`);
    if (res.ng === 0)
        ctx.log(
            "SUCCESS",
            "e2e を動かせる環境です。次: node tests/e2e/run.ts（約 30 分。終わりに、検証の記録の 1 行が表示されます）",
        );
    else ctx.log("ERROR", "要対応の項目があります。上の「→」の対処をしてから、もう一度実行してください。");
    return res;
}

/** 本物の部品をつなぐ */
export function realDoctorCtx(): DoctorCtx {
    const box = realToolbox();
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
    return {
        box,
        fixturePath: process.env.E2E_FIXTURE ?? join(homedir(), ".sf-tools-e2e", "fixture.env"),
        os: {
            platform: process.platform,
            arch: process.arch,
            isWsl: process.platform === "linux" && (process.env.WSL_DISTRO_NAME ?? "") !== "",
        },
        nodeVersion: process.versions.node,
        sfToolsRoot: root,
        fileMode: (p) => {
            if (process.platform === "win32") return null;
            try {
                return (statSync(p).mode & 0o777).toString(8);
            } catch {
                return null;
            }
        },
        isWritableDir: (p) => {
            try {
                const native = nativePath(p);
                accessSync(native, constants.W_OK);
                return statSync(native).isDirectory();
            } catch {
                return false;
            }
        },
        makeTempDir: () => mkdtempSync(join(tmpdir(), "e2e-doctor.")),
        removeDir: (p) => rmSync(p, { recursive: true, force: true }),
        restrict: () => {},
        log: (level, text) => console.error(`[${level}] ${text}`),
    };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const a = process.argv[2];
    if (a === "-h" || a === "--help") {
        console.log(
            "使い方: node tests/e2e/doctor.ts   （e2e を動かせる環境かを調べる。読み取りのみ。0 = 要対応なし / 1 = 要対応あり）",
        );
        process.exit(0);
    }
    runDoctor(realDoctorCtx()).then(
        (r) => process.exit(r.ng === 0 ? 0 : 1),
        (e) => {
            console.error(e instanceof Error ? e.message : String(e));
            process.exit(2);
        },
    );
}
