// tools/docs-stamp.ts のテスト（冒頭コメントの取り出し・印の読み書き・確認。最後の 1 件は、実際の文書の印が合っていることを確かめる）
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { check, type Fs, headerOf, main, parseStamps, stampOf, update } from "../../tools/docs-stamp.ts";

const CODE = '// 一行目\r\n// 二行目\r\nimport x from "y";\n// 本体のコメントは含めない\n';

test("冒頭コメント: 先頭から続く // の行だけ（改行の違いは同じ）。本体の変更では印が変わらず、冒頭の変更では変わる", () => {
    assert.equal(headerOf(CODE), "一行目\n二行目");
    assert.equal(headerOf("const a = 1;\n// x\n"), "");
    // TSDoc の形（@ と */ の退避を戻す。@packageDocumentation の行と末尾の空行は本文に含めない。#! と "use strict" の行は飛ばす）
    const tsdoc = '/**\n * 一行目\n *\n * 二行目 \\@x *\\/\n *\n * @packageDocumentation\n */\nimport x from "y";\n';
    assert.equal(headerOf(tsdoc), "一行目\n\n二行目 @x */");
    assert.equal(headerOf(`#!/usr/bin/env node\n"use strict";\n${tsdoc}`), headerOf(tsdoc));
    // 同じ本文なら、古い形（//）と TSDoc で、印が同じ
    assert.equal(stampOf("// 一行目\n//\n// 二行目 @x */\n"), stampOf(tsdoc));
    assert.equal(stampOf(CODE), stampOf("// 一行目\n// 二行目\nconst other = 2;\n"));
    assert.notEqual(stampOf(CODE), stampOf("// 一行目\n// 変えた\n"));
});

test("確認: 未見直し・変わった冒頭・ない文書やコード・文書の基になっていないコマンドを、問題にする", () => {
    const files: Record<string, string> = { "d.md": "x", "src/commands/a.ts": CODE, "src/commands/b.ts": CODE };
    const fs: Fs = {
        exists: (p) => p in files,
        read: (p) => files[p] as string,
        commands: () => ["src/commands/a.ts", "src/commands/b.ts"],
    };
    const ok = stampOf(CODE);
    const rows = parseStamps(`# c\n\nd.md | src/commands/a.ts | ${ok} | abc\nd.md | src/commands/b.ts | - | -\n`);
    assert.deepEqual(rows.length, 2);
    const p = check(rows, fs);
    assert.equal(p.length, 1);
    assert.match(p[0] ?? "", /まだ見直していません/);
    assert.match(
        check([{ doc: "d.md", code: "src/commands/a.ts", stamp: "000", commit: "a" }], fs).join("\n"),
        /変わりました/,
    );
    assert.match(
        check([{ doc: "ない.md", code: "src/commands/a.ts", stamp: ok, commit: "a" }], fs).join("\n"),
        /文書がない/,
    );
    assert.match(check([], fs).join("\n"), /a\.ts: どの文書の基にもなっていません/);
});

test("印の付け直し: 対象の行だけを書き換え、コメントは残す。コードを指定すれば、その 1 行だけ。行がなければ null", () => {
    const text = "# 説明\nd.md | a.ts | - | -\nd.md | b.ts | - | -\ne.md | a.ts | - | -\n";
    const read = (): string => CODE;
    const all = update(text, "d.md", null, "h1", read) as string;
    assert.ok(all.startsWith("# 説明\n"));
    assert.ok(
        all.includes(`d.md | a.ts | ${stampOf(CODE)} | h1`) && all.includes(`d.md | b.ts | ${stampOf(CODE)} | h1`),
    );
    assert.ok(all.includes("e.md | a.ts | - | -"));
    const one = update(text, "d.md", "b.ts", "h2", read) as string;
    assert.ok(one.includes("d.md | a.ts | - | -") && one.includes("| h2"));
    assert.equal(update(text, "z.md", null, "h", read), null);
});

test("doc/doc-stamps.txt: 行の文書とコードが実在し、すべてのコマンドが、どれかの文書の基になっている", () => {
    const rows = parseStamps(readFileSync("doc/doc-stamps.txt", "utf8"));
    assert.ok(rows.length > 20);
    for (const r of rows) assert.ok(existsSync(r.doc) && existsSync(r.code), `${r.doc} | ${r.code}`);
    for (const f of readdirSync("src/commands").filter((x) => x.endsWith(".ts") && x !== "index.ts"))
        assert.ok(
            rows.some((r) => r.code === `src/commands/${f}`),
            `src/commands/${f}`,
        );
});

test("実際の文書の印が合っている（冒頭コメントを変えたら、文書を読み直して --update する）", () => {
    assert.equal(main(["--check"]), 0);
});

test("確認: 冒頭コメントのないコードは、問題にする（空の本文の印で、変更を見逃さない）", () => {
    const files: Record<string, string> = { "d.md": "x", "src/commands/a.ts": "import x from 'y';\n" };
    const fs: Fs = {
        exists: (p) => p in files,
        read: (p) => files[p] as string,
        commands: () => ["src/commands/a.ts"],
    };
    const rows = parseStamps(`d.md | src/commands/a.ts | ${stampOf(files["src/commands/a.ts"] as string)} | abc\n`);
    assert.match(check(rows, fs).join("\n"), /冒頭コメントがありません/);
});
