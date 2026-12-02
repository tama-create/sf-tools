// 公開物の検査（doc/rebuild-design.md 4.1・8 章）: npm pack に入るファイルが、決めた一覧（pack-files.txt）と完全に一致する。
// 許したフォルダの中に紛れ込んだファイルも見つける。公開するファイルを足す・消すときは、pack-files.txt も直す。
// 先に npm run build が要る。npm の起動は、npm_execpath（npm run・npm test の中で入る）を Node で直接動かす（Windows の .cmd を避ける）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));

test("npm pack の中身が、決めた一覧と完全に一致する", async () => {
  const npm = process.env.npm_execpath;
  assert.ok(npm, "npm test か npm run check から動かす");
  const { stdout } = await exec(process.execPath, [npm, "pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root });
  const [pack] = JSON.parse(stdout) as [{ files: { path: string }[] }];
  const actual = pack.files.map((f) => f.path).sort();
  const expected = readFileSync(new URL("./pack-files.txt", import.meta.url), "utf8")
    .split("\n")
    .filter(Boolean)
    .sort();
  assert.deepEqual(actual, expected);
});
