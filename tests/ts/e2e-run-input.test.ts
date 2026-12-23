// tests/e2e/run-input.ts のテスト（質問への入力の組み立て）
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeIdentityInput, makeInput, makeResumeInput, toStdin } from "../e2e/run-input.ts";

const S = { pat: "PAT", slack: "SLACK", channel: "C123" };

test("入力: Y Y（SF-TOOLS の版は聞かない）、層数の番号、PAT・空行・Slack・チャンネル・空行、ログイン先を層数だけ", () => {
    assert.deepEqual(makeInput(1, S), ["Y", "Y", "3", "PAT", "", "SLACK", "C123", "", "1", "Y"]);
    assert.deepEqual(makeInput(2, S), ["Y", "Y", "2", "PAT", "", "SLACK", "C123", "", "1", "Y", "1", "Y"]);
    assert.deepEqual(makeInput(3, S), ["Y", "Y", "1", "PAT", "", "SLACK", "C123", "", "1", "Y", "1", "Y", "1", "Y"]);
});

test("入力: 層数が 1・2・3 以外なら null", () => {
    assert.equal(makeInput(0, S), null);
    assert.equal(makeInput(4, S), null);
});

test("オーナーの選択: 候補が複数なら番号、1 つなら入力なし、なしなら名前を入力。候補にオーナーがなければ null", () => {
    assert.deepEqual(makeIdentityInput("org-b", "e2e-1", ["org-a", "org-b"]), ["2", "e2e-1", "Y"]);
    assert.deepEqual(makeIdentityInput("org-a", "e2e-1", ["org-a"]), ["e2e-1", "Y"]);
    assert.deepEqual(makeIdentityInput("org-a", "e2e-1", []), ["org-a", "e2e-1", "Y"]);
    assert.deepEqual(makeIdentityInput("org-a", "e2e-1", ["", "org-a", ""]), ["e2e-1", "Y"], "空の候補は数えない");
    assert.equal(makeIdentityInput("org-x", "e2e-1", ["org-a", "org-b"]), null);
    assert.equal(makeIdentityInput("org-x", "e2e-1", ["org-a"]), null);
});

test("標準入力の文字列と、再開の入力", () => {
    assert.equal(toStdin(["a", "", "b"]), "a\n\nb\n");
    assert.deepEqual(makeResumeInput(["1", "e2e-1", "Y"], 2), ["1", "e2e-1", "Y", "Y", "1", "1", "Y", "1", "Y"]);
    assert.deepEqual(makeResumeInput([], 1), ["Y", "1", "1", "Y"]);
});
