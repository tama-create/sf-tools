// src/core/daily/release.ts のテスト（偽物の sf で、安全ガード・マニフェスト・削除の整理・デプロイの引数を確かめる）
import assert from "node:assert/strict";
import { test } from "node:test";
import { runRelease } from "../../../src/core/daily/release.ts";
import { askYesNo } from "../../../src/ui/confirm.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const REAL = {
    GITHUB_ACTIONS: "true",
    GITHUB_RUN_ID: "1",
    GITHUB_REPOSITORY: "o/force-a",
    GITHUB_WORKFLOW: "wf",
    RUNNER_OS: "Linux",
};
const ORG = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
        status: 0,
        result: {
            records: [
                {
                    Id: "00D000000000001",
                    Name: "O",
                    IsSandbox: true,
                    OrganizationType: "Developer Edition",
                    TrialExpirationDate: null,
                    ...over,
                },
            ],
        },
    });
const xml = (type: string, members: string[]) =>
    `<Package>\n    <types>\n${members.map((m) => `        <members>${m}</members>`).join("\n")}\n        <name>${type}</name>\n    </types>\n    <version>64.0</version>\n</Package>\n`;

type Setup = {
    env?: Record<string, string>;
    org?: string;
    orgInfo?: string;
    keys?: string[];
    files?: Record<string, string>;
    /** sf project generate manifest が書くメンバー: 名前に含まれる files / members ごと */
    deployMembers?: string[];
    removeMembers?: string[];
    /** 組織にある ApexClass */
    inOrg?: string[];
    deployFails?: boolean;
    /** 今のブランチ */
    current?: string;
};

const DIR = "sf-tools/release/feat";
const BASE_FILES = { "sf-tools/release/branch_name.txt": "feat\n" };

function setup(s: Setup) {
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args.join(" ");
            if (c.command === "git") return result({ stdout: `${s.current ?? "feat"}\n` });
            if (a === "--version") return result({ stdout: "@salesforce/cli/2" });
            if (a.startsWith("data query")) return result({ stdout: s.orgInfo ?? ORG() });
            if (a.startsWith("project generate manifest")) {
                const name = c.args[c.args.indexOf("--name") + 1] as string;
                const out = c.args[c.args.indexOf("--output-dir") + 1] as string;
                const members = name.startsWith("destructive")
                    ? (s.removeMembers ?? ["Gone"])
                    : (s.deployMembers ?? ["A"]);
                t.files.set(`${out}/${name}`, xml("ApexClass", members));
                return result();
            }
            if (a.startsWith("org list metadata"))
                return result({
                    stdout: JSON.stringify({ status: 0, result: (s.inOrg ?? []).map((n) => ({ fullName: n })) }),
                });
            if (a.startsWith("project deploy start"))
                return s.deployFails ? result({ code: 1, stderr: "deploy failed" }) : result({ stdout: "deployed" });
            if (a.startsWith("org open")) return result();
            return result({ code: 1, stderr: `想定外: sf ${a}` });
        },
        s.keys ?? [],
        { SF_TARGET_ORG: s.org ?? "mine", ...(s.env ?? {}) },
    );
    for (const [k, v] of Object.entries({ ...BASE_FILES, ...(s.files ?? {}) })) t.files.set(k, v);
    const deps = { loadCapability: () => null, confirm: (q: string) => askYesNo(t.box.input, q) };
    return { ...t, deps, deployCall: () => t.calls.find((c) => c.args[0] === "project" && c.args[1] === "deploy") };
}

const TARGETS = { [`${DIR}/deploy-target.txt`]: "[members]\nApexClass:A\n", [`${DIR}/remove-target.txt`]: "# なし\n" };
const WITH_REMOVE = {
    [`${DIR}/deploy-target.txt`]: "[members]\nApexClass:A\n",
    [`${DIR}/remove-target.txt`]: "[members]\nApexClass:Gone\n",
};

async function go(s: Setup, args: string[] = ["-n"]) {
    const x = setup(s);
    const code = await runRelease(args, x.box, x.deps);
    return { code, ...x, deploy: x.deployCall()?.args.join(" ") ?? null, text: [...x.out, ...x.err].join("\n") };
}

test("検証: 既定は --dry-run。確認は出ない。ブラウザは -n で開かない", async () => {
    const r = await go({ files: TARGETS });
    assert.equal(r.code, 0);
    assert.match(r.deploy ?? "", /--target-org mine --manifest sf-tools\/release\/feat\/package\.xml/);
    assert.match(r.deploy ?? "", /--dry-run/);
    assert.ok(!r.calls.some((c) => c.args[0] === "org" && c.args[1] === "open"));
    assert.deepEqual(r.prompts, []);
});

test("保護: 予約名・本番・種類を確認できない組織は、ローカルから実行できない（検証でも）", async () => {
    for (const org of ["prod", "staging", "develop", "main"]) {
        const r = await go({ files: TARGETS, org });
        assert.equal(r.code, 1, org);
        assert.equal(r.deploy, null);
    }
    const prod = await go({
        files: TARGETS,
        orgInfo: ORG({ IsSandbox: false, OrganizationType: "Enterprise Edition" }),
    });
    assert.equal(prod.code, 1);
    assert.match(prod.text, /本番組織のため/);
    assert.equal(prod.deploy, null);
    const unknown = await go({ files: TARGETS, orgInfo: "garbage" });
    assert.equal(unknown.code, 1);
    assert.match(unknown.text, /組織の種類を確認できない/);
});

test("保護: GITHUB_ACTIONS=true だけでは外れない。本物の Actions なら、予約名でもよい（確認も出ない）", async () => {
    assert.equal((await go({ files: TARGETS, org: "develop", env: { GITHUB_ACTIONS: "true" } })).code, 1);
    const r = await go({ files: TARGETS, org: "develop", env: REAL }, ["-r", "-n"]);
    assert.equal(r.code, 0);
    assert.doesNotMatch(r.deploy ?? "", /--dry-run/);
    assert.deepEqual(r.prompts, []);
});

test("リリース -r: 確認が出る。N・q・入力なしは中断・Y で実行（--dry-run なし）・呼び出し元が確認済みなら省略（環境変数では省けない）", async () => {
    for (const key of ["n", "q"]) {
        const r = await go({ files: TARGETS, keys: [key] }, ["-r", "-n"]);
        assert.equal(r.code, 1, key);
        assert.equal(r.deploy, null);
    }
    assert.equal((await go({ files: TARGETS, keys: [] }, ["-r", "-n"])).code, 1);
    const yes = await go({ files: TARGETS, keys: ["y"] }, ["-r", "-n"]);
    assert.equal(yes.code, 0);
    assert.equal(yes.prompts.length, 1);
    assert.doesNotMatch(yes.deploy ?? "", /--dry-run/);
    const x = setup({ files: TARGETS });
    assert.equal(await runRelease(["-r", "-n"], x.box, x.deps, true), 0);
    assert.deepEqual(x.prompts, []);
    const env = await go({ files: TARGETS, env: { SF_TOOLS_AI: "1", SF_DEPLOY_CONFIRMED: "1" } }, ["-r", "-n"]);
    assert.equal(env.code, 20);
    assert.equal(env.deploy, null);
});

test("リリース -r: 確認の前に削除するものを表示する。branch_name.txt が今のブランチと違えば中断", async () => {
    const shown = await go({ files: WITH_REMOVE, keys: ["n"] }, ["-r", "-n"]);
    assert.match(shown.text, /組織から削除するもの[\s\S]*ApexClass:Gone/);
    const other = await go({ files: TARGETS, keys: ["y"], current: "other" }, ["-r", "-n"]);
    assert.equal(other.code, 1);
    assert.equal(other.deploy, null);
    assert.deepEqual(other.prompts, []);
});

test("リリース -r: AI 操作では、聞かずに 20（確認待ち）で止まる", async () => {
    const r = await go({ files: TARGETS, env: { SF_TOOLS_AI: "1" } }, ["-r", "-n"]);
    assert.equal(r.code, 20);
    assert.equal(r.deploy, null);
    assert.deepEqual(r.prompts, []);
});

test("引数: 不明・-t の値がない・- で始まる値は、中断", async () => {
    for (const args of [["--zzz"], ["zzz"], ["-t"], ["-t", "-n"]])
        assert.equal((await go({ files: TARGETS }, args)).code, 1, args.join(" "));
    assert.equal(
        (await go({ files: TARGETS, org: "" }, ["-t", "other", "-n"])).deploy?.includes("--target-org other"),
        true,
    );
});

test("対象リスト: ブランチ情報がない・ターゲットファイルがない・構文エラーは、中断", async () => {
    const noBranch = setup({});
    noBranch.files.delete("sf-tools/release/branch_name.txt");
    assert.equal(await runRelease(["-n"], noBranch.box, noBranch.deps), 1);
    assert.equal((await go({ files: { [`${DIR}/deploy-target.txt`]: "x\n" } })).code, 1);
    const bad = await go({
        files: { [`${DIR}/deploy-target.txt`]: "[members]\nbroken\n", [`${DIR}/remove-target.txt`]: "" },
    });
    assert.equal(bad.code, 1);
    assert.equal(bad.deploy, null);
});

test("対象が 1 件もなければ、何もせず 0", async () => {
    const r = await go({ files: { [`${DIR}/deploy-target.txt`]: "# c\n", [`${DIR}/remove-target.txt`]: "" } });
    assert.equal(r.code, 0);
    assert.equal(r.deploy, null);
    assert.match(r.text, /デプロイ対象なし/);
});

test("削除: 組織にないものは外す。組織にあるものは残して --pre-destructive-changes を付ける", async () => {
    const gone = await go({ files: WITH_REMOVE, removeMembers: ["Gone", "Here"], inOrg: ["HERE"] });
    assert.equal(gone.code, 0);
    assert.match(gone.deploy ?? "", /--pre-destructive-changes sf-tools\/release\/feat\/destructiveChanges\.xml/);
    assert.ok(!gone.files.get(`${DIR}/destructiveChanges.xml`)?.includes("Gone"));
    assert.match(gone.text, /削除の対象から外しました.*1 件/);
    // 消すものの名前は、確認の表示が出ない（Actions の）実行でも、ログに残る。外したものは、含めない
    assert.match(gone.text, /削除するもの: ApexClass:Here/);
    assert.doesNotMatch(gone.text, /削除するもの: ApexClass:Gone/);
});

test("削除: すべて組織にないなら、削除なしで続ける。反映するものもなければ、デプロイせず 0", async () => {
    const some = await go({ files: WITH_REMOVE, inOrg: [] });
    assert.equal(some.code, 0);
    assert.doesNotMatch(some.deploy ?? "", /pre-destructive/);
    assert.equal(some.files.has(`${DIR}/destructiveChanges.xml`), false);
    const only = await go({
        files: { [`${DIR}/deploy-target.txt`]: "", [`${DIR}/remove-target.txt`]: "[members]\nApexClass:Gone\n" },
        inOrg: [],
    });
    assert.equal(only.code, 0);
    assert.equal(only.deploy, null);
});

test("削除: @ignore-missing があれば、組織に問い合わせず、--ignore-warnings を付ける", async () => {
    const r = await go({
        files: { ...WITH_REMOVE, [`${DIR}/remove-target.txt`]: "# @ignore-missing\n[members]\nApexClass:Gone\n" },
    });
    assert.equal(r.code, 0);
    assert.match(r.deploy ?? "", /--ignore-warnings/);
    assert.match(r.deploy ?? "", /--pre-destructive-changes/);
    assert.ok(!r.calls.some((c) => c.args.join(" ").startsWith("org list metadata")));
});

test("削除: 一覧が取れない種類は、外さずに残す", async () => {
    const x = setup({ files: WITH_REMOVE });
    const orig = x.box.run;
    x.box.run = async (command, args, options) =>
        args.join(" ").startsWith("org list metadata") ? result({ code: 1 }) : orig(command, args, options);
    assert.equal(await runRelease(["-n"], x.box, x.deps), 0);
    assert.match(x.deployCall()?.args.join(" ") ?? "", /--pre-destructive-changes/);
});

test("反映と削除の重なりは、中断する", async () => {
    const r = await go({ files: WITH_REMOVE, deployMembers: ["Same"], removeMembers: ["Same"], inOrg: ["Same"] });
    assert.equal(r.code, 1);
    assert.equal(r.deploy, null);
    assert.match(r.text, /ApexClass:Same/);
});

test("テストクラス: @isTest の .cls があれば RunSpecifiedTests・--tests をクラスごとに付ける", async () => {
    const cls = "force-app/main/default/classes";
    const r = await go({
        files: {
            [`${DIR}/deploy-target.txt`]: `${cls}/AT.cls\n${cls}/B.cls\n`,
            [`${DIR}/remove-target.txt`]: "",
            [`${cls}/AT.cls`]: "@IsTest class AT {}",
            [`${cls}/B.cls`]: "public class B {}",
            [`${cls}/BTest.cls`]: "x",
        },
        deployMembers: ["AT", "B"],
    });
    assert.equal(r.code, 0);
    assert.match(r.deploy ?? "", /--test-level RunSpecifiedTests --tests AT --dry-run/);
});

test("デプロイの失敗は 1。ブラウザは既定で開く（5 秒待つ）", async () => {
    const fail = await go({ files: TARGETS, deployFails: true });
    assert.equal(fail.code, 1);
    const open = await go({ files: TARGETS }, []);
    assert.equal(open.code, 0);
    assert.ok(
        open.calls.some((c) =>
            c.args.join(" ").startsWith("org open --target-org mine --path lightning/setup/DeployStatus/home"),
        ),
    );
});

test("-j: sf の呼び出しに --json を付ける", async () => {
    const r = await go({ files: TARGETS }, ["-n", "-j"]);
    assert.match(r.deploy ?? "", /--json/);
    assert.ok(
        r.calls
            .filter((c) => c.args[0] === "project" && c.args[1] === "generate")
            .every((c) => c.args.includes("--json")),
    );
});
