/**
 * 本物の道具の箱（doc/design/architecture.md 7.2）
 *
 * @packageDocumentation
 */
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { maskSecrets } from "../core/shared/mask.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { terminalInput } from "./keys.ts";
import { assertNoLink, isLink } from "./no-link.ts";
import { run } from "./run.ts";

/**
 * リンクをたどった書き込み・削除をしない（リポジトリに入ったリンクで、ほかの場所のファイルを書き換えないため）。
 * 今のフォルダの中と、sft が秘密・部品を置くホームのフォルダ（.sf-jwt・.sft）の中は、途中のフォルダも調べる。
 * ほかの場所（一時フォルダなど）は、そのファイルそのものだけ
 */
function refuseLink(path: string): void {
    const inside = (base: string) => {
        const rel = relative(base, resolve(path));
        return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    };
    const home = homedir();
    if (inside(process.cwd()) && resolve(path) !== process.cwd()) assertNoLink(path);
    else if (inside(join(home, ".sf-jwt")) || inside(join(home, ".sft"))) assertNoLink(path, home);
    else if (isLink(path)) throw new Error(`リンクの先には書き込めません: ${path}`);
}

/** 本物の道具の箱を作る */
export function realToolbox(): Toolbox {
    return {
        run,
        env: (name) => process.env[name],
        // ログは書いた順を保つため、同期で書く（同期にしてはいけないのは、コマンドの起動: 6.3）
        files: {
            readText: (path) => readFileSync(path, "utf8"),
            writeText: (path, text) => {
                refuseLink(path);
                writeFileSync(path, text, "utf8");
            },
            appendText: (path, text) => {
                refuseLink(path);
                appendFileSync(path, text, "utf8");
            },
            exists: (path) => existsSync(path),
            makeDir: (path) => {
                refuseLink(path);
                mkdirSync(path, { recursive: true });
            },
            isDir: (path) => {
                try {
                    return statSync(path).isDirectory();
                } catch {
                    return false;
                }
            },
            isLink,
            walkFiles: (root) => {
                const found: string[] = [];
                const walk = (rel: string): void => {
                    let entries: import("node:fs").Dirent[];
                    try {
                        entries = readdirSync(rel === "" ? root : `${root}/${rel}`, { withFileTypes: true });
                    } catch {
                        return;
                    }
                    for (const e of entries) {
                        if (e.name === ".git" || e.name === "node_modules") continue;
                        const child = rel === "" ? e.name : `${rel}/${e.name}`;
                        if (e.isDirectory()) walk(child);
                        else found.push(child);
                    }
                };
                walk("");
                return found.sort();
            },
            removeFile: (path) => {
                refuseLink(dirname(path)); // リンクそのものは消せる（先のファイルは残る）
                rmSync(path, { force: true });
            },
            listDir: (path) => {
                try {
                    return readdirSync(path);
                } catch {
                    return [];
                }
            },
        },
        clock: { now: () => new Date(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
        output: {
            // 知っている形の秘密は、どのコマンドの出力でも伏せる（外のコマンドの応答を、そのまま出す所があるため）
            out: (line) => console.log(maskSecrets(line)),
            err: (line) => console.error(maskSecrets(line)),
        },
        input: terminalInput(process.stdin, process.stderr, { stdinSecret: process.env.SFT_SECRET_STDIN === "1" }),
    };
}
