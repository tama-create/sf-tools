// src/core/shared/org.ts のテスト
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

// --- 共有の組織（組織 ID で見分ける） ---
const STG_ID = "00D5g000000AbCdEAK";
const sandboxRec = (id: string) => rec({ Id: id, IsSandbox: true });
const sharedBox = (opts: {
    varsStdout?: string;
    varsCode?: number;
    origin?: string;
    ownId: string;
    env?: Record<string, string>;
}) => {
    const fake = fakeToolbox(
        (c) => {
            if (c.command === "git")
                return opts.origin === undefined ? result({ code: 1 }) : result({ stdout: opts.origin });
            if (c.command === "gh") return result({ stdout: opts.varsStdout ?? "", code: opts.varsCode ?? 0 });
            return result({ stdout: sandboxRec(opts.ownId) });
        },
        [],
        opts.env ?? {},
    );
    return fake;
};
const vars = (...rows: [string, string][]) => JSON.stringify(rows.map(([name, value]) => ({ name, value })));
const ORIGIN = "https://github.com/o/force-a.git\n";

test("共有の組織: エイリアスの名前に関係なく、組織 ID が段階と同じなら 3（拒否）", async () => {
    const f = sharedBox({
        origin: ORIGIN,
        ownId: STG_ID,
        varsStdout: vars(["SF_ORG_ID_STG", STG_ID], ["SF_ORG_ID_PROD", "00D5g000000ZzZzEAK"], ["SF_USERNAME_STG", "x"]),
    });
    assert.equal(await orgLocalReleaseCheck(f.box, "my-own-name"), 3);
});

test("共有の組織: 15 文字の ID と 18 文字の ID は、同じ組織として扱う", async () => {
    const f = sharedBox({ origin: ORIGIN, ownId: STG_ID.slice(0, 15), varsStdout: vars(["SF_ORG_ID_DEV", STG_ID]) });
    assert.equal(await orgLocalReleaseCheck(f.box, "x"), 3);
});

test("共有の組織: 自分用の組織（ID が段階と違う）は 0。SF_ORG_ID_ 以外の Variable は見ない", async () => {
    const f = sharedBox({
        origin: ORIGIN,
        ownId: "00D5g000000OwnOwEAK",
        varsStdout: vars(["SF_ORG_ID_STG", STG_ID], ["SOMETHING_ELSE", "00D5g000000OwnOwEAK"]),
    });
    assert.equal(await orgLocalReleaseCheck(f.box, "x"), 0);
});

test("共有の組織: GitHub から読めないときは、警告を 1 回だけ出して、名前と種類だけの判定に戻る（止めない）", async () => {
    const f = sharedBox({ origin: ORIGIN, ownId: STG_ID, varsCode: 1 });
    assert.equal(await orgLocalReleaseCheck(f.box, "x"), 0);
    assert.equal(await orgLocalReleaseCheck(f.box, "x"), 0);
    assert.equal(f.err.filter((l) => l.includes("GitHub の設定から確認できませんでした")).length, 1);
    assert.equal(f.calls.filter((c) => c.command === "gh").length, 1, "gh は 1 回だけ（覚えておく）");
});

test("共有の組織: GitHub のプロジェクトでない（origin がない）ときは、確かめず、警告も出さない", async () => {
    const f = sharedBox({ ownId: STG_ID });
    assert.equal(await orgLocalReleaseCheck(f.box, "x"), 0);
    assert.equal(f.calls.filter((c) => c.command === "gh").length, 0);
    assert.equal(f.err.length, 0);
});

test("共有の組織: 本物の Actions の上では、確かめない（段階の組織を、Actions が使うため）", async () => {
    const env = {
        GITHUB_ACTIONS: "true",
        GITHUB_RUN_ID: "123",
        GITHUB_REPOSITORY: "o/force-a",
        GITHUB_WORKFLOW: "wf",
        RUNNER_OS: "Linux",
    };
    const f = sharedBox({ origin: ORIGIN, ownId: STG_ID, varsStdout: vars(["SF_ORG_ID_STG", STG_ID]), env });
    assert.equal(await orgLocalReleaseCheck(f.box, "x"), 0);
    assert.equal(f.calls.filter((c) => c.command === "gh").length, 0);
});

test("共有の組織: 本番（1）と確認できない（2）は、これまでどおり。ID の確認より先に決まる", async () => {
    const prod = fakeToolbox((c) => (c.command === "sf" ? result({ stdout: rec({ Id: STG_ID }) }) : result()));
    assert.equal(await orgLocalReleaseCheck(prod.box, "x"), 1);
    const unknown = fakeToolbox(() => result({ code: 1 }));
    assert.equal(await orgLocalReleaseCheck(unknown.box, "x"), 2);
});
