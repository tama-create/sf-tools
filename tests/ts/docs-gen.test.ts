// tools/docs-gen.ts のテスト（枠の置き換え・表の形・生成物が最新であること。最後の 1 件は、実際のリポジトリの生成物を確かめる）
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command } from "../../src/core/shared/command.ts";
import { applyBlocks, blocksIn, exitCodesTable, main, renderCommandsMd } from "../../tools/docs-gen.ts";

const cmd = (name: string, extra: Partial<Command> = {}): Command => ({
    name,
    summary: `${name} の説明 | 縦線あり`,
    options: [{ flag: "--x", summary: "x の説明" }],
    users: ["human", "ai"],
    exitCodes: [{ code: 3, summary: "三" }],
    questions: ["q1"],
    run: async () => 0,
    ...extra,
});

test("共通の終了コードの表: 数の小さい順。Markdown と HTML", () => {
    const md = exitCodesTable("md");
    assert.match(md, /\| `0` \| 成功 \|\n\| `1` \| 失敗 \|\n\| `20` \|/);
    assert.match(exitCodesTable("html"), /<td><code>130<\/code><\/td><td>Ctrl\+C での中断<\/td>/);
});

test("枠: 中身だけを置き換える。枠の外は同じ。もう一度かけても変わらない。コードブロックの中の例は触らない", () => {
    const text = [
        "前の文",
        "<!-- gen:command-options:a -->",
        "古い",
        "<!-- /gen:command-options:a -->",
        "後の文",
        "```",
        "<!-- gen:exit-codes -->",
        "例のまま",
        "<!-- /gen:exit-codes -->",
        "```",
    ].join("\n");
    const next = applyBlocks(text, "md", [cmd("a")]);
    assert.match(next, /^前の文\n<!-- gen:command-options:a -->\n\| オプション \| 内容 \|/);
    assert.match(next, /\n<!-- \/gen:command-options:a -->\n後の文\n```\n<!-- gen:exit-codes -->\n例のまま\n/);
    assert.equal(applyBlocks(next, "md", [cmd("a")]), next);
    assert.deepEqual(blocksIn(text), ["command-options:a"]);
});

test("枠: 知らない名前・ないコマンドは、エラー", () => {
    assert.throws(() => applyBlocks("<!-- gen:nothing -->\n<!-- /gen:nothing -->", "md", []), /知らない枠/);
    assert.throws(
        () => applyBlocks("<!-- gen:command-options:zz -->\n<!-- /gen:command-options:zz -->", "md", []),
        /そのコマンド/,
    );
});

test("コマンドのリファレンス: 見出しの番号・縦線の退避・使い手・終了コード・質問", () => {
    const md = renderCommandsMd([cmd("a"), cmd("b", { options: [], exitCodes: [], questions: [] })]);
    assert.match(md, /^# sft コマンドリファレンス（自動生成）/);
    assert.match(md, /\n### 3\.1 `sft a`\n/);
    assert.match(md, /\n### 3\.2 `sft b`\n/);
    assert.match(md, /\| `sft a` \| a の説明 \\\| 縦線あり \| 人・AI \| {2}\|/);
    assert.match(md, /\*\*AI 操作の質問\*\*: `q1`\n/);
    const b = md.slice(md.indexOf("### 3.2"));
    assert.doesNotMatch(b, /\*\*オプション\*\*|\*\*終了コード（共通のほか）\*\*|AI 操作の質問/);
});

test("実際のリポジトリの生成物が、最新である（古ければ node tools/docs-gen.ts --update）", () => {
    assert.equal(main(["--check"]), 0);
});
