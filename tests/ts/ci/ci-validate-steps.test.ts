// src/core/ci/ci-validate-steps.ts のテスト（wf-validate.yml の中のシェルと同じ動き）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    runValidateComment,
    runValidateGate,
    runValidateRelease,
    runValidateStack,
    stripAnsi,
    validateCommentBody,
} from "../../../src/core/ci/ci-validate-steps.ts";
import type { PromoteDeps } from "../../../src/core/daily/promote-check.ts";
import type { ReleaseDeps } from "../../../src/core/daily/release.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

const promoteDeps: PromoteDeps = { makeTempDir: () => "T", removeDir: () => {}, buildPairs: async () => null };
const releaseDeps: ReleaseDeps = { loadCapability: () => [], confirm: async () => true } as unknown as ReleaseDeps;

test("色の指定を除く", () => {
    assert.equal(stripAnsi("\u001b[34mabc\u001b[0m"), "abc");
});

test("コメントの本文: 終了コードで見出しが変わる・長いログは後ろ 3000 文字", () => {
    const base = { head: "f", base: "main", sha: "abc", log: "L" };
    assert.match(
        validateCommentBody({ ...base, exitCode: "" }),
        /^## ⚠️ Salesforce 検証結果: 検証が実行されませんでした/,
    );
    assert.match(validateCommentBody({ ...base, exitCode: "0" }), /^## ✅ .*検証成功/);
    assert.match(validateCommentBody({ ...base, exitCode: "2" }), /^## ❌ .*終了コード 2/);
    const long = validateCommentBody({ ...base, exitCode: "0", log: `${"a".repeat(5000)}END` });
    assert.match(long, /\.\.\.\(前半省略\)\.\.\.\n/);
    assert.ok(long.includes(`${"a".repeat(2997)}END`));
    assert.match(validateCommentBody({ ...base, exitCode: "0" }), /\| ブランチ \| `f` → `main` \|/);
});

test("積み重ねの確認: 失敗しても、ステップは成功。終了コードを出力し、ログを残す", async () => {
    const t = fakeToolbox(() => result({ code: 1 }), [], { PR_NUMBER: "7", GITHUB_OUTPUT: "out", VALIDATE_LOG: "log" });
    assert.equal(await runValidateStack(t.box, promoteDeps), 0);
    assert.match(t.files.get("out") ?? "", /^stack_exit=[1-9]\d*$/m);
    assert.match(t.files.get("log") ?? "", /sft ci promote-check/);
    assert.match(t.out.join("\n"), /::error title=一方通行の決まり::積み重ねの確認（R2）/);
});

test("デプロイ検証: 積み重ねが 0 でなければ、その終了コードを使い、検証はしない", async () => {
    const t = fakeToolbox(undefined, [], { STACK_EXIT: "2", GITHUB_OUTPUT: "out" });
    assert.equal(await runValidateRelease(t.box, releaseDeps), 0);
    assert.equal(t.files.get("out"), "exit_code=2\n");
    assert.equal(t.calls.length, 0);
    const empty = fakeToolbox(undefined, [], { GITHUB_OUTPUT: "o2" });
    await runValidateRelease(empty.box, releaseDeps);
    assert.equal(empty.files.get("o2"), "exit_code=1\n");
});

test("PR に投稿: ログを読んで投稿・失敗したらステップを失敗にする", async () => {
    const env = {
        REPOSITORY: "o/r",
        PR_NUMBER: "7",
        EXIT_CODE: "0",
        HEAD_REF: "f",
        BASE_REF: "main",
        HEAD_SHA: "s",
        VALIDATE_LOG: "log",
    };
    const ok = fakeToolbox(() => result(), [], env);
    ok.files.set("log", "\u001b[31mred\u001b[0m");
    assert.equal(await runValidateComment(ok.box), 0);
    assert.deepEqual(ok.calls[0]?.args.slice(0, 4), ["api", "-X", "POST", "repos/o/r/issues/7/comments"]);
    assert.ok(ok.calls[0]?.args.some((a) => a.includes("\nred\n")));
    const ng = fakeToolbox(() => result({ code: 1 }), [], env);
    assert.equal(await runValidateComment(ng.box), 1);
});

test("ゲート: 0 は成功・空は 1・数字はそのまま", () => {
    assert.equal(runValidateGate(fakeToolbox(undefined, [], { EXIT_CODE: "0" }).box), 0);
    assert.equal(runValidateGate(fakeToolbox(undefined, [], { EXIT_CODE: "" }).box), 1);
    assert.equal(runValidateGate(fakeToolbox(undefined, [], { EXIT_CODE: "3" }).box), 3);
    assert.equal(runValidateGate(fakeToolbox(undefined, [], {}).box), 1);
});
