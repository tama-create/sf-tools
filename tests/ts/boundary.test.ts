// 静的な検査（doc/rebuild-design.md 3.3・3.4・8 章）
//   - src/core/ は、Node 専用の機能や外のパッケージを読み込まない（Cloudflare でも動かせるようにする）
//   - 外のコマンドの起動（node:child_process）は、src/io/ の中だけ
//   - 同期の起動を使わない
//   - 雛形・フック・本体に、npx sft を書かない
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

test("同期の起動は使わない（Ctrl+C やキーの読み取りを止めないため: 6.3）", () => {
  for (const f of files) assert.doesNotMatch(f.text, /\b(execSync|execFileSync|spawnSync)\b/, f.path);
});

test("雛形・フック・本体に、npx sft を書かない（npm の sft は別人のパッケージ: 3.1）", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const targets = ["templates", "hooks", "src"].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name)),
  );
  targets.push(join(root, "bin", "sft.js"));
  assert.ok(targets.length > 10);
  for (const file of targets) assert.doesNotMatch(readFileSync(file, "utf8"), /\bnpx\s+(--?\S+\s+)*sft\b/, file);
});

test("child_process を読み込むのは、src/io/ だけ", () => {
  for (const f of files.filter((f) => !f.path.startsWith("io/"))) {
    const bad = specifiers(f.text).filter((s) => s.replace(/^node:/, "") === "child_process");
    assert.deepEqual(bad, [], f.path);
  }
});
