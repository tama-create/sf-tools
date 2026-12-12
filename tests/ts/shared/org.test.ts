// src/core/shared/org.ts のテスト（シェル版の org.sh・platform.sh のテストと同じ期待値）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    getTargetOrg,
    isRealGithubActions,
    orgKind,
    orgLocalReleaseCheck,
    parseOrgInfo,
} from "../../../src/core/shared/org.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const rec = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
        status: 0,
        result: {
            records: [
                {
                    Id: "00D000000000001",
                    Name: "Org",
                    IsSandbox: false,
                    OrganizationType: "Enterprise Edition",
                    TrialExpirationDate: null,
                    ...over,
                },
            ],
        },
    });

test("組織の種類: sandbox・developer・trial・production・unknown の順に決める", () => {
    const kind = (over: Record<string, unknown>) => orgKind(parseOrgInfo(rec(over)));
    assert.equal(kind({ IsSandbox: true }), "sandbox");
    assert.equal(kind({ OrganizationType: "Developer Edition" }), "developer");
    assert.equal(kind({ TrialExpirationDate: "2027-01-01" }), "trial");
    assert.equal(kind({}), "production");
    assert.equal(kind({ OrganizationType: null }), "unknown");
    assert.equal(orgKind(null), "unknown");
});

test("組織の情報: status が 0 以外・JSON でない・Id がないときは、読めない", () => {
    assert.equal(parseOrgInfo("not json"), null);
    assert.equal(parseOrgInfo(JSON.stringify({ status: 1, result: { records: [] } })), null);
    assert.equal(parseOrgInfo(JSON.stringify({ status: 0, result: { records: [] } })), null);
    assert.equal(parseOrgInfo(rec({ Id: null })), null);
    assert.equal(parseOrgInfo(rec({ IsSandbox: null })), null);
});

test("ローカルのリリースの保護: 本番は 1・確認できないは 2（止める側に倒す）・sandbox は 0", async () => {
    const check = async (stdout: string, code = 0) =>
        orgLocalReleaseCheck(fakeToolbox(() => result({ stdout, code })).box, "x");
    assert.equal(await check(rec({ IsSandbox: true })), 0);
    assert.equal(await check(rec({})), 1);
    assert.equal(await check("", 1), 2);
    assert.equal(await check("garbage"), 2);
    assert.equal(await check(rec({ OrganizationType: null })), 2);
});

test("本物の Actions: GITHUB_ACTIONS=true だけでは、そうとみなさない", () => {
    const full = {
        GITHUB_ACTIONS: "true",
        GITHUB_RUN_ID: "123",
        GITHUB_REPOSITORY: "o/force-a",
        GITHUB_WORKFLOW: "wf",
        RUNNER_OS: "Linux",
    };
    assert.equal(isRealGithubActions(fakeToolbox(undefined, [], full).box), true);
    assert.equal(isRealGithubActions(fakeToolbox(undefined, [], { GITHUB_ACTIONS: "true" }).box), false);
    for (const k of Object.keys(full)) {
        const partial = { ...full } as Record<string, string>;
        delete partial[k];
        assert.equal(isRealGithubActions(fakeToolbox(undefined, [], partial).box), false, k);
    }
    assert.equal(isRealGithubActions(fakeToolbox(undefined, [], { ...full, GITHUB_RUN_ID: "x1" }).box), false);
    assert.equal(isRealGithubActions(fakeToolbox(undefined, [], { ...full, GITHUB_REPOSITORY: "bad" }).box), false);
});

test("接続先: 引数 > SF_TARGET_ORG > sf org display。一時的な失敗は、やり直す", async () => {
    assert.equal(await getTargetOrg(fakeToolbox(undefined, [], { SF_TARGET_ORG: "env" }).box, "arg"), "arg");
    assert.equal(await getTargetOrg(fakeToolbox(undefined, [], { SF_TARGET_ORG: "env" }).box, ""), "env");
    let n = 0;
    const flaky = fakeToolbox((_c: Call) =>
        ++n < 3
            ? result({ code: 1, stdout: JSON.stringify({ message: "RefreshTokenAuthError" }) })
            : result({ stdout: JSON.stringify({ result: { alias: "mine" } }) }),
    );
    assert.equal(await getTargetOrg(flaky.box, ""), "mine");
    assert.equal(n, 3);
    const never = fakeToolbox(() => result({ code: 1, stdout: JSON.stringify({ message: "boom" }) }));
    assert.equal(await getTargetOrg(never.box, ""), null);
    assert.ok(never.err.some((l) => l.includes("3 回試行") && l.includes("boom")));
    const noAlias = fakeToolbox(() => result({ stdout: JSON.stringify({ result: {} }) }), [], {
        SF_TOOLS_ORG_DISPLAY_TRIES: "1",
    });
    assert.equal(await getTargetOrg(noAlias.box, ""), null);
    assert.equal(noAlias.calls.length, 1);
});
