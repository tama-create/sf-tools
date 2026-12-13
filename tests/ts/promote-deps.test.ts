// src/io/promote-deps.ts のテスト（前のリリースのコミットの部品の保存。偽物のファイルで）
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairsCachePath, readPairsCache, writePairsCache } from "../../src/io/promote-deps.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

const OID = "b".repeat(40);

test("保存: 書いた部品を、同じコミット・ブランチで読める。ブランチ名の / は、ファイル名に使える形にする", () => {
    const t = fakeToolbox(() => ({ code: 0, stdout: "", stderr: "", output: "", timedOut: false, aborted: false }));
    assert.equal(readPairsCache(t.box, OID, "feat/x"), null);
    writePairsCache(t.box, OID, "feat/x", ["ApexClass:A", "ApexClass:B"]);
    assert.deepEqual(readPairsCache(t.box, OID, "feat/x"), ["ApexClass:A", "ApexClass:B"]);
    assert.equal(pairsCachePath(OID, "feat/x"), `sf-tools/logs/promote-cache/${OID}-feat%2Fx.json`);
    // 別のコミット・別のブランチは、読めない
    assert.equal(readPairsCache(t.box, "c".repeat(40), "feat/x"), null);
    assert.equal(readPairsCache(t.box, OID, "feat"), null);
});

test("保存: 壊れている・形が違う・空・コミットやブランチが合わないものは、ないものとして扱う", () => {
    const t = fakeToolbox(() => ({ code: 0, stdout: "", stderr: "", output: "", timedOut: false, aborted: false }));
    const path = pairsCachePath(OID, "feat");
    const bad = [
        "壊れた",
        "[]",
        JSON.stringify({ v: 2, oid: OID, branch: "feat", pairs: ["ApexClass:A"] }),
        JSON.stringify({ v: 1, oid: "c".repeat(40), branch: "feat", pairs: ["ApexClass:A"] }),
        JSON.stringify({ v: 1, oid: OID, branch: "other", pairs: ["ApexClass:A"] }),
        JSON.stringify({ v: 1, oid: OID, branch: "feat", pairs: [] }),
        JSON.stringify({ v: 1, oid: OID, branch: "feat", pairs: [1] }),
    ];
    for (const text of bad) {
        t.files.set(path, text);
        assert.equal(readPairsCache(t.box, OID, "feat"), null, text);
    }
});

test("本物の部品: GitHub Actions の上では、保存があっても読まない（PR の作者が置いた偽の保存で、R2 を素通りさせない）", async () => {
    const { realPromoteDeps } = await import("../../src/io/promote-deps.ts");
    const idle = () => ({ code: 0, stdout: "", stderr: "", output: "", timedOut: false, aborted: false });
    const actionsEnv = {
        GITHUB_ACTIONS: "true",
        GITHUB_RUN_ID: "123",
        GITHUB_REPOSITORY: "o/force-x",
        GITHUB_WORKFLOW: "wf-release",
        RUNNER_OS: "Linux",
    };
    const onActions = fakeToolbox(idle, [], actionsEnv);
    writePairsCache(onActions.box, OID, "feat", ["ApexClass:A"]);
    assert.deepEqual(readPairsCache(onActions.box, OID, "feat"), ["ApexClass:A"]); // 保存そのものは読める形
    assert.equal(realPromoteDeps(onActions.box).cachedPairs?.(OID, "feat"), null);

    const local = fakeToolbox(idle);
    writePairsCache(local.box, OID, "feat", ["ApexClass:A"]);
    assert.deepEqual(realPromoteDeps(local.box).cachedPairs?.(OID, "feat"), ["ApexClass:A"]);
});
