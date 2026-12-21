// tests/e2e/shims.ts - e2e が PATH の先頭に置く「差し替え用のコマンド」（sf・code・git・ブラウザ）と、その置き場の用意
// シェルを使わず、Node だけで動く。
//
//   sf      : 「sf org login web」だけを、認証 URL でのログイン（sf org login sfdx-url）に置き換える（ブラウザでのログインを自動化するため。
//             ログイン後の deploy / retrieve / JWT ログインは本物の sf が動く）。それ以外は、本物の sf に、そのまま渡す。
//             どの組織にログインするかは、--alias の末尾で決める（sft が、段階ごとに sf-tools-PROD / -STG / -DEV を付ける）:
//             末尾が STG → staging / DEV → develop / それ以外 → main。一時的な失敗に備え、待って、やり直す（E2E_SHIM_LOGIN_TRIES（既定 3）・E2E_SHIM_LOGIN_WAIT 秒（既定 5））
//   code    : VS Code を開かない。--list-extensions には、Salesforce 拡張が入っている応答を返す（この PC の VS Code の状態に、結果が左右されないように）。
//             --wait とファイルが渡されたとき（sft push のコミットメッセージ入力）は、E2E_COMMIT_MSG（既定 e2e）を書き込んで終わる
//   gh      : 「gh variable list --json name,value」（sft が、共有の組織の組織 ID を読む問い合わせ）だけを、空の一覧（[]）で答える
//             （E2E_GH_NO_SHARED_IDS=1 のとき。e2e は、main の組織を「自分用の組織」として使うため、共有の組織として断られないように）。
//             それ以外は、本物の gh に、そのまま渡す（標準入力もそのまま）。sft を動かすときだけ PATH の先頭に置く（e2e 自身の gh には、効かない）
//   git     : （--interrupt のときだけ）main への git push を、1 回だけ失敗させる（E2E_GIT_FAIL_MARK の印のファイルがなければ、まだ失敗させていない）。
//             それ以外は、本物の git（E2E_REAL_GIT）に、そのまま渡す
//   browser : ブラウザを開く名前（open・xdg-open・wslview）の代わりに、何もしない
//
// 環境変数（実行する側が設定する）:
//   E2E_SHIM_DIR           この差し替えを置いたフォルダ（本物の sf を探すときに PATH から除く）
//   E2E_SFDX_URL_FILE      main の組織の認証 URL を書いたファイル（値は環境変数に載せない）。_STG・_DEV は、staging・develop の組織

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Runner } from "../../src/core/shared/toolbox.ts";
import { run } from "../../src/io/run.ts";

export type ShimEnv = Readonly<Record<string, string | undefined>>;

export type ShimDeps = {
    /** 本物のコマンドを動かす（出力は、届くたびに out・err へ流す） */
    run: Runner;
    sleep: (ms: number) => Promise<void>;
    out: (text: string) => void;
    err: (text: string) => void;
    exists: (path: string) => boolean;
    writeFile: (path: string, text: string) => void;
};

// ------------------------------------------------------------------------------
// sf
// ------------------------------------------------------------------------------

/** 「sf org login web」の --alias（-a）の値。なければ空 */
export function loginWebAlias(args: readonly string[]): string {
    let alias = "";
    for (let i = 0; i < args.length - 1; i++)
        if (args[i] === "--alias" || args[i] === "-a") alias = args[i + 1] as string;
    return alias;
}

/** どの組織の認証 URL のファイルを使うか（--alias の末尾で決める）。設定がなければ空 */
export function urlFileFor(alias: string, env: ShimEnv): string {
    if (alias.endsWith("STG")) return env.E2E_SFDX_URL_FILE_STG ?? "";
    if (alias.endsWith("DEV")) return env.E2E_SFDX_URL_FILE_DEV ?? "";
    return env.E2E_SFDX_URL_FILE ?? "";
}

/** PATH から、差し替えのフォルダを除いたもの（本物の sf を探すため。同じ場所を、別の書き方で指していても除く） */
export function pathWithout(pathVar: string, shimDir: string, same: (a: string, b: string) => boolean): string {
    return pathVar
        .split(delimiter)
        .filter((d) => d !== "" && !same(d, shimDir))
        .join(delimiter);
}

/** 2 つのフォルダが、同じ場所か（実際の場所に直して比べる。見つからなければ、文字列の比較） */
export function samePlace(a: string, b: string): boolean {
    try {
        return realpathSync(a).toLowerCase() === realpathSync(b).toLowerCase();
    } catch {
        return resolve(a) === resolve(b);
    }
}

/** 差し替えの sf。戻り値は、終了コード */
export async function sfShim(
    args: readonly string[],
    env: ShimEnv,
    deps: ShimDeps,
    same: (a: string, b: string) => boolean = samePlace,
): Promise<number> {
    const shimDir = env.E2E_SHIM_DIR ?? "";
    const cleanPath = pathWithout(env.PATH ?? env.Path ?? "", shimDir, same);
    const passthrough = (a: readonly string[]): Promise<number> =>
        deps
            .run("sf", a, {
                env: { PATH: cleanPath, Path: cleanPath },
                onChunk: (text, stream) => (stream === "stdout" ? deps.out(text) : deps.err(text)),
            })
            .then((r) => r.code);
    if (!(args[0] === "org" && args[1] === "login" && args[2] === "web")) return passthrough(args);

    const alias = loginWebAlias(args);
    const urlFile = urlFileFor(alias, env);
    if (urlFile === "" || !deps.exists(urlFile)) {
        deps.err(`sf shim: 認証 URL のファイルがありません（alias=${alias === "" ? "なし" : alias}）\n`);
        return 1;
    }
    const tries = Math.max(1, Number(env.E2E_SHIM_LOGIN_TRIES ?? "3") || 3);
    const waitSec = Number(env.E2E_SHIM_LOGIN_WAIT ?? "5");
    let code = 1;
    for (let i = 1; i <= tries; i++) {
        code = await passthrough([
            "org",
            "login",
            "sfdx-url",
            "--sfdx-url-file",
            urlFile,
            ...(alias === "" ? [] : ["--alias", alias]),
        ]);
        if (code === 0) return 0;
        if (i < tries) {
            deps.err(
                `sf shim: 認証 URL でのログインに失敗しました（${i}/${tries}）。${waitSec} 秒待って、やり直します。\n`,
            );
            await deps.sleep((Number.isFinite(waitSec) ? waitSec : 5) * 1000);
        }
    }
    return code;
}

// ------------------------------------------------------------------------------
// gh
// ------------------------------------------------------------------------------

/**
 * sft が、共有の組織の組織 ID を読む問い合わせか。形が 1 つに決まったものだけ（src/core/shared/org.ts の readSharedOrgIds）:
 * gh variable list -R <リポジトリ> --json name,value。--jq 付きなど、ほかの形は、別の用途（sft project add-tier が、残っている接続情報を調べる）なので、含めない
 */
export function isSharedIdsQuery(args: readonly string[]): boolean {
    return (
        args.length === 6 &&
        args[0] === "variable" &&
        args[1] === "list" &&
        args[2] === "-R" &&
        args[4] === "--json" &&
        args[5] === "name,value"
    );
}

/** 差し替えの gh。pass は、差し替えを除いた PATH で、本物の gh に渡す（標準入力・出力は、そのまま）。戻り値は、終了コード */
export async function ghShim(
    args: readonly string[],
    env: ShimEnv,
    deps: Pick<ShimDeps, "out"> & { pass: (args: readonly string[], cleanPath: string) => Promise<number> },
    same: (a: string, b: string) => boolean = samePlace,
): Promise<number> {
    if (env.E2E_GH_NO_SHARED_IDS === "1" && isSharedIdsQuery(args)) {
        deps.out("[]\n");
        return 0;
    }
    return deps.pass(args, pathWithout(env.PATH ?? env.Path ?? "", env.E2E_SHIM_DIR ?? "", same));
}

/** 本物の gh を、標準入力・出力をそのまま渡して動かす */
function passGh(args: readonly string[], cleanPath: string): Promise<number> {
    return new Promise((resolveCode) => {
        const child = spawn("gh", [...args], {
            stdio: "inherit",
            env: { ...process.env, PATH: cleanPath, Path: cleanPath },
        });
        child.on("error", () => resolveCode(127));
        child.on("close", (code) => resolveCode(code ?? 1));
    });
}

// ------------------------------------------------------------------------------
// code
// ------------------------------------------------------------------------------

/** 差し替えの code。戻り値は、終了コード */
export function codeShim(
    args: readonly string[],
    env: ShimEnv,
    deps: Pick<ShimDeps, "out" | "exists" | "writeFile">,
): number {
    if (args[0] === "--list-extensions") {
        deps.out("salesforce.salesforcedx-vscode\n");
        return 0;
    }
    const last = args[args.length - 1] ?? "";
    const wait = args.some((a) => a === "--wait" || a === "-w");
    if (wait && last !== "" && deps.exists(last)) deps.writeFile(last, `${env.E2E_COMMIT_MSG ?? "e2e"}\n`);
    return 0;
}

// ------------------------------------------------------------------------------
// git（--interrupt のときだけ）
// ------------------------------------------------------------------------------

/** main への git push かどうか（push と main が、引数にある） */
export const isMainPush = (args: readonly string[]): boolean =>
    args.includes("push") && args.some((a) => a === "main" || a.endsWith(":refs/heads/main"));

/** 差し替えの git。戻り値は、終了コード。本物の git は、E2E_REAL_GIT */
export async function gitShim(args: readonly string[], env: ShimEnv, deps: ShimDeps): Promise<number> {
    const real = env.E2E_REAL_GIT ?? "";
    if (real === "") {
        deps.err("E2E_REAL_GIT が設定されていません\n");
        return 1;
    }
    const mark = env.E2E_GIT_FAIL_MARK ?? "";
    if (mark !== "" && !deps.exists(mark) && isMainPush(args)) {
        deps.writeFile(mark, "");
        deps.err("fatal: [e2e] main への push を、わざと失敗させました（中断→再開の確認）\n");
        return 128;
    }
    const r = await deps.run(real, args, {
        onChunk: (text, stream) => (stream === "stdout" ? deps.out(text) : deps.err(text)),
    });
    return r.code;
}

// ------------------------------------------------------------------------------
// 置き場の用意
// ------------------------------------------------------------------------------

export type ShimName = "sf" | "code" | "git" | "gh" | "browser";
const BROWSER_NAMES = ["open", "xdg-open", "wslview"] as const;

/** 差し替えの入口（各名前の .js）。実体は、このファイル（shims.ts）の shimMain */
export function entryScript(name: ShimName, moduleUrl: string): string {
    return `import(${JSON.stringify(moduleUrl)}).then((m) => m.shimMain(${JSON.stringify(name)}, process.argv.slice(2))).then((c) => process.exit(c), (e) => { console.error(String(e)); process.exit(1); });\n`;
}

/** POSIX の起動ファイル（拡張子なし。node で入口を動かす） */
export const posixLauncher = (dir: string, name: string): string => `#!/bin/sh\nexec node "${dir}/${name}.js" "$@"\n`;

/**
 * Windows の起動ファイル（.cmd）。npm の起動ファイルと同じ形にする（sft は、その形の .cmd を、cmd.exe を通さずに動かす: src/core/shared/windows-shim.ts）
 */
export const windowsLauncher = (name: string): string =>
    `@ECHO off\r\nSET "dp0=%~dp0"\r\nSET "_prog=node"\r\n"%_prog%"  "%dp0%\\${name}.js" %*\r\n`;

/**
 * 差し替えを、フォルダ dir に置く。sf・code・gh は、どの OS にも。git は、interrupt のときだけ（実行する側が、別のフォルダに置く）。
 * ブラウザの名前（open・xdg-open・wslview）は、Windows 以外に（Windows は、sft が rundll32 を直接動かす）
 */
export function installShims(dir: string, platform: NodeJS.Platform, names: readonly ShimName[]): void {
    mkdirSync(dir, { recursive: true });
    const moduleUrl = pathToFileURL(resolve(import.meta.dirname, "shims.ts")).href;
    const put = (file: string, name: ShimName): void => {
        writeFileSync(join(dir, `${file}.js`), entryScript(name, moduleUrl), "utf8");
        if (platform === "win32") writeFileSync(join(dir, `${file}.cmd`), windowsLauncher(file), "utf8");
        else {
            const launcher = join(dir, file);
            writeFileSync(launcher, posixLauncher(dir, file), "utf8");
            chmodSync(launcher, 0o755);
        }
    };
    for (const name of names) {
        if (name === "browser") {
            if (platform === "win32") continue;
            for (const b of BROWSER_NAMES) put(b, "browser");
        } else put(name, name);
    }
}

/** 入口から呼ばれる。名前に応じて、差し替えの処理を動かし、終了コードを返す */
export async function shimMain(name: ShimName, args: readonly string[]): Promise<number> {
    const deps: ShimDeps = {
        run,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        out: (t) => void process.stdout.write(t),
        err: (t) => void process.stderr.write(t),
        exists: (p) => existsSync(p),
        writeFile: (p, t) => writeFileSync(p, t, "utf8"),
    };
    switch (name) {
        case "sf":
            return sfShim(args, process.env, deps);
        case "gh":
            return ghShim(args, process.env, { out: deps.out, pass: passGh });
        case "code":
            return codeShim(args, process.env, deps);
        case "git":
            return gitShim(args, process.env, deps);
        case "browser":
            return 0;
    }
}
