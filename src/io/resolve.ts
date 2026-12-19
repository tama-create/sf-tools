/**
 * コマンド名から、実際に起動するものを決める（doc/design/architecture.md 7.1）。
 *   - Windows 以外: 名前のまま起動する（PATH は OS が探す）
 *   - Windows: PATH の絶対パスのフォルダだけを自分で探し、完全なパスで起動する
 *     （名前のまま起動すると、今いるフォルダの同じ名前の実行ファイルが先に動くおそれがある）。拡張子がなければ .exe・.com・.cmd・.bat の
 *     順に探す。フォルダ付きの指定（\ や / を含む）は、今のフォルダからの相対として解く
 *       .exe・.com      → そのまま起動する
 *       npm の起動ファイル → 中の JavaScript を、今の Node で直接起動する（cmd.exe を通さない）
 *       npm.cmd         → npm.cmd と同じ順で npm-cli.js を探す
 *       そのほかの .cmd・.bat → 許されたときだけ cmd.exe を通す
 *   - openssl が PATH になければ、PATH の git の場所から、Git for Windows に含まれる openssl を使う
 *     （Windows Terminal などの PATH には、Git の usr\bin がないため）
 *
 * @packageDocumentation
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { parseNodeShim } from "../core/shared/windows-shim.ts";

/** 起動するもの（実行するファイル・引数の前に置く引数・cmd.exe を通すか） */
export type Resolved = {
    file: string;
    /** 利用者の引数の前に置く引数 */
    prefixArgs: string[];
    /** true: cmd.exe を通して起動する */
    viaCmd: boolean;
};

/** 探すための事実（OS・環境変数など） */
export type ResolveContext = {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    cwd: string;
    allowCmdShell: boolean;
    /** 今の Node で JavaScript を動かして、標準出力を返す（npm の全体の場所を聞くため） */
    nodeOutput: (script: string) => Promise<string>;
};

/** Windows の環境変数は、名前の大文字・小文字を区別しない */
export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
    return key === undefined ? undefined : env[key];
}

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

function findOnWindows(command: string, context: ResolveContext): string | null {
    const known = [".exe", ".com", ".cmd", ".bat"];
    const extensions = known.includes(extname(command).toLowerCase()) ? [""] : known;
    const hasFolder = /[\\/]/.test(command);
    const folders = hasFolder
        ? [""]
        : (envValue(context.env, "PATH") ?? "")
              .split(delimiter)
              .map((f) => f.replace(/^"(.*)"$/, "$1"))
              .filter((f) => isAbsolute(f));
    for (const folder of folders) {
        for (const extension of extensions) {
            const base = hasFolder ? resolve(context.cwd, command) : join(folder, command);
            if (isFile(base + extension)) return base + extension;
        }
    }
    return null;
}

/** PATH の git から、Git for Windows に含まれる openssl を探す（git.exe は <Git>\cmd・bin・mingw64\bin のどれか） */
function opensslInGit(context: ResolveContext): string | null {
    const git = findOnWindows("git", context);
    if (!git) return null;
    const parent = dirname(dirname(git));
    for (const root of [parent, dirname(parent)]) {
        for (const bin of ["usr", "mingw64"]) {
            const file = join(root, bin, "bin", "openssl.exe");
            if (isFile(file)) return file;
        }
    }
    return null;
}

async function npmCli(folder: string, context: ResolveContext): Promise<string | null> {
    const own = join(folder, "node_modules", "npm", "bin");
    const prefixScript = join(own, "npm-prefix.js");
    if (isFile(prefixScript)) {
        const prefix = (await context.nodeOutput(prefixScript)).trim();
        const preferred = join(prefix, "node_modules", "npm", "bin", "npm-cli.js");
        if (prefix !== "" && isFile(preferred)) return preferred;
    }
    const fallback = join(own, "npm-cli.js");
    return isFile(fallback) ? fallback : null;
}

/** コマンド名から、実際に起動するものを決める（Windows では、PATH の絶対パスのフォルダだけを探す） */
export async function resolveCommand(command: string, context: ResolveContext): Promise<Resolved> {
    if (context.platform !== "win32") return { file: command, prefixArgs: [], viaCmd: false };

    const found = findOnWindows(command, context) ?? (command === "openssl" ? opensslInGit(context) : null);
    if (!found) throw new Error(`コマンドが見つかりません: ${command}`);
    const extension = extname(found).toLowerCase();
    if (extension === ".exe" || extension === ".com") return { file: found, prefixArgs: [], viaCmd: false };

    const folder = dirname(found);
    if (basename(found).toLowerCase() === "npm.cmd") {
        const cli = await npmCli(folder, context);
        if (cli) return { file: process.execPath, prefixArgs: [cli], viaCmd: false };
    }
    const shim = parseNodeShim(readFileSync(found, "utf8"));
    if (shim) {
        const script = join(folder, ...shim.script.split("\\"));
        if (!isFile(script)) throw new Error(`起動ファイルの中の JavaScript が見つかりません: ${script}`);
        return { file: process.execPath, prefixArgs: [...shim.nodeFlags, script], viaCmd: false };
    }
    if (!context.allowCmdShell) throw new Error(`cmd.exe を通さないと起動できないファイルです: ${found}`);
    return { file: found, prefixArgs: [], viaCmd: true };
}
