// src/core/ci/ci-release-steps.ts のテスト（wf-release.yml から呼ぶ手順）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    jst,
    releaseSlackText,
    releaseTarget,
    runReleaseInfo,
    runReleaseMark,
    runSlackRelease,
    slackEscape,
} from "../../../src/core/ci/ci-release-steps.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

test("リリース先: main → prod・staging → staging・それ以外 → develop", () => {
    assert.equal(releaseTarget("main").alias, "prod");
    assert.equal(releaseTarget("staging").alias, "staging");
    assert.equal(releaseTarget("develop").alias, "develop");
    assert.equal(releaseTarget("feature-x").alias, "develop");
    assert.equal(releaseTarget("main").label, "🚀 main の組織 (prod)");
});

test("日本時間: UTC の 15:00 は、翌日の 0:00 JST", () => {
    assert.equal(jst(new Date(Date.UTC(2026, 11, 3, 15, 0, 5))), "2026-12-04 00:00:05 JST");
    assert.equal(jst(new Date(Date.UTC(2026, 11, 3, 15, 0, 5)), false), "2026-12-04 00:00 JST");
});

test("リリース先を確認: 注記と、実行の要約（PR があれば PR の行も）", () => {
    const t = fakeToolbox(undefined, [], {
        BASE_REF: "staging",
        PR_TITLE_RAW: "題",
        PR_NUMBER_RAW: "7",
        GITHUB_STEP_SUMMARY: "sum",
    });
    assert.equal(runReleaseInfo(t.box), 0);
    assert.equal(t.out[0], "::notice title=リリース先::🧪 staging の組織 (staging) | ブランチ: staging");
    const summary = t.files.get("sum") ?? "";
    assert.match(summary, /\| リリース先 \| 🧪 staging の組織 \(staging\) \|/);
    assert.match(summary, /\| PR \| #7 題 \|/);
    const none = fakeToolbox(undefined, [], { BASE_REF: "main", GITHUB_STEP_SUMMARY: "s2" });
    runReleaseInfo(none.box);
    assert.doesNotMatch(none.files.get("s2") ?? "", /\| PR \|/);
});

const MARK_ENV = {
    REPOSITORY: "o/force-a",
    HEAD_SHA: "a".repeat(40),
    BASE_REF: "staging",
    PR_NUMBER: "7",
    RUN_ID: "99",
};

test("リリースの印: 成功したら commit status を付ける（context・target_url）", async () => {
    const t = fakeToolbox(() => result(), [], MARK_ENV);
    assert.equal(await runReleaseMark(t.box), 0);
    const args = t.calls[0]?.args.join(" ") ?? "";
    assert.match(
        args,
        /api -X POST repos\/o\/force-a\/statuses\/a{40} -f state=success -f context=sf-tools\/released-staging -f target_url=https:\/\/github\.com\/o\/force-a\/actions\/runs\/99/,
    );
    assert.ok(t.out[0]?.startsWith("::notice title=リリースの印"));
});

test("リリースの印: MARK_ONLY=true は、組織へのリリースがない旨の説明で付ける", async () => {
    const t = fakeToolbox(() => result(), [], { ...MARK_ENV, MARK_ONLY: "true" });
    assert.equal(await runReleaseMark(t.box), 0);
    assert.match(
        t.calls[0]?.args.join(" ") ?? "",
        /description=PR #7 を staging に取り込みました（組織へのリリースはありません/,
    );
});

test("リリースの印: MARK_ONLY のときの失敗は、組織へのリリースがない旨の文面", async () => {
    const t = fakeToolbox(() => result({ code: 1 }), [], { ...MARK_ENV, MARK_ONLY: "true" });
    assert.equal(await runReleaseMark(t.box), 1);
    assert.match(t.out[0] ?? "", /（組織へのリリースはありません）/);
    assert.doesNotMatch(t.out[0] ?? "", /リリースは成功しましたが/);
});

test("リリースの印: 3 回まで試し、だめなら失敗（1）。途中で成功すれば 0", async () => {
    const never = fakeToolbox(() => result({ code: 1 }), [], MARK_ENV);
    assert.equal(await runReleaseMark(never.box), 1);
    assert.equal(never.calls.length, 3);
    assert.ok(never.out[0]?.startsWith("::error title=リリースの印を付けられません"));
    let n = 0;
    const flaky = fakeToolbox((_c: Call) => (++n < 3 ? result({ code: 1 }) : result()), [], MARK_ENV);
    assert.equal(await runReleaseMark(flaky.box), 0);
    assert.equal(await runReleaseMark(fakeToolbox(undefined, [], {}).box), 1);
});

test("Slack の本文: 成功・一方通行で止めた・失敗の 3 通り。特殊文字を置き換える", () => {
    const base = {
        base: "main",
        title: "a<b>&c",
        number: "7",
        repo: "o/r",
        runId: "9",
        promoteOutcome: "",
        now: new Date(Date.UTC(2026, 11, 3, 15, 0, 0)),
    };
    const ok = releaseSlackText({ ...base, jobStatus: "success" });
    assert.match(ok, /^:white_check_mark: \*Salesforce Release リリース成功\*/);
    assert.match(ok, /• PR: #7 a&lt;b&gt;&amp;c/);
    assert.match(ok, /<https:\/\/github\.com\/o\/r\/actions\/runs\/9\|Actions ログを見る>/);
    assert.match(
        releaseSlackText({ ...base, jobStatus: "failure", promoteOutcome: "failure" }),
        /:no_entry:.*組織は変わっていません/,
    );
    assert.match(releaseSlackText({ ...base, jobStatus: "failure" }), /:x: \*Salesforce Release リリース失敗\*/);
    assert.doesNotMatch(releaseSlackText({ ...base, jobStatus: "success", number: "" }), /• PR:/);
    assert.equal(slackEscape("a\u0001b<"), "ab&lt;");
});

test("Slack の送信: 応答の ok が true でなくても、失敗にしない（::warning だけ）", async () => {
    const env = {
        SLACK_BOT_TOKEN: "t",
        SLACK_CHANNEL_ID: "C1",
        BASE_REF: "main",
        REPOSITORY: "o/r",
        RUN_ID: "1",
        JOB_STATUS: "success",
    };
    const ok = fakeToolbox(() => result({ stdout: '{"ok":true}' }), [], env);
    assert.equal(await runSlackRelease(ok.box), 0);
    assert.ok(!ok.out.some((l) => l.startsWith("::warning")));
    const payload = JSON.parse(ok.calls[0]?.args[ok.calls[0].args.indexOf("-d") + 1] ?? "{}") as {
        channel: string;
        text: string;
    };
    assert.equal(payload.channel, "C1");
    assert.match(payload.text, /リリース成功/);
    const bad = fakeToolbox(() => result({ stdout: '{"ok":false}' }), [], env);
    assert.equal(await runSlackRelease(bad.box), 0);
    assert.ok(bad.out.some((l) => l.startsWith("::warning title=Slack 通知の失敗")));
    const broken = fakeToolbox(() => result({ code: 6 }), [], env);
    assert.equal(await runSlackRelease(broken.box), 0);
    assert.ok(broken.out.some((l) => l.startsWith("::warning")));
});

test("Slack の送信: PR のタイトルに書かれた Token は、伏せてから送る", async () => {
    const env = {
        SLACK_BOT_TOKEN: "t",
        SLACK_CHANNEL_ID: "C1",
        BASE_REF: "main",
        REPOSITORY: "o/r",
        RUN_ID: "1",
        JOB_STATUS: "success",
        PR_NUMBER_RAW: "7",
        PR_TITLE_RAW: "fix ghp_abcdefghij0123456789",
    };
    const t = fakeToolbox(() => result({ stdout: '{"ok":true}' }), [], env);
    assert.equal(await runSlackRelease(t.box), 0);
    const sent = t.calls[0]?.args[t.calls[0].args.indexOf("-d") + 1] ?? "";
    assert.ok(sent.includes("ghp_***masked***"), sent);
    assert.ok(!sent.includes("abcdefghij0123456789"));
});
