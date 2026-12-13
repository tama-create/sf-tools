// sft が子プロセスとして起動する lib/ の .js（CommonJS）が、直下の package.json の "type": "module" の影響を受けずに読み込めることの検査。
// require を使う .js が起動できなくなることを防ぐ（lib/ の CommonJS の検査）。
// いちばん近い package.json が "commonjs" であることと、lib/ の .js を本物の Node で起動できることを確かめる
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));

/** そのファイルの形式を決める package.json（いちばん近いもの）の type */
function moduleType(file: string): string {
    let dir = dirname(file);
    while (!existsSync(join(dir, "package.json"))) dir = dirname(dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { type?: string };
    return pkg.type ?? "commonjs";
}

const jsFiles = ["lib"].flatMap((dir) =>
    readdirSync(join(root, dir))
        .filter((f) => f.endsWith(".js"))
        .map((f) => join(root, dir, f)),
);

test("lib/ の .js は、CommonJS として読まれる", () => {
    assert.ok(jsFiles.length >= 3);
    for (const file of jsFiles) assert.equal(moduleType(file), "commonjs", file);
});

test("lib/ の .js は、読み込みの形の誤りなく起動できる", async () => {
    for (const file of jsFiles.filter((f) => dirname(f) === join(root, "lib"))) {
        // 引数なしの起動は、使い方の誤りで失敗してよい。形の違いによる失敗（require が使えない）だけを見る
        const stderr = await exec(process.execPath, [file, "--list"], { timeout: 30_000 }).then(
            (r) => r.stderr,
            (e: { stderr?: string }) => e.stderr ?? "",
        );
        assert.doesNotMatch(stderr, /ES module scope|Cannot use import statement|ERR_REQUIRE/, file);
    }
});
