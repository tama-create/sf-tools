// src/core/daily/metasync.ts のテスト（Node の部品 lib/metasync.js は、偽の応答で置き換える）
import assert from "node:assert/strict";
import { test } from "node:test";
import { findUsernameByOrgId, type MetasyncDeps, runMetasync } from "../../../src/core/daily/metasync.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const ORG_ID = "00D000000000001AAA";
const SF_LIST = JSON.stringify({
    result: {
        nonScratchOrgs: [
            { orgId: "00D000000000002", username: "x@x" },
            { orgId: ORG_ID, username: "me@prod" },
        ],
    },
});

function deps(answer: "yes" | "no" = "yes"): MetasyncDeps & { removed: string[] } {
    const removed: string[] = [];
    return {
        makeTempDir: () => "W",
        removeDir: (p) => removed.push(p),
        confirm: async () => answer,
        metasyncJs: "metasync.js",
        configDir: "cfg",
        today: () => "2026-12-04",
        removed,
    };
}

type Script = {
    plan?: string;
    planCode?: number;
    scanCode?: number;
    vis?: string;
    dirty?: boolean;
    untracked?: string;
    diff?: boolean;
    ahead?: string;
};

/** 偽の外の世界。sf・gh・git・node（lib/metasync.js）の応答を決める */
function world(s: Script = {}) {
    let staged = false; // git add のあとだけ、差分がある（diff: true のとき）
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args;
            if (c.command === "sf") {
                if (a[0] === "--version") return result({ stdout: "2.0.0" });
                if (a[0] === "org" && a[1] === "list") return result({ stdout: SF_LIST });
                if (a[0] === "org" && a[1] === "display") return result({ stdout: "{}" });
                if (a[0] === "project") return result({ stdout: '{"status":0}' });
            }
            if (c.command === "gh") {
                if (a[0] === "variable") return result({ stdout: `${ORG_ID}\n` });
                if (a[0] === "api" && a[1] === "user") return result({ stdout: "o\n" }); // オーナー本人
                if (a[0] === "api") return result({ stdout: `${s.vis ?? "private"}\n` });
            }
            if (c.command === "git") {
                if (a[0] === "remote") return result({ stdout: "https://github.com/o/force-a.git\n" });
                if (a[0] === "symbolic-ref") return result({ stdout: "main\n" });
                if (a[0] === "add") staged = true;
                if (a[0] === "diff-index") return result({ code: s.dirty || (s.diff && staged) ? 1 : 0 });
                if (a[0] === "ls-files") return result({ stdout: s.untracked ?? "" });
                if (a[0] === "rev-list") return result({ stdout: `${s.ahead ?? "0"}\n` });
                return result();
            }
            if (c.command === "node") {
                const sub = a[1];
                if (sub === "root") return result({ stdout: "force-app\n" });
                if (sub === "plan") return result({ code: s.planCode ?? 0, stdout: "計画\n" });
                if (sub === "scan") return result({ code: s.scanCode ?? 0 });
                return result();
            }
            return result();
        },
        [],
        { SF_METASYNC_NODE: "node", SF_METASYNC_RETRY_WAIT: "0" },
    );
    t.files.set("./sf-tools/config/metadata.txt", "# c\nApexClass\r\nFlow\n");
    t.files.set("sfdx-project.json", "{}");
    // plan が書く計画（偽）。plan の呼び出しで書くかわりに、先に置いておく
    t.files.set("W/plan.tsv", s.plan ?? "");
    return t;
}

const gitCalls = (t: ReturnType<typeof world>, ...prefix: string[]) =>
    t.calls.filter((c) => c.command === "git" && prefix.every((p, i) => c.args[i] === p));

test("組織 ID から、ログイン済みの組織のユーザー名を探す（上位 15 文字）", async () => {
    const t = world();
    assert.equal(await findUsernameByOrgId(t.box, ORG_ID), "me@prod");
    assert.equal(await findUsernameByOrgId(t.box, "00D000000000009AAA"), null);
    assert.equal(await findUsernameByOrgId(t.box, "short"), null);
});

test("引数の誤り: -y は --dry-run と一緒だけ・不明なオプション・GitHub Actions で --allow-mass-delete", async () => {
    assert.equal(await runMetasync(["-y"], world().box, deps()), 1);
    assert.equal(await runMetasync(["--zzz"], world().box, deps()), 1);
    const actions = world();
    const REAL: Record<string, string> = {
        GITHUB_ACTIONS: "true",
        GITHUB_RUN_ID: "1",
        GITHUB_REPOSITORY: "o/force-a",
        GITHUB_WORKFLOW: "wf",
        RUNNER_OS: "Linux",
    };
    const box = { ...actions.box, env: (n: string) => REAL[n] ?? actions.box.env(n) };
    assert.equal(await runMetasync(["--allow-mass-delete"], box, deps()), 1);
});

test("GITHUB_ACTIONS=true だけでは、本物の Actions とみなさない（--allow-mass-delete を拒否しない）", async () => {
    const t = world();
    const box = { ...t.box, env: (n: string) => (n === "GITHUB_ACTIONS" ? "true" : t.box.env(n)) };
    // 本物なら引数の段階で終了コード 1。偽物は、その拒否を通り、あとの段階（管理者の確認）へ進む
    const d = deps();
    const code = await runMetasync(["--allow-mass-delete", "--dry-run", "-y"], box, d);
    assert.notEqual(code, 1, "引数の段階では止まらない");
});

test("公開リポジトリ: 取得せずに、終了コード 5 で止める（Slack にも通知）", async () => {
    const t = world({ vis: "public" });
    const d = deps();
    const box = {
        ...t.box,
        env: (n: string) => ({ SLACK_BOT_TOKEN: "tok", SLACK_CHANNEL_ID: "C1" })[n] ?? t.box.env(n),
    };
    assert.equal(await runMetasync([], box, d), 5);
    assert.equal(
        t.calls.some((c) => c.args.includes("retrieve")),
        false,
    );
    const slack = t.calls.find((c) => c.command === "curl");
    assert.ok(slack);
    assert.ok(!slack.args.join(" ").includes("tok"), "トークンは、引数に出さない");
    assert.match(slack.options?.input ?? "", /Bearer tok/);
});

test("--dry-run: 計画を作って終わる。コミット・push はしない。一時フォルダは消す", async () => {
    const t = world({ plan: "A\tforce-app/main/default/classes/A.cls\n" });
    const d = deps();
    assert.equal(await runMetasync(["--dry-run", "-y"], t.box, d), 0);
    assert.equal(gitCalls(t, "commit").length, 0);
    assert.equal(gitCalls(t, "push").length, 0);
    assert.deepEqual(d.removed, ["W"]);
    const retrieve = t.calls.find((c) => c.command === "sf" && c.args[0] === "project");
    assert.deepEqual(retrieve?.args.filter((a) => a !== "--metadata").slice(-2), ["ApexClass", "Flow"]);
    assert.equal(retrieve?.options?.cwd, "W");
});

test("同期: 変更があれば、反映・コミット・push する（--no-verify）。件名は日付つき", async () => {
    const t = world({ plan: "A\ta\nM\tb\nD\tc\nH\td\n", diff: true });
    const rc = await runMetasync([], t.box, deps());
    assert.equal(rc, 0);
    const commit = gitCalls(t, "commit")[0];
    assert.equal(commit?.args[2], "定期更新: Salesforce変更の自動反映 (2026-12-04)");
    assert.equal(commit?.args[4], "追加 1 件 / 変更 1 件 / 削除 1 件 / 削除の保留 1 件");
    assert.deepEqual(gitCalls(t, "push")[0]?.args, [
        "push",
        "--no-verify",
        "origin",
        "refs/heads/main:refs/heads/main",
    ]);
});

test("削除の保留（plan が 3）: 同期は済ませて、終了コード 3", async () => {
    const t = world({ plan: "A\ta\nH\td\n", planCode: 3, diff: true });
    assert.equal(await runMetasync([], t.box, deps()), 3);
    assert.equal(gitCalls(t, "push").length, 1);
});

test("差分も未プッシュもなければ、何もしない（コミットなし）", async () => {
    const t = world({ plan: "" });
    assert.equal(await runMetasync([], t.box, deps()), 0);
    assert.equal(gitCalls(t, "commit").length, 0);
    assert.equal(gitCalls(t, "push").length, 0);
});

test("確認で N なら、中断する（反映しない）", async () => {
    const t = world({ plan: "A\ta\n", diff: true });
    assert.equal(await runMetasync([], t.box, deps("no")), 1);
    assert.equal(gitCalls(t, "commit").length, 0);
});

test("秘密の疑い（on）: コミット・push せずに、終了コード 4。反映済みなら、元に戻す", async () => {
    const t = world({ plan: "A\ta\n", scanCode: 10, diff: true });
    const box = { ...t.box, env: (n: string) => (n === "SF_METASYNC_SECRET_SCAN" ? "on" : t.box.env(n)) };
    assert.equal(await runMetasync([], box, deps()), 4);
    assert.equal(gitCalls(t, "commit").length, 0);
});

test("秘密の疑い（既定 = on）: 止める", async () => {
    const t = world({ plan: "A\ta\n", scanCode: 10, diff: true });
    assert.equal(await runMetasync([], t.box, deps()), 4);
    assert.equal(gitCalls(t, "commit").length, 0);
});

test("秘密の疑い（shadow）: 止めない", async () => {
    const t = world({ plan: "A\ta\n", scanCode: 10, diff: true });
    const box = { ...t.box, env: (n: string) => (n === "SF_METASYNC_SECRET_SCAN" ? "shadow" : t.box.env(n)) };
    assert.equal(await runMetasync([], box, deps()), 0);
    assert.equal(gitCalls(t, "commit").length, 1);
});

test("main に未コミットの変更・追跡していないファイルがあれば、中断する", async () => {
    assert.equal(await runMetasync([], world({ dirty: true }).box, deps()), 1);
    assert.equal(await runMetasync([], world({ untracked: "x.txt\n" }).box, deps()), 1);
});
