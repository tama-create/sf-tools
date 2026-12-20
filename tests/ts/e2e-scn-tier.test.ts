// e2e の検査（scn-tier）の判定を、実物の雛形で確かめる。実機の e2e（長く・無料枠を使う）で初めて分かる誤りを、手元で先に捕まえるため
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { hasDispatchTrigger, RELEASE_STEP, VALIDATE_STEP } from "../e2e/scn-tier.ts";

test("hasDispatchTrigger: 実物の雛形 wf-release は、手動の起動の条件がない（コメントの説明に反応しない）", () => {
    const def = readFileSync("templates/.github/workflows/wf-release.yml", "utf8");
    assert.ok(def.includes("workflow_dispatch"), "雛形のコメントに、説明として書いてあること（この検査の前提）");
    assert.equal(hasDispatchTrigger(def), false);
});

test("hasDispatchTrigger: 条件としての workflow_dispatch は、どの書き方でも拾う", () => {
    assert.equal(hasDispatchTrigger("on:\n  workflow_dispatch:\n"), true);
    assert.equal(hasDispatchTrigger("on: [push, workflow_dispatch]\n"), true);
    assert.equal(hasDispatchTrigger("on: workflow_dispatch\n"), true);
    assert.equal(hasDispatchTrigger("on:\n  push:\n# workflow_dispatch は、ない\n"), false);
});

test("段階が無効のときに skipped を確かめる手順の名前は、ワークフローの雛形にある", () => {
    for (const [file, step] of [
        ["wf-validate.yml", VALIDATE_STEP],
        ["wf-release.yml", RELEASE_STEP],
    ])
        assert.ok(readFileSync(`templates/.github/workflows/${file}`, "utf8").includes(`- name: ${step}\n`), step);
});
