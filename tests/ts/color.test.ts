// 画面の色付け（src/core/shared/log-format.ts の colorLines）のテスト
import assert from "node:assert/strict";
import { test } from "node:test";
import { colorLines } from "../../src/core/shared/log-format.ts";

const esc = String.fromCharCode(27);

test("段階の印で始まる行と見出しに、色を付ける。色なしなら、そのまま", () => {
    assert.equal(colorLines("[SUCCESS]   [OK] x", true), `${esc}[32m[SUCCESS]   [OK] x${esc}[0m`);
    assert.equal(colorLines("[ERROR] x\n  続き", true), `${esc}[31m[ERROR] x${esc}[0m\n  続き`);
    assert.equal(colorLines("=== 結果 ===", true), `${esc}[36m=== 結果 ===${esc}[0m`);
    assert.equal(colorLines("文中の [ERROR] は対象外", true), "文中の [ERROR] は対象外");
    assert.equal(colorLines("[WARNING] x", false), "[WARNING] x");
});
