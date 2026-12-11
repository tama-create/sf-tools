// tests/e2e/run.ts（オプションの解釈）と run-project.ts（プロジェクトの名前と場所・層数の判定・リポジトリの確認）のテスト
import assert from "node:assert/strict";
import { test } from "node:test";
import { VerifyGh } from "../../src/core/project/verify-gh.ts";
import { RepoState } from "../e2e/repo-state.ts";
import { parseRunArgs } from "../e2e/run.ts";
import { Checker } from "../e2e/run-core.ts";
import {
    delegInput,
    detectLayout,
    projectInfo,
    suffixOf,
    tiersOf,
    verifyBasics,
    verifyNoLeaks,
} from "../e2e/run-project.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

test("オプション: 既定は残す・確認あり。--cleanup・--with-args・--layout・-y・--no-actions・--no-add-tier を読む", () => {
    const d = parseRunArgs([]);
    assert.ok(
        d.kind === "run" &&
            d.opts.keep &&
            !d.opts.withArgs &&
            d.opts.layout === null &&
            d.opts.addTierCheck &&
            !d.opts.yes,
    );
    const o = parseRunArgs(["--cleanup", "--with-args", "--layout", "2", "-y", "--no-actions", "--no-add-tier"]);
    assert.ok(o.kind === "run");
    if (o.kind === "run")
        assert.deepEqual(o.opts, {
            keep: false,
            noActions: true,
            resume: false,
            interrupt: false,
            addTierCheck: false,
            withArgs: true,
            layout: 2,
            yes: true,
        });
    assert.equal(parseRunArgs(["-h"]).kind, "help");
});

test("オプションの誤り: 不明・--layout の値・移植前のオプション", () => {
    const msg = (a: string[]): string => {
        const r = parseRunArgs(a);
        return r.kind === "error" ? r.message : "";
    };
    assert.match(msg(["--bad"]), /不明なオプション/);
    assert.match(msg(["--layout"]), /1・2・3/);
    assert.match(msg(["--layout", "4"]), /1・2・3 のいずれかです: 4/);
    assert.match(msg(["--resume", "--layout", "2"]), /新しくリポジトリを作るときだけ/);
    assert.equal(parseRunArgs(["--resume"]).kind, "run");
    assert.match(msg(["--interrupt", "--resume"]), /新しくリポジトリを作るときだけ/);
    assert.equal(parseRunArgs(["--interrupt"]).kind, "run");
});

test("プロジェクトの名前と場所・段階の末尾・層数からの段階", () => {
    const env = { E2E_OWNER: "my-org", E2E_HOME_ROOT: "/c/home/" };
    const p = projectInfo(env, false, "e2e-20261207-101500");
    assert.deepEqual(p, {
        project: "e2e-20261207-101500",
        repoName: "force-e2e-20261207-101500",
        repoFull: "my-org/force-e2e-20261207-101500",
        work: "/c/home/my-org/e2e-20261207-101500",
        jobArgs: [],
    });
    assert.deepEqual(projectInfo(env, true, "e2e-1").jobArgs, ["--owner", "my-org", "--project", "e2e-1"]);
    assert.deepEqual([suffixOf("main"), suffixOf("staging"), suffixOf("develop")], ["PROD", "STG", "DEV"]);
    assert.deepEqual(tiersOf(1), ["main"]);
    assert.deepEqual(tiersOf(2), ["staging", "main"]);
    assert.deepEqual(tiersOf(3), ["develop", "staging", "main"]);
});

test("管理者用のクローンに固定した版がなければ、受け渡しの確認の答え（Y）を足す", () => {
    assert.equal(delegInput({ isDir: () => false }, "/w/admin/force-x"), "Y\n");
    assert.equal(
        delegInput({ isDir: (p) => p.endsWith("node_modules/@tama-create/sf-tools") }, "/w/admin/force-x"),
        "",
    );
});

function repoWith(
    branches: string[],
    vars: string[],
    secrets: string[],
    varValues: Record<string, string> = {},
    workflows: string[] = [],
) {
    const t = fakeToolbox((call) => {
        const a = call.args.join(" ");
        if (a.includes("/branches")) return result({ stdout: branches.join("\n") });
        if (a.startsWith("secret list")) return result({ stdout: secrets.map((s) => `${s}\tx`).join("\n") });
        if (a.startsWith("variable list")) return result({ stdout: vars.map((s) => `${s}\tx`).join("\n") });
        const m = /^variable get (\S+)/.exec(a);
        if (m !== null)
            return varValues[m[1] as string] === undefined
                ? result({ code: 1 })
                : result({ stdout: `${varValues[m[1] as string]}\n` });
        if (a.includes("contents/.github/workflows")) return result({ stdout: workflows.join("\n") });
        return result({ code: 1 });
    });
    const timing = {
        pollMs: 1,
        ghTimeoutMs: 1000,
        waitTimeoutMs: 1,
        findTries: 1,
        conclusionTries: 1,
        logTries: 1,
        dispatchTries: 1,
    };
    return new RepoState(new VerifyGh(t.box, "my-org/force-e2e-20261207-101500", timing as never));
}

test("層数の判定: ブランチから 1・2・3", async () => {
    assert.equal(await detectLayout(repoWith(["main", "admin"], [], [])), 1);
    assert.equal(await detectLayout(repoWith(["main", "staging"], [], [])), 2);
    assert.equal(await detectLayout(repoWith(["main", "staging", "develop"], [], [])), 3);
    assert.equal(
        await detectLayout(repoWith(["main", "develop"], [], [])),
        1,
        "staging がなければ、develop だけでは 3 層とみなさない",
    );
});

test("リポジトリの確認: 開発版・1 層。すべてそろえば全部 PASS。足りないものは FAIL", async () => {
    const wf = ["wf-metasync.yml", "wf-release.yml", "wf-sequence.yml", "wf-validate.yml"];
    const secrets = ["PAT_TOKEN", "SF_PRIVATE_KEY", "SLACK_BOT_TOKEN", "SF_CONSUMER_KEY_PROD"];
    const vars = ["SF_TOOLS_BRANCH", "SLACK_CHANNEL_ID", "SF_USERNAME_PROD", "SF_INSTANCE_URL_PROD"];
    const values = { SF_TOOLS_BRANCH: "development", SLACK_CHANNEL_ID: "C0123456789" };
    const rc = { env: { E2E_SLACK_CHANNEL_ID: "C0123456789" } } as never;
    const ok = new Checker(() => {});
    await verifyBasics(rc, ok, repoWith(["main"], vars, secrets, values, wf), "development", ["main"]);
    assert.equal(ok.fail, 0, `失敗 ${ok.fail}`);
    assert.ok(ok.pass >= 15);
    const ng = new Checker(() => {});
    await verifyBasics(
        rc,
        ng,
        repoWith(["main"], vars, secrets.slice(1), { ...values, SF_TOOLS_BRANCH: "main" }, [...wf, "wf-propagate.yml"]),
        "development",
        ["main"],
    );
    assert.equal(ng.fail, 3, "PAT_TOKEN なし・SF_TOOLS_BRANCH が development でない・wf-propagate がある");
});

test("リポジトリの確認: 配布版は、SF_TOOLS_BRANCH が登録されていないこと", async () => {
    const wf = ["wf-metasync.yml", "wf-release.yml", "wf-sequence.yml", "wf-validate.yml"];
    const secrets = ["PAT_TOKEN", "SF_PRIVATE_KEY", "SLACK_BOT_TOKEN", "SF_CONSUMER_KEY_PROD"];
    const vars = ["SLACK_CHANNEL_ID", "SF_USERNAME_PROD", "SF_INSTANCE_URL_PROD"];
    const rc = { env: { E2E_SLACK_CHANNEL_ID: "C1" } } as never;
    const c = new Checker(() => {});
    await verifyBasics(rc, c, repoWith(["main"], vars, secrets, { SLACK_CHANNEL_ID: "C1" }, wf), "main", ["main"]);
    assert.equal(c.fail, 0);
});

test("検証の記録の条件: 層数と、省いた確認・付けたオプション", async () => {
    const { recordOptions } = await import("../e2e/run.ts");
    const base = {
        keep: true,
        noActions: false,
        resume: false,
        interrupt: false,
        addTierCheck: true,
        withArgs: false,
        layout: null,
        yes: false,
    };
    assert.equal(recordOptions(base, 1), "1 層");
    assert.equal(
        recordOptions({ ...base, withArgs: true, noActions: true, addTierCheck: false, resume: true }, 2),
        "2 層・--with-args・--no-actions（Actions の確認を省略）・--no-add-tier（--add-tier の確認を省略）・--resume（Hello World の部分のみ）",
    );
});

test("中断→再開の確認: 止まった時点の状態と、再開後の出力から判定する。Token が 1 回目の出力に出ていたら失敗", async () => {
    const { verifyInterrupt } = await import("../e2e/run-project.ts");
    const files: Record<string, string> = {
        "T/out1": "失敗しました。【やり直し】「続きをやる」を選ぶと、…",
        "T/out": "前回のセットアップは、「…」まで完了しています",
    };
    const rc = { readFile: (p: string) => files[p] ?? null, env: { E2E_PAT_TOKEN: "ghp_secret" } } as never;
    const state = { gh: { repo: "o/force-x", gh: async () => "1\n" } } as never;
    const mid = { rc1: 1, out1: "T/out1", pushBlocked: true, repoExists: true, mainExists: false, progress: "7" };
    const good = new Checker(() => {});
    await verifyInterrupt(rc, good, state, mid, "T/out");
    assert.equal(good.fail, 0);
    assert.equal(good.pass, 11);
    // 異常: 1 回目が成功・push が止まらない・main がある・進捗が違う・Token が出た・初回コミットが重複
    files["T/out1"] = "ghp_secret が出た";
    const bad = new Checker(() => {});
    const dup = { gh: { repo: "o/force-x", gh: async () => "2\n" } } as never;
    await verifyInterrupt(
        rc,
        bad,
        dup,
        { rc1: 0, out1: "T/out1", pushBlocked: false, repoExists: false, mainExists: true, progress: "8" },
        "T/out",
    );
    assert.equal(bad.pass, 3, "再開の案内・Slack と認証 URL の未設定は通る");
});

test("秘密の漏れの確認: 出力がなければ失敗（検査できなかったものを「出ていない」と数えない）。optional は、数えない。見つかれば失敗", async () => {
    const logs: string[] = [];
    const rc = {
        env: { E2E_PAT_TOKEN: "ghp_secretvalue" },
        log: (l: string, t: string) => logs.push(`${l} ${t}`),
    } as never;
    const run = async (files: { name: string; text: string | null; optional?: boolean }[]) => {
        const chk = new Checker(() => {});
        await verifyNoLeaks(rc, chk, files);
        return { pass: chk.pass, fail: chk.fail };
    };
    assert.deepEqual(await run([{ name: "a", text: "問題なし" }]), { pass: 1, fail: 0 });
    assert.deepEqual(await run([{ name: "a", text: null }]), { pass: 0, fail: 1 });
    assert.deepEqual(await run([{ name: "a", text: null, optional: true }]), { pass: 0, fail: 0 });
    assert.deepEqual(await run([{ name: "a", text: "x ghp_secretvalue y" }]), { pass: 0, fail: 1 });
    assert.ok(logs.some((l) => l.includes("見つかったもの")));
    assert.ok(!logs.join("\n").includes("ghp_secretvalue"), "値は出さない");
});
