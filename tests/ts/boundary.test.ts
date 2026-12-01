// フォルダの境界の決まり（doc/rebuild-design.md 3.3・3.4・8 章の静的な検査）
//   - src/core/ は、Node 専用の機能や外のパッケージを読み込まない（Cloudflare でも動かせるようにする）
//   - 外のコマンドの起動（node:child_process）は、src/io/ の中だけ
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../../src", import.meta.url));
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".ts"))
  .map((f) => ({ path: f.replaceAll("\\", "/"), text: readFileSync(join(src, f), "utf8") }));

/** 読み込み（import・export from・import()・require()）の指定を集める */
const specifiers = (text: string) =>
  [...text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1] ?? "");

test("検査の対象のファイルがある", () => {
  assert.ok(files.some((f) => f.path.startsWith("core/")));
  assert.ok(files.some((f) => specifiers(f.text).length > 0));
});

test("src/core/ は、src/core/ の中だけを読み込む", () => {
  for (const f of files.filter((f) => f.path.startsWith("core/"))) {
    const bad = specifiers(f.text).filter((s) => !s.startsWith("./"));
    assert.deepEqual(bad, [], f.path);
  }
});

test("child_process を読み込むのは、src/io/ だけ", () => {
  for (const f of files.filter((f) => !f.path.startsWith("io/"))) {
    const bad = specifiers(f.text).filter((s) => s.replace(/^node:/, "") === "child_process");
    assert.deepEqual(bad, [], f.path);
  }
});
