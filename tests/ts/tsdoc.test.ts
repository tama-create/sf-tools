// コメントの書式の検査（doc/doc-style.md 3 章）:
//   1. src/ と tools/ の .ts は、先頭が TSDoc の冒頭コメント（/** ... @packageDocumentation */）で始まる（TypeDoc が読める）
//   2. 冒頭コメントの中に、TSDoc の解釈と衝突する「生の」@ がない（\@ に退避する）
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const files = ["src", "tools", "vscode/src"]
    .flatMap((dir) =>
        (readdirSync(`${root}${dir}`, { recursive: true }) as string[]).map((f) => `${dir}/${f.replaceAll("\\", "/")}`),
    )
    .filter((f) => f.endsWith(".ts"));

/** 先頭のコメントブロックの行（開始の行から、終わりの行まで） */
const headerBlock = (text: string): string[] => {
    const lines = text.replace(/\r/g, "").split("\n");
    if (lines[0] !== "/**") return [];
    const end = lines.indexOf(" */");
    return end < 0 ? [] : lines.slice(0, end + 1);
};

test("検査の対象のファイルがある", () => {
    assert.ok(files.length > 100);
});

test("すべてのファイルの先頭が、@packageDocumentation を持つ TSDoc の冒頭コメント", () => {
    for (const f of files) {
        const block = headerBlock(readFileSync(`${root}${f}`, "utf8"));
        assert.ok(block.length > 3, `${f}: 先頭が /** で始まる冒頭コメントではありません`);
        assert.equal(block.at(-2), " * @packageDocumentation", `${f}: 最後に @packageDocumentation が必要です`);
    }
});

test("冒頭コメントの中の @ は退避してある（コード片の中は除く）", () => {
    for (const f of files) {
        for (const line of headerBlock(readFileSync(`${root}${f}`, "utf8")).slice(1, -2)) {
            const outside = line
                .split("`")
                .filter((_, i) => i % 2 === 0)
                .join("");
            assert.doesNotMatch(outside, /(^|[^\\])@/, `${f}: ${line}`);
        }
    }
});

/**
 * export した関数・定数・型・クラスの説明（直前の TSDoc のコメント）がないものの数の、上限。
 * 新しく足す export には、必ず説明を付ける。説明を足して数が減ったら、この数を下げる（上げてはいけない）
 */
const UNDOCUMENTED_EXPORTS_MAX = 218;

test("export したものの説明（TSDoc）が、増えない", () => {
    const undocumented: string[] = [];
    for (const f of files.filter((f) => f.startsWith("src/"))) {
        const lines = readFileSync(`${root}${f}`, "utf8").replace(/\r/g, "").split("\n");
        lines.forEach((line, i) => {
            if (!/^export (async )?(function|const|type|interface|class)\b/.test(line)) return;
            let j = i - 1;
            while (j >= 0 && (lines[j] ?? "").trim().startsWith("@")) j--;
            if (!(lines[j] ?? "").trim().endsWith("*/")) undocumented.push(`${f}:${i + 1}`);
        });
    }
    assert.ok(
        undocumented.length <= UNDOCUMENTED_EXPORTS_MAX,
        `説明のない export が増えました（${undocumented.length} 件 > ${UNDOCUMENTED_EXPORTS_MAX}）。足したものに TSDoc のコメントを付けてください:\n${undocumented.slice(-5).join("\n")}`,
    );
    assert.ok(
        undocumented.length >= UNDOCUMENTED_EXPORTS_MAX,
        `説明を足して ${undocumented.length} 件に減りました。UNDOCUMENTED_EXPORTS_MAX を ${undocumented.length} に下げてください`,
    );
});
