// tools/needs-e2e.ts のテスト（git は偽物。絞り込み指定・引数・戻り値）
import assert from "node:assert/strict";
import { test } from "node:test";
import { E2E_EXCLUDE_PATHS, E2E_TARGET_PATHS, needsE2e, pathspec } from "../../tools/needs-e2e.ts";

test("絞り込み指定: 対象のパスのあとに、除外（:!パス）が続く", () => {
    const spec = pathspec();
    assert.deepEqual(spec.slice(0, E2E_TARGET_PATHS.length), [...E2E_TARGET_PATHS]);
    assert.deepEqual(
        spec.slice(E2E_TARGET_PATHS.length),
        E2E_EXCLUDE_PATHS.map((p) => `:!${p}`),
    );
    assert.ok(E2E_TARGET_PATHS.includes("src") && E2E_TARGET_PATHS.includes("templates"));
    assert.ok(E2E_EXCLUDE_PATHS.includes("src/commands/metasync.ts"));
    for (const n of ["context", "detect", "plan", "retrieve", "source", "sync"])
        assert.ok(E2E_EXCLUDE_PATHS.includes(`src/core/daily/metasync-${n}.ts`), n);
});

test("差分: 変更があれば 0 と一覧・なければ 1・git の失敗は 2。既定は origin/main...origin/development", () => {
    const seen: string[][] = [];
    const found = needsE2e([], (a) => {
        seen.push(a);
        return "src/core/daily/release.ts\nsrc/core/daily/deploy.ts\n";
    });
    assert.deepEqual(found, { code: 0, out: ["src/core/daily/release.ts", "src/core/daily/deploy.ts"], err: "" });
    assert.deepEqual(seen[0]?.slice(0, 4), ["diff", "--name-only", "origin/main...origin/development", "--"]);
    assert.equal(needsE2e(["a", "b"], () => "").code, 1);
    assert.equal(
        needsE2e(["x"], () => {
            throw new Error("bad");
        }).code,
        2,
    );
});

test("--last-change: 最後のコミットの SHA を出す。なければ 1。引数の誤りは 2", () => {
    assert.deepEqual(
        needsE2e(["--last-change"], () => "abc123\n"),
        { code: 0, out: ["abc123"], err: "" },
    );
    assert.equal(needsE2e(["--last-change", "HEAD"], () => "").code, 1);
    assert.equal(needsE2e(["--last-change", "a", "b"], () => "").code, 2);
    assert.equal(needsE2e(["--zzz"], () => "").code, 2);
    assert.equal(needsE2e(["a", "b", "c"], () => "").code, 2);
});
