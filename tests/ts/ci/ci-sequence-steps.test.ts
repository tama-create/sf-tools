// src/core/ci/ci-sequence-steps.ts のテスト（wf-sequence.yml から呼ぶ手順）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    readViolations,
    runSequenceBranch,
    runSequenceCheck,
    runSequenceComment,
    runSlackSequence,
    sequenceCommentBody,
    sequenceSlackText,
} from "../../../src/core/ci/ci-sequence-steps.ts";
import type { PromoteDeps } from "../../../src/core/daily/promote-check.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const outputOf = (files: Map<string, string>) => files.get("out") ?? "";

function branchBox(head: string, git: (c: Call) => ReturnType<typeof result>, files: Record<string, string> = {}) {
    const t = fakeToolbox(git, [], { HEAD_REF: head, GITHUB_OUTPUT: "out" });
    for (const [k, v] of Object.entries(files)) t.files.set(k, v);
    return t;
}

test("対象ファイル確認: main を取得できなければ、skip=false（警告）", async () => {
    const t = branchBox("f", (c) => (c.args[0] === "fetch" ? result({ code: 1 }) : result()));
    assert.equal(await runSequenceBranch(t.box), 0);
    assert.equal(outputOf(t.files), "skip=false\n");
    assert.match(t.out.join("\n"), /::warning::main を取得できませんでした/);
});

test("対象ファイル確認: 環境ブランチは、デプロイ対象がなくても skip=false", async () => {
    const t = branchBox("develop", (c) =>
        c.args[0] === "show" ? result({ stdout: "# c\r\ndevelop\r\nmain\r\n" }) : result(),
    );
    await runSequenceBranch(t.box);
    assert.equal(outputOf(t.files), "skip=false\n");
    assert.match(t.out.join("\n"), /環境ブランチ（develop）からの PR/);
});

test("対象ファイル確認: デプロイ対象なしは skip=true・あれば skip=false", async () => {
    const git = (c: Call) => (c.args[0] === "show" ? result({ stdout: "main\n" }) : result());
    const none = branchBox("f", git, { "sf-tools/release/f/deploy-target.txt": "# c\n[files]\n" });
    await runSequenceBranch(none.box);
    assert.equal(outputOf(none.files), "skip=true\n");
    const some = branchBox("f", git, { "sf-tools/release/f/remove-target.txt": "[members]\nApexClass:A\n" });
    await runSequenceBranch(some.box);
    assert.equal(outputOf(some.files), "skip=false\n");
});

test("対象ファイル確認: 対象が空でも、版・ワークフローを変える PR は skip=false（R1 の穴）。一覧を読めなければ、素通りさせない", async () => {
    const run = async (gh: ReturnType<typeof result>) => {
        const t = fakeToolbox(
            (c) => (c.command === "gh" ? gh : c.args[0] === "show" ? result({ stdout: "main\n" }) : result()),
            [],
            {
                HEAD_REF: "f",
                GITHUB_OUTPUT: "out",
                REPOSITORY: "o/force-x",
                PR_NUMBER: "5",
            },
        );
        t.files.set("sf-tools/release/f/deploy-target.txt", "# c\n");
        await runSequenceBranch(t.box);
        return outputOf(t.files);
    };
    assert.equal(await run(result({ stdout: "force-app/a.cls\nsf-tools/package-lock.json\n" })), "skip=false\n");
    assert.equal(await run(result({ stdout: ".github/workflows/wf-release.yml\n" })), "skip=false\n");
    assert.equal(await run(result({ stdout: "force-app/a.cls\nsf-tools/config/branches.txt\n" })), "skip=true\n");
    assert.equal(await run(result({ code: 1 })), "skip=false\n");
});

test("破った規則の読み取り: 理由の改行は空白にし、読めなければ空", () => {
    const j = JSON.stringify({
        violations: [
            { rule: "R1", detail: "a\nb" },
            { rule: "R3", detail: "c" },
        ],
        error: "",
    });
    assert.deepEqual(readViolations(j), { rules: ["R1", "R3"], detail: "a b c" });
    assert.deepEqual(readViolations(JSON.stringify({ violations: [], error: "x\ny" })), { rules: [], detail: "x y" });
    assert.deepEqual(readViolations("not json"), { rules: [], detail: "" });
});

const noDeps: PromoteDeps = { makeTempDir: () => "T", removeDir: () => {}, buildPairs: async () => null };

test("マージ順序の検証: 判断できない（前提を満たさない）なら、失敗にして理由を出す", async () => {
    const t = fakeToolbox(() => result({ code: 1 }), [], { PR_NUMBER: "7", FEATURE_REF: "feat", GITHUB_OUTPUT: "out" });
    const code = await runSequenceCheck(t.box, noDeps);
    assert.notEqual(code, 0);
    assert.match(outputOf(t.files), /^feature=feat$/m);
    assert.match(t.out.join("\n"), /::error title=一方通行の決まり::/);
});

test("Slack の本文: 環境ブランチ・順序外で変わり、特殊文字を置き換える", () => {
    const base = {
        feature: "f<x>",
        detail: "d&e",
        title: "t",
        number: "7",
        url: "https://x/7",
        base: "main",
        now: new Date(Date.UTC(2026, 11, 3, 15, 0, 5)),
    };
    const env = sequenceSlackText({ ...base, envBranch: true });
    assert.match(env, /環境ブランチからの PR は許可されていません/);
    assert.match(env, /f&lt;x&gt;/);
    assert.match(env, /2026-12-04 00:00:05 JST/);
    const seq = sequenceSlackText({ ...base, envBranch: false });
    assert.match(seq, /• d&amp;e/);
    assert.match(seq, /<https:\/\/x\/7\|#7 t>/);
});

test("Slack に通知: 応答が ok でなくても、ステップは失敗にしない", async () => {
    const t = fakeToolbox(() => result({ stdout: '{"ok":false}' }), [], {
        SLACK_BOT_TOKEN: "tok",
        SLACK_CHANNEL_ID: "C1",
        FEATURE_RAW: "f",
    });
    assert.equal(await runSlackSequence(t.box), 0);
    assert.match(t.out.join("\n"), /::warning title=Slack 通知の失敗/);
    assert.equal(t.calls[0]?.command, "curl");
});

test("コメントの本文: 問題なし・既存なしなら投稿しない。既存があれば ✅ に書き換える", () => {
    const base = { envBranch: false, outOfOrder: false, hasExisting: false, feature: "f", detail: "d", base: "main" };
    assert.equal(sequenceCommentBody(base), null);
    assert.match(sequenceCommentBody({ ...base, hasExisting: true }) ?? "", /✅ マージ順序は、問題ありません/);
    assert.match(sequenceCommentBody({ ...base, outOfOrder: true }) ?? "", /⛔ 一方通行の決まり/);
    assert.match(sequenceCommentBody({ ...base, envBranch: true }) ?? "", /環境ブランチからの PR/);
});

test("PR にコメント: 既存がなければ作り、あれば更新する", async () => {
    const env = {
        REPOSITORY: "o/r",
        PR_NUMBER: "7",
        OUT_OF_ORDER: "true",
        FEATURE: "f",
        DETAIL: "d",
        BASE_REF: "main",
    };
    const fresh = fakeToolbox(() => result(), [], env);
    assert.equal(await runSequenceComment(fresh.box), 0);
    assert.deepEqual(fresh.calls[1]?.args.slice(0, 3), ["api", "-X", "POST"]);
    const upd = fakeToolbox((c) => (c.args.includes("--paginate") ? result({ stdout: "55\n" }) : result()), [], env);
    assert.equal(await runSequenceComment(upd.box), 0);
    assert.deepEqual(upd.calls[1]?.args.slice(0, 4), ["api", "-X", "PATCH", "repos/o/r/issues/comments/55"]);
    const quiet = fakeToolbox(() => result(), [], { ...env, OUT_OF_ORDER: "false" });
    await runSequenceComment(quiet.box);
    assert.equal(quiet.calls.length, 1);
});

test("版上げの予行演習の PR では、Slack の通知もコメントも出さない（順序の検査の結果は変えない）", async () => {
    const branch = "system-rehearsal-sft-1.5.0-main";
    const t = fakeToolbox(() => result(), [], { FEATURE_RAW: branch, FEATURE: branch, OUT_OF_ORDER: "true" });
    assert.equal(await runSlackSequence(t.box), 0);
    assert.equal(await runSequenceComment(t.box), 0);
    assert.equal(t.calls.length, 0);
});
