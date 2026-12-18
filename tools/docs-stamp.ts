/**
 * tools/docs-stamp.ts - コードの冒頭コメントと、文書の「見直しの印（スタンプ）」を管理する
 *
 * 3 階層の文書（doc/doc-style.md）で、階層 1（コードの冒頭コメント）が変わったのに、それに基づく文書（階層 2・3）が見直されないまま
 * 残ることを、検出するための道具。文書を自動で書き換えることは、しない（検出だけ）。
 *
 * 【仕組み】
 *   doc/doc-stamps.txt に、「どの文書が、どのコードの冒頭コメントに基づくか」と、見直した時点の冒頭コメントのチェックサムを、1 行ずつ書く。
 *   書式: 文書 | コード | チェックサム | 見直した時点のコミット   （チェックサムが - なら、まだ見直していない）
 *   冒頭コメントは、ファイルの先頭の TSDoc（`@packageDocumentation` の付いたブロック）。古い形（先頭から続く // の行。ワークフローの
 *   雛形などは、先頭から続く # の行）も、同じ本文として読む。
 *
 * 【使い方】
 *   node tools/docs-stamp.ts --check               # 印が合っているかを調べる（問題があれば一覧を出して終了コード 1）
 *   node tools/docs-stamp.ts --list                # 印の一覧を表示する
 *   node tools/docs-stamp.ts --diff <文書>         # その文書の基になるコードの、前回の見直しからの変更（git diff のコメントの行）
 *   node tools/docs-stamp.ts --update <文書> [<コード>]   # 文書を読み直したあとで、印を付け直す
 *
 * 【補足】
 *   ・src/commands/ の .ts（index.ts を除く）が、1 つも文書の基になっていないとき、--check は失敗する（新しいコマンドの文書を忘れないため）
 *   ・文書サイト（site/ の .html すべて）と REQUIRED_DOCS の文書に、行が 1 つもないときも、--check は失敗する。
 *     検出するのは、文書の行がすべてなくなったときだけ。一部の行を消しても通るので、行を減らすときは、理由をコミットに書く
 *   ・--update は「文書を読み直して、必要な修正をした」という意味。<コード> を付けると、その 1 本の印だけを付け直す
 *
 * @packageDocumentation
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STAMPS_FILE = "doc/doc-stamps.txt";

export type Row = { doc: string; code: string; stamp: string; commit: string };

/**
 * 冒頭コメントの本文（印のチェックサムの対象）。次の 2 つの形を、同じ本文として読む。
 *
 * - TSDoc: ファイルの先頭の `/** ... @packageDocumentation *\/`（Markdown の記号と衝突する `@`・`[`・`]` は `\@`・`\[`・`\]`、`*\/` は `*\\/` と書いてあるので、戻す）
 * - 古い形: ファイルの先頭から続く `//` の行（または `#` の行）
 *
 * 先頭の `#!` の行と `"use strict";` の行は飛ばす。本文は、行頭の飾り（`//`・` * `）を除いた行を、改行でつないだもの
 */
export function headerOf(text: string): string {
    const lines = text.replace(/\r/g, "").split("\n");
    let i = 0;
    if (lines[i]?.startsWith("#!")) i++;
    if (lines[i]?.trim() === '"use strict";') i++;
    const out: string[] = [];
    if (lines[i]?.trim() === "/**") {
        for (i++; i < lines.length; i++) {
            const line = lines[i] ?? "";
            if (line.trim() === "*/") break;
            const body = line.replace(/^\s*\*( |$)/, "");
            if (body === "@packageDocumentation") continue;
            out.push(
                body.replaceAll("\\@", "@").replaceAll("\\[", "[").replaceAll("\\]", "]").replaceAll("*\\/", "*/"),
            );
        }
    } else {
        const mark = lines[i]?.startsWith("#") ? "#" : "//";
        for (; i < lines.length; i++) {
            const line = lines[i] ?? "";
            if (!line.startsWith(mark)) break;
            out.push(line.slice(mark.length).replace(/^ /, ""));
        }
    }
    while (out.length > 0 && out[out.length - 1] === "") out.pop();
    return out.join("\n");
}

export const stampOf = (text: string): string => createHash("sha1").update(headerOf(text)).digest("hex").slice(0, 12);

/** 印の行（コメント・空行を除く） */
export function parseStamps(text: string): Row[] {
    return text
        .replace(/\r/g, "")
        .split("\n")
        .filter((l) => l.trim() !== "" && !l.trim().startsWith("#"))
        .map((l) => {
            const [doc = "", code = "", stamp = "", commit = ""] = l.split("|").map((x) => x.trim());
            return { doc, code, stamp, commit };
        });
}

/** site/ の .html のほかに、印の行が必要な文書 */
export const REQUIRED_DOCS = [
    "README.md",
    "doc/ai-dev-loop.md",
    "doc/dev-guide.md",
    "doc/dev-reference.md",
    "vscode/README.md",
];

export type Fs = {
    exists: (p: string) => boolean;
    read: (p: string) => string;
    commands: () => string[];
    /** 印の行が必要な文書（省略は、確かめない） */
    docs?: () => string[];
};

/** 問題の一覧（なければ空） */
export function check(rows: readonly Row[], fs: Fs): string[] {
    const problems: string[] = [];
    for (const r of rows) {
        if (!fs.exists(r.doc)) problems.push(`${r.doc}: 文書がない（${STAMPS_FILE} の行を直してください）`);
        else if (!fs.exists(r.code))
            problems.push(`${r.doc}: 基になるコード ${r.code} がない（${STAMPS_FILE} の行を直してください）`);
        else if (headerOf(fs.read(r.code)) === "")
            problems.push(
                `${r.doc}: 基になるコード ${r.code} に、冒頭コメントがありません（TSDoc の冒頭コメントを書いてください）`,
            );
        else if (r.stamp === "-")
            problems.push(
                `${r.doc}: ${r.code} は、まだ見直していません → 読み直して node tools/docs-stamp.ts --update ${r.doc}`,
            );
        else if (r.stamp !== stampOf(fs.read(r.code)))
            problems.push(
                `${r.doc}: ${r.code} の冒頭コメントが、見直したあとで変わりました → --diff ${r.doc} で見て、--update ${r.doc}`,
            );
    }
    for (const c of fs.commands()) {
        if (!rows.some((r) => r.code === c))
            problems.push(`${c}: どの文書の基にもなっていません → ${STAMPS_FILE} に、対応する文書を足してください`);
    }
    for (const d of fs.docs?.() ?? []) {
        if (!rows.some((r) => r.doc === d))
            problems.push(`${d}: ${STAMPS_FILE} に行がありません → 基になるコードの行を足してください`);
    }
    return problems;
}

/** 印を付け直した、ファイルの新しい中身（コメント・空行は残す）。対象の行がなければ null */
export function update(
    text: string,
    doc: string,
    code: string | null,
    head: string,
    read: (p: string) => string,
): string | null {
    let found = false;
    const lines = text.replace(/\r/g, "").split("\n");
    const out = lines.map((l) => {
        if (l.trim() === "" || l.trim().startsWith("#")) return l;
        const [d = "", c = ""] = l.split("|").map((x) => x.trim());
        if (d !== doc || (code !== null && c !== code)) return l;
        found = true;
        return `${d} | ${c} | ${stampOf(read(c))} | ${head}`;
    });
    return found ? out.join("\n") : null;
}

function realFs(root: string): Fs {
    return {
        exists: (p) => existsSync(join(root, p)),
        read: (p) => readFileSync(join(root, p), "utf8"),
        commands: () =>
            readdirSync(join(root, "src", "commands"))
                .filter((f) => f.endsWith(".ts") && f !== "index.ts")
                .map((f) => `src/commands/${f}`),
        docs: () => [
            ...readdirSync(join(root, "site"), { recursive: true, encoding: "utf8" })
                .filter((f) => f.endsWith(".html"))
                .map((f) => `site/${f.replaceAll("\\", "/")}`),
            ...REQUIRED_DOCS,
        ],
    };
}

export function main(
    argv: readonly string[],
    root: string = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
): number {
    const [cmd, doc, code] = argv;
    const fs = realFs(root);
    const file = join(root, STAMPS_FILE);
    const text = readFileSync(file, "utf8");
    const rows = parseStamps(text);
    const git = (a: string[]): string => execFileSync("git", ["-C", root, ...a], { encoding: "utf8" });
    if (cmd === "--check") {
        const problems = check(rows, fs);
        if (problems.length === 0) return 0;
        console.log(`文書の見直しが必要です:\n${problems.map((p) => `  ${p}`).join("\n")}`);
        return 1;
    }
    if (cmd === "--list") {
        for (const r of rows) console.log(`${r.doc.padEnd(42)} ${r.code.padEnd(34)} ${r.stamp} ${r.commit}`);
        return 0;
    }
    if (cmd === "--diff" && doc !== undefined) {
        const mine = rows.filter((r) => r.doc === doc);
        if (mine.length === 0) {
            console.error(`${STAMPS_FILE} に、${doc} の行がありません`);
            return 1;
        }
        for (const r of mine) {
            if (r.stamp === stampOf(fs.read(r.code))) {
                console.log(`== ${r.code}: 変更なし`);
                continue;
            }
            console.log(`== ${r.code}: 冒頭コメントの変更（前回の見直し: ${r.commit}）`);
            if (r.commit === "-" || r.commit === "")
                console.log("  （まだ見直していません。冒頭コメント全体を読んでください）");
            else
                console.log(
                    git(["diff", r.commit, "--", r.code])
                        .split("\n")
                        .filter((l) => /^[+-]\s*(\/\/|\/\*\*|\*)/.test(l))
                        .join("\n"),
                );
        }
        return 0;
    }
    if (cmd === "--update" && doc !== undefined) {
        const next = update(text, doc, code ?? null, git(["rev-parse", "--short", "HEAD"]).trim(), fs.read);
        if (next === null) {
            console.error(`${STAMPS_FILE} に、${doc}${code === undefined ? "" : ` と ${code}`} の行がありません`);
            return 1;
        }
        writeFileSync(file, next, "utf8");
        console.log(`印を付け直しました: ${doc}`);
        return 0;
    }
    console.error("使い方: node tools/docs-stamp.ts --check | --list | --diff <文書> | --update <文書> [<コード>]");
    return cmd === "-h" || cmd === "--help" ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    process.exit(main(process.argv.slice(2)));
