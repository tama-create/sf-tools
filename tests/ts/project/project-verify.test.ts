// sft project verify のテスト（src/core/project/project-verify.ts・src/core/project/verify-gh.ts）
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { INSTALL_STEP, LOGIN_STEP, runProjectVerify, verifyTiers } from "../../../src/core/project/project-verify.ts";
import { base64, HELLO_SET, VerifyGh } from "../../../src/core/project/verify-gh.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result, withOrigin } from "../fake-toolbox.ts";

// ステップ名は、雛形にあるものだけを成功にする（確認が、雛形にない名前を探していると、テストが落ちる）
const WF_DIR = "templates/.github/workflows";
const TEMPLATE_STEPS = new Set(
    readdirSync(WF_DIR).flatMap((f) =>
        [...readFileSync(`${WF_DIR}/${f}`, "utf8").matchAll(/^\s*- name: (.+?)\s*$/gm)].map((m) => m[1] as string),
    ),
);

type Run = { wf: string; branch: string; base: string; attempt: number; fails: number };
type World = {
    branches: string[];
    vars: Record<string, string>;
    files: Set<string>;
    failOnce?: string; // この wf の最初の実行を、1 回だけ失敗にする
    mergeFails?: boolean;
    user?: string;
    labels?: string; // develop の labels のファイルの中身
    sequenceFails?: boolean; // 順序チェックが、再実行しても失敗する
};

function setup(w: World, answers: (Answer | "need")[] = ["yes", "yes"], env: Record<string, string> = {}) {
    const runs = new Map<number, Run>();
    const prs = new Map<string, { branch: string; base: string }>();
    let nextId = 100;
    let nextPr = 1;
    const created: string[] = [];
    const deleted: string[] = [];
    const closed: string[] = [];
    const add = (wf: string, branch: string, base: string) => {
        const fails = w.failOnce === wf ? 1 : 0;
        if (fails) w.failOnce = undefined;
        runs.set(++nextId, { wf, branch, base, attempt: 1, fails });
        // PR を作ると、順序チェックも動く（main・staging への PR だけ）
        if (wf === "wf-validate.yml" && base !== "develop") add("wf-sequence.yml", branch, base);
    };
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args.map(String);
            if (c.command === "git")
                return result({ stdout: a.includes("--show-prefix") ? "\n" : "https://github.com/acme/force-x.git\n" });
            const j = a.join(" ");
            if (a[0] === "api" && a[1] === "user") return result({ stdout: `${w.user ?? "acme"}\n` });
            if (a[0] === "api" && j.includes("/branches")) return result({ stdout: w.branches.join("\n") });
            if (a[0] === "variable") {
                const v = w.vars[a[2] as string];
                return v === undefined ? result({ code: 1 }) : result({ stdout: `${v}\n` });
            }
            if (a[0] === "api" && j.includes("/git/ref/heads/")) return result({ stdout: "sha1\n" });
            if (a[0] === "api" && j.includes("POST") && j.includes("/git/refs")) {
                created.push(j.replace(/.*ref=refs\/heads\/(\S+).*/, "$1"));
                return result({ stdout: "{}" });
            }
            if (a[0] === "api" && j.includes("DELETE") && j.includes("/git/refs/heads/")) {
                deleted.push(j.replace(/.*heads\/(\S+).*/, "$1"));
                return result({ stdout: "{}" });
            }
            if (a[0] === "api" && j.includes("/contents/")) {
                const path = decodeURIComponent(j.replace(/.*\/contents\/([^? ]+).*/, "$1"));
                const ref = /\?ref=(\S+)/.exec(j)?.[1];
                if (a.includes("-X")) return result({ stdout: "{}" });
                if (j.includes("@base64d"))
                    return w.labels === undefined ? result({ code: 1 }) : result({ stdout: w.labels });
                return w.files.has(`${ref}:${path}`)
                    ? result({ stdout: "sha\n" })
                    : result({ code: 1, stderr: "gh: Not Found (HTTP 404)" });
            }
            if (a[0] === "pr" && a[1] === "create") {
                const n = String(nextPr++);
                const branch = a[a.indexOf("--head") + 1] as string;
                const base = a[a.indexOf("--base") + 1] as string;
                prs.set(n, { branch, base });
                add("wf-validate.yml", branch, base);
                return result({ stdout: `https://github.com/acme/force-x/pull/${n}\n` });
            }
            if (a[0] === "pr" && a[1] === "view") return result({ stdout: `${"a".repeat(40)}\n` });
            if (a[0] === "pr" && a[1] === "merge") {
                if (w.mergeFails) return result({ code: 1 });
                const p = prs.get(a[2] as string);
                if (p) add("wf-release.yml", p.branch, p.base);
                return result();
            }
            if (a[0] === "pr" && a[1] === "list") return result({ stdout: "0\n" });
            if (a[0] === "pr" && a[1] === "close") {
                closed.push(a[2] as string);
                return result();
            }
            if (a[0] === "workflow" && a[1] === "run") {
                add(a[2] as string, "main", "main");
                return result();
            }
            if (a[0] === "run" && a[1] === "list") {
                const wf = a[a.indexOf("--workflow") + 1];
                const br = a.includes("--branch") ? a[a.indexOf("--branch") + 1] : null;
                const ids = [...runs]
                    .filter(([, r]) => r.wf === wf && (br === null || r.branch === br))
                    .map(([id]) => id);
                return result({ stdout: `${ids.length > 0 ? Math.max(...ids) : 0}\n` });
            }
            if (a[0] === "run" && a[1] === "rerun") {
                const r = runs.get(Number(a[2]));
                if (r) {
                    r.attempt++;
                    r.fails = 0;
                }
                return result();
            }
            if (a[0] === "run" && a[1] === "view") {
                const r = runs.get(Number(a[2])) as Run;
                const jq = a[a.indexOf("--jq") + 1] ?? "";
                if (a.includes("--log-failed"))
                    return result({ stdout: "Error: 失敗\nghp_abcdefghijklmnopqrstuvwxyz0123456789\n" });
                if (a.includes("--log")) {
                    const sfx = { main: "PROD", staging: "STG", develop: "DEV" }[r.base] ?? "";
                    return result({
                        // 削除のログには、消すものの名前が出ない（デプロイの結果だけ）
                        stdout: `  SF_USERNAME: ${w.vars[`SF_USERNAME_${sfx}`] ?? ""}\n${r.branch.includes("delete") ? "Status: Succeeded" : "SfToolsE2eHello"}\nSlack の応答: {"ok":true}\n`,
                    });
                }
                if (jq === ".status") return result({ stdout: "completed\n" });
                if (jq === ".attempt") return result({ stdout: `${r.attempt}\n` });
                if (jq === ".conclusion") {
                    const stuck = w.sequenceFails === true && r.wf === "wf-sequence.yml";
                    return result({ stdout: r.fails > 0 || stuck ? "failure\n" : "success\n" });
                }
                const step = /select\(\.name==(".*")\)/.exec(jq)?.[1];
                if (step) {
                    const name = JSON.parse(step) as string;
                    return result({ stdout: TEMPLATE_STEPS.has(name) ? "success\n" : "" });
                }
            }
            return result();
        },
        [],
        { VERIFY_POLL_SEC: "0", VERIFY_LOG_TRIES: "1", ...env },
    );
    const queue = [...answers];
    const ask: Ask = async () => queue.shift() ?? "no";
    const deps = { diag: async () => 0 };
    return { ...t, deps, ask, created, deleted, closed, prs };
}

const VARS = {
    SF_ORG_KIND_PROD: "developer",
    SF_ORG_NAME_PROD: "Dev",
    SF_USERNAME_PROD: "p@x",
    SF_ORG_KIND_STG: "sandbox",
    SF_USERNAME_STG: "s@x",
};

test("段階・本文・base64", () => {
    assert.deepEqual(verifyTiers(["main"]), ["main"]);
    assert.deepEqual(verifyTiers(["main", "develop"]), ["main"]);
    assert.deepEqual(verifyTiers(["main", "staging", "develop"]), ["develop", "staging", "main"]);
    assert.equal(verifyTiers(["develop"]), null);
    assert.match(HELLO_SET.content("x/SfToolsE2eHelloTest.cls") ?? "", /private class SfToolsE2eHelloTest/);
    assert.match(HELLO_SET.content("x/SfToolsE2eHello.cls") ?? "", /public with sharing class SfToolsE2eHello/);
    assert.match(HELLO_SET.content("x/A.cls-meta.xml") ?? "", /<status>Active<\/status>/);
    assert.equal(HELLO_SET.content("x/a.txt"), null);
    assert.equal(base64("あ"), "44GC");
    assert.equal(VerifyGh.urlPath("a b%c"), "a%20b%25c");
});

test("通し: 環境の確認・リリース・削除（staging → main）・後始末。失敗は 1 回だけ再実行", async () => {
    const s = setup({ branches: ["main", "staging"], vars: VARS, files: new Set(), failOnce: "wf-validate.yml" });
    assert.equal(await runProjectVerify([], s.box, s.deps, s.ask), 0);
    const text = s.err.join("\n");
    assert.deepEqual(
        [...s.prs.values()].map((p) => `${p.branch}→${p.base}`),
        [
            "verify-hello-090507→staging",
            "verify-hello-090507→main",
            "verify-hello-delete-090507→staging",
            "verify-hello-delete-090507→main",
        ],
    );
    assert.deepEqual(s.created, ["verify-hello-090507", "verify-hello-delete-090507"]);
    assert.deepEqual(s.deleted, ["verify-hello-090507", "verify-hello-delete-090507"]);
    assert.match(text, /\[OK\] 環境（wf-metasync）: sft の取得（npm ci）が成功した/);
    assert.match(text, /\[OK\] リリース（staging）: ログインしたユーザーが、staging の接続ユーザー（s@x）と一致する/);
    assert.match(text, /\[OK\] 削除（main）: main の組織への JWT ログインが成功した/);
    assert.match(text, /\[OK\] 削除（main）: 削除を、組織に反映した/);
    assert.match(text, /再実行で成功しました/);
    assert.match(text, /確認: \d+ 件成功 \/ 0 件失敗/);
    assert.match(text, /再実行で成功したワークフローが 1 件/);
    assert.doesNotMatch(text, /ghp_abcdefghij/); // 失敗のログの Token は伏せる
    const put = s.calls.find((c) => c.args.join(" ").includes("deploy-target.txt") && c.args.includes("PUT"));
    assert.ok(put?.args.includes(`content=${base64(HELLO_SET.deployTarget())}`));
});

test("順序チェックが失敗したら、マージしない（main・staging は、ブランチ保護が順序チェックも必須にする）", async () => {
    const s = setup({ branches: ["main"], vars: VARS, files: new Set(), sequenceFails: true });
    assert.equal(await runProjectVerify(["--no-metasync"], s.box, s.deps, s.ask), 1);
    assert.match(s.err.join("\n"), /\[NG\] .*wf-sequence が成功した/);
    assert.equal(
        s.calls.some((c) => c.args[0] === "pr" && c.args[1] === "merge"),
        false,
    );
});

test("--plan は表示だけ。--cleanup は削除だけ（# @ignore-missing）。同名のファイルがあれば止める", async () => {
    let s = setup({ branches: ["main"], vars: { ...VARS, SF_ORG_KIND_PROD: "production" }, files: new Set() });
    assert.equal(await runProjectVerify(["--plan"], s.box, s.deps, s.ask), 0);
    assert.equal(s.prs.size, 0);
    assert.match(s.err.join("\n"), /main → Dev \/ 本番 \/ p@x {2}← 本番/);

    s = setup({ branches: ["main"], vars: VARS, files: new Set() });
    assert.equal(await runProjectVerify(["--cleanup"], s.box, s.deps, s.ask), 0);
    assert.deepEqual(s.created, ["verify-hello-delete-090507"]);
    const rm = s.calls.find((c) => c.args.join(" ").includes("remove-target.txt") && c.args.includes("PUT"));
    assert.ok(rm?.args.includes(`content=${base64(`# @ignore-missing\n${HELLO_SET.removeTarget("stage1")}`)}`));
    assert.equal(
        s.calls.some((c) => c.args[0] === "workflow"),
        false,
    ); // --cleanup は環境の確認（wf-metasync）をしない

    s = setup({
        branches: ["main"],
        vars: VARS,
        files: new Set(["main:force-app/main/default/classes/SfToolsE2eHello.cls"]),
    });
    assert.equal(await runProjectVerify([], s.box, s.deps, s.ask), 1);
    assert.match(s.err.join("\n"), /同名のファイルが、すでにあります（main:/);
});

test("止める: 環境の NG・マージの失敗（残った段階の案内）・中断・オーナー違い・Actions・未対応のオプション", async () => {
    let s = setup({ branches: ["main"], vars: VARS, files: new Set() });
    s.files.set("sf-tools/logs/push.log", "ghp_abcdefghijklmnopqrstuvwxyz0123456789\n");
    assert.equal(await runProjectVerify(["--no-metasync"], s.box, s.deps, s.ask), 1);
    assert.match(s.err.join("\n"), /環境の確認で、NG があります/);
    assert.equal(s.created.length, 0);

    s = setup({ branches: ["main"], vars: VARS, files: new Set(), mergeFails: true });
    assert.equal(await runProjectVerify(["--no-metasync"], s.box, s.deps, s.ask), 1);
    assert.match(s.err.join("\n"), /\[NG\] リリース（main）: PR をマージした/);
    assert.match(s.err.join("\n"), /レビュー承認を必須にしていると/);
    assert.match(s.err.join("\n"), /検証を、途中で止めました/);

    // 1 つ目は始めの確認、2 つ目は実行の確認
    for (const [answers, code] of [
        [["no"], 1],
        [["need"], 20],
        [["yes", "no"], 1],
        [["yes", "need"], 20],
    ] as [(Answer | "need")[], number][]) {
        s = setup({ branches: ["main"], vars: VARS, files: new Set() }, answers);
        assert.equal(await runProjectVerify([], s.box, s.deps, s.ask), code);
        assert.equal(s.created.length, 0);
    }
    // sft project create のメニューから（warned）: 警告は出し済みなので、実行の確認だけ
    s = setup({ branches: ["main"], vars: VARS, files: new Set() }, ["yes"]);
    assert.equal(await runProjectVerify(["--no-metasync"], s.box, { ...s.deps, warned: true }, s.ask), 0);
    assert.doesNotMatch(s.err.join("\n"), /このコマンドは管理者専用です/);
    s = setup({ branches: ["main"], vars: VARS, files: new Set() }, []);
    assert.equal(await runProjectVerify(["--no-metasync"], s.box, { ...s.deps, confirmed: true }, s.ask), 0);

    s = setup({ branches: ["main"], vars: VARS, files: new Set(), user: "someone" });
    assert.equal(await runProjectVerify([], s.box, s.deps, s.ask), 1);
    s = setup({ branches: ["main"], vars: VARS, files: new Set() }, [], { GITHUB_ACTIONS: "true" });
    assert.equal(await runProjectVerify([], s.box, s.deps, s.ask), 1);
    assert.equal(await runProjectVerify(["--validate-only"], s.box, s.deps, s.ask), 1);
    assert.equal(await runProjectVerify(["--components", "--validate-only", "--cleanup"], s.box, s.deps, s.ask), 1);
    assert.equal(await runProjectVerify(["--with-objects"], s.box, s.deps, s.ask), 1);
    assert.match(s.err.join("\n"), /--with-objects は、--components と一緒に/);
    assert.equal(await runProjectVerify([], withOrigin(s.box, "https://github.com/acme/x.git"), s.deps, s.ask), 1);
    s = setup({ branches: ["dev"], vars: VARS, files: new Set() });
    assert.equal(await runProjectVerify([], s.box, s.deps, s.ask), 1);
    assert.match(s.err.join("\n"), /ブランチ main が見つかりません/);
});

const VARS3 = { ...VARS, SF_ORG_KIND_DEV: "developer", SF_USERNAME_DEV: "d@x" };

test("--components: develop だけ。--with-objects は削除を 2 段階に。--validate-only はマージせずに閉じる。labels の扱い", async () => {
    let s = setup({ branches: ["main", "staging", "develop"], vars: VARS3, files: new Set() });
    assert.equal(await runProjectVerify(["--components", "--with-objects", "--no-metasync"], s.box, s.deps, s.ask), 0);
    assert.deepEqual(
        [...s.prs.values()].map((p) => `${p.branch}→${p.base}`),
        ["verify-comp-090507→develop", "verify-comp-delete-090507→develop", "verify-comp-delete2-090507→develop"],
    );
    assert.deepEqual(s.deleted, ["verify-comp-090507", "verify-comp-delete-090507", "verify-comp-delete2-090507"]);
    assert.match(s.err.join("\n"), /\[OK\] 削除・項目とオブジェクト（develop）: 削除を、組織に反映した/);
    const dep = s.calls.find(
        (c) => c.args.join(" ").includes("verify-comp-090507/deploy-target.txt") && c.args.includes("PUT"),
    );
    assert.ok(dep?.args.some((x) => x.startsWith("content=")));

    s = setup({ branches: ["main", "staging", "develop"], vars: VARS3, files: new Set() });
    assert.equal(await runProjectVerify(["--components", "--validate-only", "--no-metasync"], s.box, s.deps, s.ask), 0);
    assert.equal(s.prs.size, 1);
    assert.deepEqual(s.closed, ["1"]);
    assert.equal(
        s.calls.some((c) => c.args[0] === "pr" && c.args[1] === "merge"),
        false,
    );
    assert.deepEqual(s.deleted, ["verify-comp-090507"]);
    assert.match(s.err.join("\n"), /検証（dry-run）が、develop の組織に対して通りました/);

    s = setup({
        branches: ["main", "staging", "develop"],
        vars: VARS3,
        files: new Set(["develop:force-app/main/default/labels/CustomLabels.labels-meta.xml"]),
        labels: "<fullName>A</fullName>\n<fullName>B</fullName>\n",
    });
    assert.equal(await runProjectVerify(["--components", "--plan"], s.box, s.deps, s.ask), 0);
    assert.match(s.err.join("\n"), /CustomLabels は、サンプルに含めません/);
    assert.doesNotMatch(s.err.join("\n"), /表示ラベル/);

    s = setup({ branches: ["main", "staging"], vars: VARS, files: new Set() });
    assert.equal(await runProjectVerify(["--components"], s.box, s.deps, s.ask), 1);
    assert.match(s.err.join("\n"), /develop の組織がある構成/);
});

test("サンプル: 段階ごとのパス・削除対象・labels のファイルの判定", async () => {
    const { labelsFileIsOurs, sampleSet } = await import("../../../src/core/project/verify-samples.ts");
    const all = sampleSet({ objects: true, flow: true, labels: true });
    assert.equal(all.paths("all").length, 21);
    assert.deepEqual(
        all.paths("stage2").map((p) => p.split("/").pop()),
        ["SfToolsE2eHello__c.object-meta.xml", "Note__c.field-meta.xml"],
    );
    assert.match(
        all.removeTarget("stage2"),
        /CustomField:SfToolsE2eHello__c.Note__c\nCustomObject:SfToolsE2eHello__c\n$/,
    );
    assert.doesNotMatch(all.removeTarget("stage1"), /Flow|Layout/);
    const min = sampleSet({ objects: false, flow: false, labels: false });
    assert.equal(min.paths("stage2").length, 0);
    assert.doesNotMatch(min.deployTarget(), /trigger|flow|CustomLabel/);
    for (const p of all.paths("all")) assert.notEqual(all.content(p), null, p);
    assert.equal(labelsFileIsOurs("<fullName>SfToolsE2eHello</fullName>"), true);
    assert.equal(labelsFileIsOurs("<fullName>SfToolsE2eHello</fullName>\n<fullName>X</fullName>"), false);
});

test("確認で探すステップ名は、ワークフローの雛形にある", () => {
    const wf = readFileSync(new URL("../../../templates/.github/workflows/wf-release.yml", import.meta.url), "utf8");
    for (const step of [LOGIN_STEP, INSTALL_STEP]) assert.ok(wf.includes(`name: ${step}`), step);
});
