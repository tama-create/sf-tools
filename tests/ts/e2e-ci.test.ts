// tests/e2e/ci-fixture.ts・ci-notify.ts・ci-mask.ts のテスト（GitHub Actions 上で動く 3 つの手順の、判断の部分）
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFixture, main as fixtureMain } from "../e2e/ci-fixture.ts";
import { maskValues } from "../e2e/ci-mask.ts";
import { errorCode, inputProblem, main as notifyMain, payload } from "../e2e/ci-notify.ts";
import { parseFixture } from "../e2e/guards.ts";

const ALL = {
    E2E_OWNER: "org",
    E2E_GH_USER: "me",
    E2E_SLACK_CHANNEL_ID: "C0123456789",
    E2E_PAT_TOKEN: "ghp_x",
    E2E_SLACK_BOT_TOKEN: "xoxb-x",
    E2E_SFDX_AUTH_URL: "force://a",
};

test("鍵一式: 必須が空なら、変数名だけを返す。そろえば、読み取り側（parseFixture）で読める形で、任意の 2 つは、あるものだけ", () => {
    const ng = buildFixture({ ...ALL, E2E_PAT_TOKEN: "", E2E_OWNER: undefined }, "/h/e2e-home");
    assert.deepEqual(ng, { ok: false, missing: ["E2E_OWNER", "E2E_PAT_TOKEN"] });
    const ok = buildFixture({ ...ALL, E2E_SFDX_AUTH_URL_STG: "force://s" }, "/h/e2e-home");
    assert.ok(ok.ok);
    if (!ok.ok) return;
    const m = parseFixture(ok.text);
    assert.equal(m.E2E_OWNER, "org");
    assert.equal(m.E2E_HOME_ROOT, "/h/e2e-home");
    assert.equal(m.E2E_SFDX_AUTH_URL_STG, "force://s");
    assert.equal(m.E2E_SFDX_AUTH_URL_DEV, undefined);
    assert.throws(() => buildFixture({ ...ALL, E2E_PAT_TOKEN: "a'b" }, "/h"), /使えない文字/);
});

test("鍵一式: GitHub Actions 以外では、何も作らず 1 で終わる", () => {
    assert.equal(fixtureMain({ ...ALL }), 1);
});

const NOTIFY = {
    SLACK_BOT_TOKEN: "xoxb-x",
    SLACK_CHANNEL_ID: "C0123456789",
    RUN_URL: "https://github.com/o/r/actions/runs/123",
    EVENT: "schedule",
    REF: "development",
    SHA: "0123456789abcdef",
};

test("通知: 入力の形式を確かめる（空・不正な値は、通知しない）。本文は JSON として正しい", () => {
    assert.equal(inputProblem(NOTIFY), null);
    assert.match(inputProblem({ ...NOTIFY, SHA: "" }) ?? "", /SHA/);
    assert.match(inputProblem({ ...NOTIFY, SLACK_CHANNEL_ID: "c1" }) ?? "", /SLACK_CHANNEL_ID の形式/);
    assert.match(inputProblem({ ...NOTIFY, RUN_URL: "https://evil.example/x" }) ?? "", /RUN_URL の形式/);
    assert.match(inputProblem({ ...NOTIFY, REF: 'a"b' }) ?? "", /REF の形式/);
    const j = JSON.parse(payload(NOTIFY)) as { channel: string; text: string };
    assert.equal(j.channel, "C0123456789");
    assert.ok(j.text.includes("development") && j.text.includes("0123456") && j.text.includes(NOTIFY.RUN_URL));
    assert.ok(!j.text.includes("xoxb"));
});

test("通知: 送る・失敗の理由（error のコードだけ）を出す・Token は出さない", async () => {
    const sent: { url: string; auth: string }[] = [];
    const mk = (body: string): typeof fetch =>
        (async (url: unknown, init?: { headers?: Record<string, string> }) => {
            sent.push({ url: String(url), auth: init?.headers?.Authorization ?? "" });
            return { text: async () => body } as Response;
        }) as unknown as typeof fetch;
    const env = { ...NOTIFY, GITHUB_ACTIONS: "true" };
    assert.equal(await notifyMain(env, mk('{"ok":true}')), 0);
    assert.equal(sent[0]?.url, "https://slack.com/api/chat.postMessage");
    assert.equal(sent[0]?.auth, "Bearer xoxb-x");
    assert.equal(await notifyMain(env, mk('{"ok":false,"error":"not_in_channel"}')), 1);
    assert.equal(errorCode('{"ok":false,"error":"invalid_auth"}'), "invalid_auth");
    assert.equal(errorCode("{}"), "不明");
    const boom = (async () => {
        throw new Error("secret xoxb-x");
    }) as unknown as typeof fetch;
    assert.equal(await notifyMain(env, boom), 1);
    assert.equal(await notifyMain(NOTIFY, mk('{"ok":true}')), 1, "GitHub Actions 以外では、送らない");
});

test("伏せる値: 組織 ID（18 桁と 15 桁）・ユーザー名・トークン・URL とそのホスト・別名。4 文字未満・改行入りは除く。JSON でなければ空", () => {
    const json = JSON.stringify({
        result: {
            id: "00D5g00000FDr1YEAT",
            username: "u@example.com",
            accessToken: "tok-123",
            instanceUrl: "https://x.my.salesforce.com",
            alias: "ab",
        },
    });
    assert.deepEqual(maskValues(json), [
        "00D5g00000FDr1YEAT",
        "00D5g00000FDr1Y",
        "u@example.com",
        "tok-123",
        "https://x.my.salesforce.com",
        "x.my.salesforce.com",
    ]);
    assert.deepEqual(maskValues("not json"), []);
    assert.deepEqual(maskValues(JSON.stringify({ result: { username: "a\nb@x.com" } })), []);
});
