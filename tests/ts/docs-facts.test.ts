// 文書（site/ と README.md）に書いた事実が、コードの表（Command）と合っているかの検査（設計: doc/design/docs-generation-design.md 7 章）
//   1. すべてのコマンド（sft <名前>）が、文書のどこかに載っている（載せ忘れ）
//   2. コマンドのオプション（--xxx）が、文書のどこかに載っている（載せ忘れ）
//   3. 文書の「sft <コマンド> ... --xxx」の形が、そのコマンドの持つオプションである（取り違え・古い記述）。外のコマンドのオプションは ALLOW に書く
//   4. コマンドの分類（開発者・管理者・自動: Command の audience）が、README の早見表とコマンド一覧で、コードと同じである
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commands } from "../../src/commands/index.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string) => readFileSync(`${root}${p}`, "utf8");
const pages = (readdirSync(`${root}site`, { recursive: true }) as string[])
    .map((p) => `site/${p.replaceAll("\\", "/")}`)
    .filter((p) => p.endsWith(".html"));
const docs = [...pages, "README.md"].map((p) => ({ path: p, text: read(p) }));
const all = docs.map((d) => d.text).join("\n");

/** コードの表に載らない（サブコマンドの内側の）オプションや、外のコマンドのオプションで、文書に書いてよいもの */
const ALLOW = new Set<string>([]);

/** 「sft <名前>」（名前の直後が、英数字・- でないもの。pr と project を取り違えない） */
const mentions = (name: string): RegExp => new RegExp(`\\bsft ${name}(?![\\w-])`);

const longFlags = (flag: string): string[] => [...flag.matchAll(/--[a-z][a-z0-9-]*/g)].map((m) => m[0]);

test("すべてのコマンドが、文書に載っている", () => {
    const missing = commands.filter((c) => !mentions(c.name).test(all)).map((c) => c.name);
    assert.deepEqual(missing, []);
});

test("コマンドの分類（開発者・管理者・自動）が、README の早見表と、コードで同じ", () => {
    const label = { 開発者: "developer", 管理者: "admin", 自動: "auto" } as const;
    const seen = new Map<string, string>();
    for (const m of read("README.md").matchAll(/^\| (開発者|管理者|自動) \| ([^|]*) \|/gm)) {
        const [, kind = "", cell = ""] = m;
        // 「`sft 名前`」と、続けて並べた「`名前`」。管理者の行の続きは、sft project のサブコマンドなので、数えない
        const re = kind === "管理者" ? /`sft ([a-z][a-z-]*)/g : /`(?:sft )?([a-z][a-z-]*)/g;
        for (const [, name = ""] of cell.matchAll(re))
            if (commands.some((c) => c.name === name)) seen.set(name, label[kind as keyof typeof label]);
    }
    const expected = commands.map((c) => [c.name, c.audience]).sort();
    assert.deepEqual([...seen].sort(), expected);
});

test("コマンドの分類が、コマンド一覧のページの 3 つの表と、コードで同じ", () => {
    const page = read("site/reference/commands.html");
    const heads = ["開発者が使うコマンド", "管理者専用のコマンド", "自動で動くコマンド"];
    const at = heads.map((h) => page.indexOf(`<h3>${h}</h3>`));
    assert.ok(
        at.every((i) => i > 0),
        "見出しがない",
    );
    for (const [i, audience] of (["developer", "admin", "auto"] as const).entries()) {
        const table = page.slice(at[i], page.indexOf("</table>", at[i]));
        // 各行の 1 列目の「sft <名前>」
        const first = [...table.matchAll(/<tr><td>(.*?)<\/td>/g)].map((m) => m[1] ?? "").join("\n");
        const names = commands.filter((c) => mentions(c.name).test(first)).map((c) => c.name);
        assert.deepEqual(
            names,
            commands.filter((c) => c.audience === audience).map((c) => c.name),
            heads[i],
        );
    }
});

test("コマンドのオプションが、文書に載っている（短い形 -v・-m だけで書いてあってもよい）", () => {
    const missing: string[] = [];
    for (const c of commands) {
        // そのコマンドを書いたページの中だけを見る（別のコマンドの同じ名前のオプションで、通さない）
        const own = docs
            .filter((d) => mentions(c.name).test(d.text))
            .map((d) => d.text)
            .join("\n");
        for (const o of c.options) {
            const longs = longFlags(o.flag);
            const shorts = [...o.flag.matchAll(/(?<![\w-])-[a-z](?![\w-])/g)].map((m) => m[0]);
            // 1 つの定義に、長い形が複数ある（サブコマンドの書式）ときは、すべて載っていること。1 つのオプションの別名なら、どれか 1 つでよい
            const needs = longs.length > 1 ? longs : [...longs, ...shorts];
            const found = longs.length > 1 ? needs.every((f) => own.includes(f)) : needs.some((f) => own.includes(f));
            if (!found && needs.length > 0) missing.push(`sft ${c.name} ${needs.join(" / ")}`);
        }
    }
    assert.deepEqual(missing, []);
});

test("文書の「sft <コマンド> ... --xxx」の --xxx が、そのコマンドのオプションである", () => {
    const bad: string[] = [];
    for (const d of docs) {
        // コード片（<code>・<pre>）や行の中の、コマンドの並びを取る。次の sft・改行・タグまでを 1 つの並びとする
        for (const m of d.text.matchAll(/\bsft ([a-z][a-z-]*)((?: [^<\n]*?)?)(?=\bsft |<|\n|$)/g)) {
            const c = commands.find((x) => x.name === m[1]);
            if (!c) continue;
            const own = new Set(c.options.flatMap((o) => longFlags(o.flag)));
            for (const f of longFlags(m[2] ?? "")) {
                if (!own.has(f) && !ALLOW.has(f) && f !== "--help" && f !== "--version")
                    bad.push(`${d.path}: sft ${c.name} ${f}`);
            }
        }
    }
    assert.deepEqual([...new Set(bad)].sort(), []);
});
