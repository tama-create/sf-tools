// 文書サイト（site/）の検査:
//   1. 目次（assets/site.js の NAV）と、HTML のページが一致する（登録漏れ・消し忘れがない）
//   2. ページの間のリンクと #（見出しの ID）が、実在する
//   3. 古い呼び方（sf-xxx.sh・~/sf-tools）が残っていない（README.md も同じ）
//   4. 「sft <名前>」と書いたサブコマンドが、実在する
//   5. 外の記事からリンクされているページ・見出しが、消えたり、名前が変わったりしていない（linked-headings.txt）
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
        pages.map((p) => [p, new Set([...read(`site/${p}`).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]),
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

test("外の記事からリンクされているページ・見出しが、そのまま残っている", () => {
    const wrong: string[] = [];
    for (const line of read("tests/ts/linked-headings.txt").split("\n")) {
        if (line === "" || line.startsWith("#")) continue;
        const [target = "", expected = ""] = line.split(" | ");
        const [page = "", id] = target.split("#");
        if (!existsSync(`${root}site/${page}`)) {
            wrong.push(`${target}: ページがない`);
            continue;
        }
        if (!page.endsWith(".html")) continue;
        const html = read(`site/${page}`);
        const tag = id
            ? new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\sid="${id}"[^>]*>`).exec(html)
            : /<(h1)\b[^>]*>/.exec(html);
        if (tag === null) {
            wrong.push(`${target}: 見出しがない（一覧では「${expected}」）`);
            continue;
        }
        if (expected === "-") continue;
        const start = tag.index + tag[0].length;
        const now = html
            .slice(start, html.indexOf(`</${tag[1]}>`, start))
            .replace(/<[^>]+>/g, "")
            .replace(/\s+/g, " ")
            .trim();
        if (now !== expected) wrong.push(`${target}: 見出しが変わった（「${expected}」→「${now}」）`);
    }
    assert.deepEqual(wrong, [], "外の記事からリンクされている。記事のリンクと文章も直してから、一覧を作り直す");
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
