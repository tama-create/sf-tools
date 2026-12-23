import assert from "node:assert/strict";
import { test } from "node:test";
import { ecaName } from "../../../src/core/project/eca.ts";
import {
    runProjectAddTier,
    runProjectRemoveTier,
    tierTextHasLine,
    tierTextWithLine,
    tierTextWithoutLine,
} from "../../../src/core/project/project-tier.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { makeAddTierInput } from "../../e2e/run-input.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const WF = "jobs:\n  check:\n    steps:\n      - run: $SFT ci check-branch\n";

type W = {
    main?: string;
    secrets?: string[];
    vars?: string[];
    remoteBranch?: boolean;
    behind?: string;
    dirty?: boolean;
    wfBad?: boolean;
    user?: string;
    deleteFail?: string;
    /** 組織につなぐ（sf の応答を返す。staging は Sandbox） */
    connect?: boolean;
};

function setup(w: W) {
    const respond = (c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git") {
            if (a === "remote get-url origin" || a.startsWith("config"))
                return result({ stdout: "https://github.com/acme/force-shop.git\n" });
            if (a === "show origin/main:sf-tools/config/branches.txt")
                return result({ stdout: w.main ?? "# 段階\nmain\n" });
            if (a.startsWith("show origin/main:.github/workflows/wf-propagate")) return result({ code: 1 });
            if (a.startsWith("show origin/main:.github/workflows/wf-metasync"))
                return result({ stdout: "run: $SFT metasync\n" });
            if (a.startsWith("show origin/main:.github/workflows/")) return result({ stdout: w.wfBad ? "old\n" : WF });
            if (a === "status --porcelain") return result({ stdout: w.dirty ? " M x\n" : "" });
            if (a === "symbolic-ref --short HEAD") return result({ stdout: "admin\n" });
            if (a.startsWith("ls-remote")) return result({ code: w.remoteBranch ? 0 : 2 });
            if (a.startsWith("rev-list --count")) return result({ stdout: `${w.behind ?? "0"}\n` });
            if (a.startsWith("rev-list --no-merges --count")) return result({ stdout: "2\n" });
            if (a.startsWith("log --no-merges")) return result({ stdout: "abc1 one\nabc2 two\n" });
            return result();
        }
        if (c.command === "gh") {
            if (a === "api user --jq .login") return result({ stdout: `${w.user ?? "acme"}\n` });
            if (a.startsWith("api user/memberships")) return result({ code: 1 });
            if (a.startsWith("secret list")) return result({ stdout: (w.secrets ?? []).join("\n") });
            if (a.startsWith("variable list") && a.includes("name,value"))
                return result({ stdout: (w.vars ?? []).join("\n") });
            if (a.startsWith("variable list"))
                return result({ stdout: (w.vars ?? []).map((v) => v.split("=")[0]).join("\n") });
            if (a.startsWith("pr create")) return result({ stdout: "https://github.com/acme/force-shop/pull/7\n" });
            if (a.startsWith("pr list")) return result({ stdout: "#3 feature\n" });
            if (a === 'api repos/acme/force-shop/rulesets --jq .[] | "\\(.id) \\(.name)"')
                return result({ stdout: "11 protect-staging\n12 other\n" });
            if (a.startsWith("api repos/acme/force-shop/rulesets/11"))
                return result({ stdout: "refs/heads/staging\n" });
            if (a.startsWith("api repos/acme/force-shop/rulesets/12")) return result({ stdout: "refs/heads/main\n" });
            if (w.deleteFail && a.startsWith(`variable delete ${w.deleteFail}`)) return result({ code: 1 });
            return result();
        }
        if (c.command === "sf" && w.connect) {
            const json = (r: unknown) => result({ stdout: JSON.stringify({ result: r }) });
            if (a.startsWith("org display")) return json({ username: "admin@acme.com" });
            if (a.includes("FROM Organization"))
                return json({
                    records: [{ Id: "00D1", Name: "Acme", IsSandbox: true, OrganizationType: "Enterprise Edition" }],
                });
            if (a.includes("Profile.Name")) return json({ records: [{ Profile: { Name: "Admin" } }] });
            if (a.startsWith("project retrieve"))
                t.files.set(
                    `${c.options?.cwd}/force-app/main/default/extlClntAppGlobalOauthSets/${ecaName("force-shop")}_glbloauth.ecaGlblOauth-meta.xml`,
                    "<x><consumerKey>KEY123</consumerKey></x>",
                );
            return result();
        }
        return result({ code: 1 });
    };
    const t = fakeToolbox(respond, [], {});
    t.files.set("/tpl/wf-release.yml", WF);
    t.files.set("/tpl/wf-validate.yml", WF);
    const deps = {
        prompts: { text: async () => "quit" as const, line: async () => null },
        makeTempDir: () => "/tmp/w",
        removeDir: () => {},
        platform: "linux",
        nowText: () => "2026-12-04 10:00",
        home: "/home/u",
        templateDir: "/tpl",
    };
    return { t, deps };
}

const always =
    (a: Answer | "need"): Ask =>
    async () =>
        a;
const cmds = (calls: Call[], command: string) =>
    calls.filter((c) => c.command === command).map((c) => c.args.join(" "));

test("branches.txt の行の足し引き: （前後の空白を無視・CR を除く・末尾に足す）", () => {
    assert.equal(tierTextHasLine("main\r\n  staging \n", "staging"), true);
    assert.equal(tierTextHasLine("main\n# staging\n", "staging"), false);
    assert.equal(tierTextWithLine("# c\r\nmain\n\n", "staging"), "# c\nmain\nstaging\n");
    assert.equal(tierTextWithLine("", "staging"), "staging\n");
    assert.equal(tierTextWithoutLine("# c\nmain\n staging\ndevelop\n", "staging"), "# c\nmain\ndevelop\n");
});

test("add-tier: 組織につなぐときの質問の順番が、e2e の台本（makeAddTierInput）と合う", async () => {
    const s = setup({ connect: true });
    s.t.files.set("/home/u/.sf-jwt/force-shop/server.key", "KEY");
    s.t.files.set("/home/u/.sf-jwt/force-shop/server.crt", "-----BEGIN-----\nAAA\n-----END-----\n");
    const lines = makeAddTierInput();
    const asked: string[] = [];
    const next = (q: string) => {
        asked.push(q);
        return lines.shift();
    };
    const deps = { ...s.deps, prompts: { ...s.deps.prompts, line: async (q: string) => next(q) ?? null } };
    const ask: Ask = async (_n, q) => (next(q) === "Y" ? "yes" : "no");
    assert.equal(await runProjectAddTier(["staging"], s.t.box, deps, ask), 0);
    assert.equal(lines.length, 0, "台本の行が余らない");
    assert.equal(asked.length, 4);
    assert.match(asked[0] ?? "", /続けますか/);
    assert.match(asked[1] ?? "", /続行/);
    assert.match(asked[2] ?? "", /どこからログイン/);
    assert.match(asked[3] ?? "", /反映/);
});

test("add-tier: 接続情報が残っていて、つなぎ直さないなら、ブランチを作り、行を足す PR を作って、admin に戻る", async () => {
    const s = setup({
        secrets: ["SF_CONSUMER_KEY_STG"],
        vars: ["SF_USERNAME_STG=a@b.c", "SF_INSTANCE_URL_STG=https://test.salesforce.com", "SF_ORG_NAME_STG=Acme"],
    });
    assert.equal(await runProjectAddTier(["staging"], s.t.box, s.deps, always("yes")), 0);
    assert.equal(s.t.files.get("sf-tools/config/branches.txt"), "# 段階\nmain\nstaging\n");
    const git = cmds(s.t.calls, "git");
    assert.ok(git.includes("checkout -B staging origin/main"));
    assert.ok(git.includes("push --no-verify -u origin refs/heads/staging:refs/heads/staging"));
    assert.ok(git.includes("checkout -b system-add-tier-staging-20261201090507 origin/main"));
    assert.equal(git[git.length - 1], "checkout admin");
    assert.ok(!s.t.calls.some((c) => c.command === "sf"), "つなぎ直さない");
    const text = s.t.err.join("\n");
    assert.match(text, /SF_ORG_NAME_STG=Acme/);
    assert.match(text, /pull\/7/);
});

test("add-tier: リモートにブランチがあれば作らず、遅れを知らせる", async () => {
    const s = setup({
        remoteBranch: true,
        behind: "4",
        secrets: ["SF_CONSUMER_KEY_STG"],
        vars: ["SF_USERNAME_STG=x", "SF_INSTANCE_URL_STG=y"],
    });
    assert.equal(await runProjectAddTier(["staging"], s.t.box, s.deps, always("yes")), 0);
    assert.ok(!cmds(s.t.calls, "git").some((a) => a.startsWith("checkout -B")));
    assert.match(s.t.err.join("\n"), /4 コミット遅れて/);
});

test("add-tier: 止める（登録済み・staging より先の develop・未コミット・鍵がない・いいえ）", async () => {
    let s = setup({ main: "main\nstaging\n" });
    assert.equal(await runProjectAddTier(["staging"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /すでに/);
    s = setup({});
    assert.equal(await runProjectAddTier(["develop"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /先に staging/);
    s = setup({ dirty: true });
    assert.equal(await runProjectAddTier(["staging"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /未コミット/);
    s = setup({});
    assert.equal(await runProjectAddTier(["staging"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /秘密鍵が見つかりません/);
    assert.ok(!cmds(s.t.calls, "git").some((a) => a.startsWith("checkout")), "接続できなければブランチは変えない");
    s = setup({});
    assert.equal(await runProjectAddTier(["staging"], s.t.box, s.deps, always("no")), 1);
    // 始めの確認は「はい」、内容を見て「いいえ」
    s = setup({});
    const second: Ask = async (_n, q) => (q.includes("続けますか") ? "yes" : "no");
    assert.equal(await runProjectAddTier(["staging"], s.t.box, s.deps, second), 1);
    assert.match(s.t.err.join("\n"), /追加 tier[\s\S]*中断しました/);
    assert.ok(!cmds(s.t.calls, "git").some((a) => a.startsWith("checkout")));
    s = setup({});
    assert.equal(await runProjectAddTier(["main"], s.t.box, s.deps, always("yes")), 1);
});

test("remove-tier: workflow が古ければ止める", async () => {
    const s = setup({ main: "main\nstaging\n", wfBad: true });
    assert.equal(await runProjectRemoveTier(["staging"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /段階の切り替えに対応していません: wf-release.yml/);
});

test("remove-tier: 影響を表示し、行を消す PR を作って、admin に戻る", async () => {
    const s = setup({ main: "# c\nmain\nstaging\n", secrets: ["SF_CONSUMER_KEY_STG"], vars: ["SF_USERNAME_STG=x"] });
    assert.equal(await runProjectRemoveTier(["staging"], s.t.box, s.deps, always("yes")), 0);
    assert.equal(s.t.files.get("sf-tools/config/branches.txt"), "# c\nmain\n");
    const git = cmds(s.t.calls, "git");
    assert.ok(git.includes("checkout -b system-remove-tier-staging-20261201090507 origin/main"));
    assert.equal(git[git.length - 1], "checkout admin");
    const text = s.t.err.join("\n");
    assert.match(text, /a\. staging にだけあって、main にない変更: 2 件/);
    assert.match(text, /abc2 two/);
    assert.match(text, /#3 feature/);
    assert.match(text, /c\. staging の接続情報（名前だけ）: SF_CONSUMER_KEY_STG SF_USERNAME_STG/);
    assert.match(text, /d\. staging を対象にする Ruleset: protect-staging\n/);
    assert.ok(!cmds(s.t.calls, "gh").some((a) => a.includes(" delete ")), "接続情報は消さない");
});

test("remove-tier: develop が残っていれば staging は外せない・すでに外れていれば止める", async () => {
    let s = setup({ main: "main\nstaging\ndevelop\n" });
    assert.equal(await runProjectRemoveTier(["staging"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /先に develop/);
    s = setup({});
    assert.equal(await runProjectRemoveTier(["develop"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /すでに外れています/);
});

test("remove-tier --purge-secrets: あるものだけを消し、失敗があれば 1", async () => {
    let s = setup({ secrets: ["SF_CONSUMER_KEY_DEV"], vars: ["SF_USERNAME_DEV=x", "SF_ORG_ID_DEV=y"] });
    assert.equal(await runProjectRemoveTier(["develop", "--purge-secrets"], s.t.box, s.deps, always("yes")), 0);
    assert.deepEqual(
        cmds(s.t.calls, "gh").filter((a) => a.includes(" delete ")),
        [
            "secret delete SF_CONSUMER_KEY_DEV -R acme/force-shop",
            "variable delete SF_USERNAME_DEV -R acme/force-shop",
            "variable delete SF_ORG_ID_DEV -R acme/force-shop",
        ],
    );
    s = setup({ vars: ["SF_USERNAME_DEV=x", "SF_ORG_ID_DEV=y"], deleteFail: "SF_ORG_ID_DEV" });
    assert.equal(await runProjectRemoveTier(["develop", "--purge-secrets"], s.t.box, s.deps, always("yes")), 1);
    s = setup({ main: "main\nstaging\ndevelop\n", vars: ["SF_USERNAME_DEV=x"] });
    assert.equal(await runProjectRemoveTier(["develop", "--purge-secrets"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /マージ前には/);
    s = setup({});
    assert.equal(await runProjectRemoveTier(["develop", "--purge-secrets"], s.t.box, s.deps, always("yes")), 0);
    assert.match(s.t.err.join("\n"), /消すものはありません/);
    s = setup({});
    assert.equal(await runProjectRemoveTier(["develop", "--bogus"], s.t.box, s.deps, always("yes")), 1);
});
