// tests/e2e/repo-state.ts のテスト（Secret・Variable・ブランチ・ワークフロー・PR・branches.txt の確認。一覧が取れないときは、ない・あるの断定をしない）
import assert from "node:assert/strict";
import { test } from "node:test";
import { VerifyGh } from "../../src/core/project/verify-gh.ts";
import { firstColumn, RepoState } from "../e2e/repo-state.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

const REPO = "my-org/force-e2e-20261207-101500";

function state(respond: (a: string, call: Call) => { code?: number; stdout?: string } | null) {
    const t = fakeToolbox((call) => {
        const r = respond(call.args.join(" "), call);
        return r === null ? result({ code: 1 }) : result({ code: r.code ?? 0, stdout: r.stdout ?? "" });
    });
    return new RepoState(
        new VerifyGh(t.box, REPO, {
            pollMs: 1,
            ghTimeoutMs: 1000,
            waitTimeoutMs: 1,
            findTries: 1,
            conclusionTries: 1,
            logTries: 1,
            dispatchTries: 1,
        } as never),
    );
}

test("一覧の最初の語", () => {
    assert.deepEqual(firstColumn("PAT_TOKEN\tUpdated 1m\nSF_PRIVATE_KEY  x\n\n"), ["PAT_TOKEN", "SF_PRIVATE_KEY"]);
    assert.deepEqual(firstColumn(""), []);
});

test("Secret・Variable: ある・ない・値の一致。一覧が取れないときは、ある・ないのどちらも true にしない", async () => {
    const ok = state((a) => {
        if (a.startsWith("secret list")) return { stdout: "PAT_TOKEN\t2026\nSF_PRIVATE_KEY\t2026\n" };
        if (a.startsWith("variable list")) return { stdout: "SF_TOOLS_BRANCH\tdevelopment\nSLACK_CHANNEL_ID\tC1\n" };
        if (a.startsWith("variable get SF_TOOLS_BRANCH")) return { stdout: "development\r\n" };
        return null;
    });
    assert.equal(await ok.hasSecret("PAT_TOKEN"), true);
    assert.equal(await ok.hasSecret("NOPE"), false);
    assert.equal(await ok.hasVariable("SLACK_CHANNEL_ID"), true);
    assert.equal(await ok.noVariable("SF_USERNAME_PROD"), true);
    assert.equal(await ok.noVariable("SF_TOOLS_BRANCH"), false);
    assert.equal(await ok.varEquals("SF_TOOLS_BRANCH", "development"), true);
    assert.equal(await ok.varEquals("SF_TOOLS_BRANCH", "main"), false);
    const ng = state(() => null);
    assert.equal(await ng.hasSecret("PAT_TOKEN"), false);
    assert.equal(await ng.hasVariable("X"), false);
    assert.equal(await ng.noVariable("X"), false, "取れないときは、ないとみなさない");
    assert.equal(await ng.varEquals("X", ""), false);
});

test("ブランチ: ある・ない・先頭の SHA の不変（前の SHA が空なら、不変とみなさない）", async () => {
    const s = state((a) => {
        if (a.includes("/branches")) return { stdout: "main\nstaging\nadmin\n" };
        if (a.includes("git/ref/heads/staging")) return { stdout: "abc123\n" };
        return null;
    });
    assert.equal(await s.hasBranch("staging"), true);
    assert.equal(await s.hasBranch("develop"), false);
    assert.equal(await s.branchSha("staging"), "abc123");
    assert.equal(await s.branchSha("develop"), "");
    assert.equal(await s.branchUnchanged("staging", "abc123"), true);
    assert.equal(await s.branchUnchanged("staging", "zzz"), false);
    assert.equal(await s.branchUnchanged("staging", ""), false);
    assert.equal(await state(() => null).hasBranch("main"), false);
});

test("ワークフロー: ある・ない。ないの確認は、一覧が取れて空でないときだけ", async () => {
    const s = state((a) =>
        a.includes("contents/.github/workflows") ? { stdout: "wf-release.yml\nwf-validate.yml\n" } : null,
    );
    assert.equal(await s.hasWorkflow("wf-release.yml"), true);
    assert.equal(await s.hasWorkflow("wf-propagate.yml"), false);
    assert.equal(await s.noWorkflow("wf-propagate.yml"), true);
    assert.equal(await s.noWorkflow("wf-release.yml"), false);
    assert.equal(await state(() => null).noWorkflow("wf-propagate.yml"), false);
    assert.equal(
        await state(() => ({ stdout: "" })).noWorkflow("wf-propagate.yml"),
        false,
        "空の一覧は、取得の失敗かもしれない",
    );
});

test("main の branches.txt: 段階の行があるか（CRLF でも）", async () => {
    const text = Buffer.from("staging\r\nmain\r\n").toString("base64");
    const s = state((a) => (a.includes("branches.txt") ? { stdout: Buffer.from(text, "base64").toString() } : null));
    assert.equal(await s.mainBranchesHas("staging"), true);
    assert.equal(await s.mainBranchesHas("develop"), false);
    assert.equal(await state(() => null).mainBranchesHas("staging"), false);
});

test("開いている PR: タイトルが一致するものの番号とブランチ。なければ null", async () => {
    const rows = JSON.stringify([
        { number: 4, title: "other", headRefName: "x" },
        { number: 7, title: "chore: staging tier を追加", headRefName: "add-tier-staging" },
    ]);
    const s = state((a) => (a.startsWith("pr list") ? { stdout: rows } : null));
    assert.deepEqual(await s.openPrTitled("chore: staging tier を追加"), { number: "7", branch: "add-tier-staging" });
    assert.equal(await s.openPrTitled("nope"), null);
    assert.equal(await s.hasOpenPrTitled("other"), true);
    assert.equal(await state(() => ({ stdout: "not json" })).openPrTitled("x"), null);
    assert.equal(await state(() => null).hasOpenPrTitled("x"), false);
});
