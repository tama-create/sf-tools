// tests/e2e/remote.ts のテスト（外のコマンドは偽物。一覧の絞り込み・再試行・削除の安全ガード・削除用のマニフェスト）
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunResult } from "../../src/core/shared/toolbox.ts";
import { E2E_ADMIN_ALIAS } from "../e2e/guards.ts";
import {
    apexCount,
    apexDestructiveXml,
    currentAlias,
    deleteApex,
    deleteEca,
    deleteRepo,
    deployHello,
    ecaDestructiveXml,
    jsonValues,
    listTargetApex,
    listTargetEcas,
    listTargetRepos,
    type RemoteCtx,
} from "../e2e/remote.ts";

const ok = (stdout: string): RunResult => ({
    code: 0,
    stdout,
    stderr: "",
    output: stdout,
    timedOut: false,
    aborted: false,
});
const fail = (): RunResult => ({ code: 1, stdout: "", stderr: "x", output: "x", timedOut: false, aborted: false });

function world(responses: ((cmd: string, args: readonly string[]) => RunResult)[], opts: Partial<RemoteCtx> = {}) {
    const calls: { cmd: string; args: readonly string[]; cwd?: string }[] = [];
    const files = new Map<string, string>();
    const removed: string[] = [];
    const sleeps: number[] = [];
    let i = 0;
    const ctx: RemoteCtx = {
        run: async (cmd, args, options) => {
            calls.push({ cmd, args, ...(options?.cwd === undefined ? {} : { cwd: options.cwd }) });
            const r = responses[Math.min(i++, responses.length - 1)];
            return (r ?? (() => ok("")))(cmd, args);
        },
        env: { E2E_OWNER: "my-org" },
        guardOk: true,
        sleep: async (ms) => void sleeps.push(ms),
        makeTempDir: () => "T/e2e-eca-del.abC123",
        writeFile: (p, t) => void files.set(p, t),
        removeDir: (p) => void removed.push(p),
        ...opts,
    };
    return { ctx, calls, files, removed, sleeps };
}

test("リポジトリの一覧: 対象の形の名前だけ（CR を除く）。失敗は再試行し、続けば null（対象なしとは区別する）", async () => {
    const w = world([
        () => ok("force-e2e-20261206-123456\r\nforce-test-ts\nforce-e2e-bad\nforce-e2e-20261207-000001\n"),
    ]);
    assert.deepEqual(await listTargetRepos(w.ctx), ["force-e2e-20261206-123456", "force-e2e-20261207-000001"]);
    assert.deepEqual(w.calls[0]?.args.slice(0, 3), ["repo", "list", "my-org"]);
    const retry = world([fail, fail, () => ok("force-e2e-20261206-123456\n")], { retryWaitMs: 7 });
    assert.deepEqual(await listTargetRepos(retry.ctx), ["force-e2e-20261206-123456"]);
    assert.deepEqual(retry.sleeps, [7, 7]);
    const down = world([fail]);
    assert.equal(await listTargetRepos(down.ctx), null);
    assert.equal(down.calls.length, 3);
    assert.deepEqual(await listTargetRepos(world([() => ok("")]).ctx), []); // 成功して 0 件は、空の一覧
});

test("リポジトリの削除: 対象の形だけ。形が違えば、コマンドを動かさずに例外。失敗も例外", async () => {
    const w = world([() => ok("")]);
    await deleteRepo(w.ctx, "force-e2e-20261206-123456");
    assert.deepEqual(w.calls[0]?.args, ["repo", "delete", "my-org/force-e2e-20261206-123456", "--yes"]);
    await assert.rejects(deleteRepo(w.ctx, "force-test-ts"), /削除対象外/);
    await assert.rejects(deleteRepo(w.ctx, "force-e2e-20261206-123456/../x"), /削除対象外/);
    assert.equal(w.calls.length, 1);
    await assert.rejects(deleteRepo(world([fail]).ctx, "force-e2e-20261206-123456"), /削除に失敗/);
});

test("ガードを通っていなければ、一覧も削除も動かない", async () => {
    const w = world([() => ok("")], { guardOk: false });
    await assert.rejects(listTargetRepos(w.ctx), /ガードを通っていない/);
    await assert.rejects(deleteRepo(w.ctx, "force-e2e-20261206-123456"), /ガードを通っていない/);
    await assert.rejects(deleteEca(w.ctx, "SF_TOOLS_force_e2e_20261206_123456"), /ガードを通っていない/);
    await assert.rejects(deleteApex(w.ctx, ["SfToolsE2eHello"]), /ガードを通っていない/);
    assert.equal(w.calls.length, 0);
});

test("外部クライアントアプリ・Apex の一覧: json の値から、対象の形のものだけ。段階の組織で動く", async () => {
    const eca = world([
        () => ok('{"result":[{"fullName": "SF_TOOLS_force_e2e_20261206_123456"},{"fullName":"Other_App"}]}'),
    ]);
    eca.ctx.env = { ...eca.ctx.env, E2E_TIER: "staging" };
    assert.deepEqual(await listTargetEcas(eca.ctx), ["SF_TOOLS_force_e2e_20261206_123456"]);
    assert.ok(eca.calls[0]?.args.includes(`${E2E_ADMIN_ALIAS}-stg`));
    const apex = world([
        () =>
            ok('{"result":{"records":[{"Name": "SfToolsE2eHello"},{"Name":"SfToolsE2eHelloTest"},{"Name":"Other"}]}}'),
    ]);
    assert.deepEqual(await listTargetApex(apex.ctx, "SfToolsE2eHello", "SfToolsE2eHelloTest"), [
        "SfToolsE2eHello",
        "SfToolsE2eHelloTest",
    ]);
    assert.match(apex.calls[0]?.args.join(" ") ?? "", /WHERE Name IN \('SfToolsE2eHello','SfToolsE2eHelloTest'\)/);
    assert.equal(await listTargetEcas(world([fail]).ctx), null);
    assert.deepEqual(jsonValues('{"a": "1","a":"2"}', "a"), ["1", "2"]);
    assert.throws(() => currentAlias({ E2E_TIER: "prod" }), /E2E_TIER が不正/);
    assert.equal(currentAlias({}), E2E_ADMIN_ALIAS);
});

test("削除用のマニフェスト: 外部クライアントアプリは 5 つの構成要素・Apex は名前の並び", () => {
    const eca = ecaDestructiveXml("SF_TOOLS_force_e2e_20261206_123456");
    for (const t of [
        "ExternalClientApplication",
        "ExtlClntAppGlobalOauthSettings",
        "ExtlClntAppOauthSettings",
        "ExtlClntAppOauthConfigurablePolicies",
        "ExtlClntAppConfigurablePolicies",
    ])
        assert.ok(eca.includes(`<name>${t}</name>`), t);
    assert.ok(eca.includes("<members>SF_TOOLS_force_e2e_20261206_123456_glbloauth</members>"));
    const apex = apexDestructiveXml(["SfToolsE2eHello", "SfToolsE2eHelloTest"]);
    assert.ok(
        apex.includes("<members>SfToolsE2eHello</members>") && apex.includes("<members>SfToolsE2eHelloTest</members>"),
    );
    assert.ok(apex.includes("<name>ApexClass</name>"));
});

test("削除のデプロイ: 一時フォルダに一式を書いて sf を動かし、フォルダは必ず消す。対象外の名前は、何も動かさない", async () => {
    const w = world([() => ok("")]);
    assert.equal(await deleteEca(w.ctx, "SF_TOOLS_force_e2e_20261206_123456"), true);
    assert.equal(w.calls[0]?.cwd, "T/e2e-eca-del.abC123");
    assert.deepEqual(w.calls[0]?.args.slice(0, 6), [
        "project",
        "deploy",
        "start",
        "--manifest",
        "package.xml",
        "--post-destructive-changes",
    ]);
    assert.deepEqual([...w.files.keys()].map((k) => k.replace("T/e2e-eca-del.abC123/", "")).sort(), [
        "destructiveChanges.xml",
        "force-app/main/default/.gitkeep",
        "package.xml",
        "sfdx-project.json",
    ]);
    assert.deepEqual(w.removed, ["T/e2e-eca-del.abC123"]);
    const bad = world([fail]);
    assert.equal(await deleteApex(bad.ctx, ["SfToolsE2eHello"]), false); // sf が失敗しても、フォルダは消す
    assert.deepEqual(bad.removed, ["T/e2e-eca-del.abC123"]);
    const guard = world([() => ok("")]);
    await assert.rejects(deleteApex(guard.ctx, ["SfToolsE2eHello", "Account"]), /削除対象外/);
    await assert.rejects(deleteApex(guard.ctx, []), /指定されていません/);
    await assert.rejects(deleteEca(guard.ctx, "Other_App"), /削除対象外/);
    assert.equal(guard.calls.length, 0);
    assert.equal(guard.removed.length, 0);
});

test("Hello World のデプロイ: 許可された 2 つの名前だけ。マニフェストと本文を一時フォルダに書き、指定したテストだけを実行し、フォルダを消す", async () => {
    const w = world([() => ok("")], { env: { E2E_OWNER: "my-org", E2E_TIER: "staging" } });
    assert.equal(await deployHello(w.ctx), true);
    const args = w.calls[0]?.args ?? [];
    assert.deepEqual(args.slice(0, 5), ["project", "deploy", "start", "--metadata-dir", "."]);
    assert.equal(args[args.indexOf("--target-org") + 1], `${E2E_ADMIN_ALIAS}-stg`);
    assert.equal(args[args.indexOf("--tests") + 1], "SfToolsE2eHelloTest");
    assert.ok(args.includes("RunSpecifiedTests"));
    assert.equal(w.calls[0]?.cwd, "T/e2e-eca-del.abC123");
    assert.match(
        w.files.get("T/e2e-eca-del.abC123/package.xml") ?? "",
        /<members>SfToolsE2eHello<\/members>\s*<members>SfToolsE2eHelloTest<\/members>/,
    );
    assert.match(w.files.get("T/e2e-eca-del.abC123/classes/SfToolsE2eHello.cls") ?? "", /Hello, World!/);
    assert.ok(w.files.has("T/e2e-eca-del.abC123/classes/SfToolsE2eHelloTest.cls-meta.xml"));
    assert.deepEqual(w.removed, ["T/e2e-eca-del.abC123"]);
    assert.equal(await deployHello(world([fail]).ctx), false);
    await assert.rejects(deployHello(w.ctx, "Other", "SfToolsE2eHelloTest"), /デプロイ対象外/);
    await assert.rejects(deployHello(world([() => ok("")], { guardOk: false }).ctx), /ガードを通っていない/);
});

test("Apex クラスの件数: totalSize を読む。失敗は null で、理由（先頭 6 行・伏せ字）を警告に出す。対象外の名前は例外", async () => {
    assert.equal(await apexCount(world([() => ok('{"result": {"totalSize": 2}}')]).ctx, "SfToolsE2eHello"), 2);
    assert.equal(await apexCount(world([() => ok('{"result": {"totalSize": 0}}')]).ctx, "SfToolsE2eHello"), 0);
    assert.equal(await apexCount(world([() => ok("{}")]).ctx, "SfToolsE2eHello"), null);
    const logs: string[] = [];
    const bad = world(
        [() => ({ ...fail(), stdout: "l1\n\nl2\nl3\nl4\nl5\nl6\nl7", stderr: "force://X::tokenvalue@host" })],
        {
            log: (l, t) => void logs.push(`${l}:${t}`),
        },
    );
    assert.equal(await apexCount(bad.ctx, "SfToolsE2eHello"), null);
    assert.equal(logs.length, 1 + 6);
    assert.ok(!logs.join("\n").includes("l7"));
    await assert.rejects(apexCount(bad.ctx, "SomeOther"), /対象外/);
    const q = world([() => ok('{"result": {"totalSize": 1}}')], { env: { E2E_OWNER: "my-org", E2E_TIER: "develop" } });
    await apexCount(q.ctx, "SfToolsE2eHelloTest");
    assert.equal(q.calls[0]?.args[q.calls[0].args.indexOf("--target-org") + 1], `${E2E_ADMIN_ALIAS}-dev`);
});

test("削除のデプロイ: 一時フォルダを消せなくても（Windows のロック）、デプロイの成否は失わず、警告を出す", async () => {
    const warns: string[] = [];
    const w = world([() => ok("")], {
        removeDir: () => {
            throw new Error("EPERM, Permission denied");
        },
        log: (l, t) => void warns.push(`${l} ${t}`),
    });
    assert.equal(await deleteEca(w.ctx, "SF_TOOLS_force_e2e_20261206_123456"), true);
    assert.ok(warns.some((x) => x.includes("一時フォルダを消せませんでした") && x.includes("EPERM")));
    const ng = world([fail], {
        removeDir: () => {
            throw new Error("EPERM");
        },
    });
    assert.equal(
        await deleteEca(ng.ctx, "SF_TOOLS_force_e2e_20261206_123456"),
        false,
        "デプロイの失敗も、そのまま返る",
    );
});

test("Hello World の直接デプロイ: 一時フォルダを消せなくても（Windows のロック）、デプロイの成否は失わず、警告を出す", async () => {
    const warns: string[] = [];
    const w = world([() => ok("")], {
        removeDir: () => {
            throw new Error("EPERM, Permission denied");
        },
        log: (l, t) => void warns.push(`${l} ${t}`),
    });
    assert.equal(await deployHello(w.ctx), true);
    assert.ok(warns.some((x) => x.includes("一時フォルダを消せませんでした") && x.includes("EPERM")));
    const ng = world([fail], {
        removeDir: () => {
            throw new Error("EPERM");
        },
    });
    assert.equal(await deployHello(ng.ctx), false, "デプロイの失敗も、そのまま返る");
});
