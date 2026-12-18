// 文書サイト（site/）の検査:
//   1. 目次（assets/site.js の NAV）と、HTML のページが一致する（登録漏れ・消し忘れがない）
//   2. ページの間のリンクと #（見出しの ID）が、実在する
//   3. 古い呼び方（sf-xxx.sh・~/sf-tools）が残っていない（README.md も同じ）
//   4. 「sft <名前>」と書いたサブコマンドが、実在する
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commands } from "../../src/commands/index.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(`${root}${path}`, "utf8");

const pages = (readdirSync(`${root}site`, { recursive: true }) as string[])
    .map((p) => p.replaceAll("\\", "/"))
    .filter((p) => p.endsWith(".html"))
    .sort();

test("目次（NAV）と、ページが一致する", () => {
    const listed = [...read("site/assets/site.js").matchAll(/\bh:\s*"([^"]+\.html)"/g)]
        .map((m) => m[1] as string)
        .sort();
    assert.deepEqual(listed, pages);
});

test("ページの間のリンクと # が、実在する", () => {
    const ids = new Map(
        pages.map((p) => [p, new Set([...read(`site/${p}`).matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]))]),
    );
    const broken: string[] = [];
    for (const page of pages) {
        for (const m of read(`site/${page}`).matchAll(/\bhref="([^"]*)"/g)) {
            const href = m[1] as string;
            if (/^(?:https?:|mailto:)/.test(href)) continue;
            const [path = "", hash] = href.split("#");
            const target = path === "" ? page : new URL(path, `file:///${page}`).pathname.slice(1);
            if (!target.endsWith(".html")) continue;
            const found = ids.get(target);
            if (!found || (hash !== undefined && !found.has(hash))) broken.push(`${page}: ${href}`);
        }
    }
    assert.deepEqual(broken, []);
});

test("古い呼び方が、残っていない", () => {
    const found: string[] = [];
    for (const file of [...pages.map((p) => `site/${p}`), "site/assets/site.js", "README.md"]) {
        for (const m of read(file).matchAll(/sf-[a-z-]+\.sh|~\/sf-tools/g)) found.push(`${file}: ${m[0]}`);
    }
    assert.deepEqual(found, []);
});

test("「sft <名前>」のサブコマンドが、実在する", () => {
    const names = new Set(commands.map((c) => c.name));
    const unknown: string[] = [];
    for (const file of [...pages.map((p) => `site/${p}`), "README.md"]) {
        // コードの中の書き方だけを拾う（<code>sft x</code>・`sft x`・行頭の sft x）
        for (const m of read(file).matchAll(/(?:<code>|`|^)sft ([a-z][a-z-]*)/gm)) {
            if (!names.has(m[1] as string)) unknown.push(`${file}: sft ${m[1]}`);
        }
    }
    assert.deepEqual(unknown, []);
});

test("見出しの階層を飛ばさない（h2 の次は h3、h3 の次は h4。番号は site.js が付ける）", () => {
    const skipped: string[] = [];
    for (const page of pages) {
        let level = 2;
        const html = read(`site/${page}`).replace(/<pre[\s\S]*?<\/pre>/g, "");
        for (const m of html.matchAll(/<h([234])\b/g)) {
            const next = Number(m[1]);
            if (next > level + 1) skipped.push(`${page}: h${level} の次に h${next}`);
            level = next;
        }
    }
    assert.deepEqual(skipped, []);
});
