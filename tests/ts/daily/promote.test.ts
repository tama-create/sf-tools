// src/core/daily/promote.ts のテスト（doc/design/one-way-promotion-design.md 3.2 の規則と、シェル版の sf-promote-check.sh の判定）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    type CommitStatus,
    checkMarkRun,
    envBranches,
    missingParts,
    nextTier,
    pairsAll,
    prevTier,
    promoteJson,
    selectMarkStatus,
} from "../../../src/core/daily/promote.ts";

const REPO = "My-Org/force-acme";
const SHA = "a".repeat(40);
const RUN_URL = "https://github.com/my-org/force-acme/actions/runs/123";

function status(over: Partial<CommitStatus> = {}): CommitStatus {
    return {
        context: "sf-tools/released-develop",
        createdAt: "2026-12-01T00:00:00Z",
        state: "success",
        creator: "github-actions[bot]",
        targetUrl: RUN_URL,
        ...over,
    };
}

test("印: 一番新しい状態だけを見る。成功でなければ、印なし（API の並びには頼らない）", () => {
    const old = status({ createdAt: "2026-12-01T00:00:00Z" });
    const newer = status({ createdAt: "2026-12-02T00:00:00Z", state: "failure" });
    assert.deepEqual(selectMarkStatus([newer, old], REPO, SHA, "develop"), { kind: "none" });
    assert.deepEqual(selectMarkStatus([old, newer], REPO, SHA, "develop"), { kind: "none" });
    assert.deepEqual(selectMarkStatus([], REPO, SHA, "develop"), { kind: "none" });
    assert.deepEqual(selectMarkStatus([status({ context: "sf-tools/released-staging" })], REPO, SHA, "develop"), {
        kind: "none",
    });
    assert.deepEqual(selectMarkStatus([status()], REPO, SHA, "develop"), { kind: "check", runId: "123" });
});

test("印: 人が付けたもの・ほかのリポジトリの実行・壊れた URL は信じない", () => {
    const human = selectMarkStatus([status({ creator: "someone" })], REPO, SHA, "develop");
    assert.equal(human.kind, "none");
    assert.match((human as { warning?: string }).warning ?? "", /someone/);
    const other = selectMarkStatus(
        [status({ targetUrl: "https://github.com/evil/force-acme/actions/runs/9" })],
        REPO,
        SHA,
        "develop",
    );
    assert.equal(other.kind, "none");
    assert.equal(
        selectMarkStatus([status({ targetUrl: "https://example.com/x" })], REPO, SHA, "develop").kind,
        "unknown",
    );
});

test("印の実行: wf-release の pull_request の成功した実行で、そのコミットのときだけ", () => {
    const good = {
        repository: "my-org/FORCE-acme",
        path: ".github/workflows/wf-release.yml",
        event: "pull_request",
        conclusion: "success",
        headSha: SHA,
    };
    assert.deepEqual(checkMarkRun(good, REPO, SHA, "develop"), { trusted: true });
    for (const bad of [
        { ...good, repository: "x/y" },
        { ...good, path: ".github/workflows/other.yml" },
        { ...good, event: "push" },
        { ...good, conclusion: "failure" },
        { ...good, headSha: "b".repeat(40) },
    ]) {
        assert.equal(checkMarkRun(bad, REPO, SHA, "develop").trusted, false);
    }
});

test("部品: 1 行に詰まった形も複数行も読む。* も含む。空は除く", () => {
    const oneLine =
        "<Package><types><members>A</members><members> B </members><name>ApexClass</name></types><types><members>*</members><name>LWC</name></types></Package>";
    assert.deepEqual(pairsAll(oneLine), ["ApexClass:A", "ApexClass:B", "LWC:*"]);
    const multi =
        "<types>\n  <members>X</members>\n  <name>T</name>\n</types>\n<types><members></members><name>E</name></types>";
    assert.deepEqual(pairsAll(multi), ["T:X"]);
    assert.deepEqual(pairsAll(""), []);
});

test("積み重ね R2: 前のリリースの部品が今回にないものを返す。同じ種類の * は含むとみなす", () => {
    assert.deepEqual(missingParts(["ApexClass:A", "ApexClass:B", "LWC:x"], ["ApexClass:A", "LWC:*"]), ["ApexClass:B"]);
    assert.deepEqual(missingParts(["ApexClass:A"], ["ApexClass:*"]), []);
    assert.deepEqual(missingParts([], ["ApexClass:A"]), []);
});

test("段階の 1 つ前・環境ブランチ", () => {
    const up = ["develop", "staging", "main"];
    assert.equal(prevTier(up, "develop"), null);
    assert.equal(prevTier(up, "staging"), "develop");
    assert.equal(prevTier(up, "main"), "staging");
    assert.equal(prevTier(up, "feature"), null);
    assert.deepEqual(envBranches("# c\nmain\r\n  staging \n\n"), ["main", "staging"]);
});

test("次に出してよい段階: 印のない最初の段階。飛ばした印は判断できない", () => {
    const up = ["develop", "staging", "main"];
    assert.deepEqual(nextTier(up, [false, false, false], "aaaaaaa"), { ok: true, next: "develop" });
    assert.deepEqual(nextTier(up, [true, false, false], "aaaaaaa"), { ok: true, next: "staging" });
    assert.deepEqual(nextTier(up, [true, true, true], "aaaaaaa"), { ok: true, next: "none" });
    const bad = nextTier(up, [false, true, false], "aaaaaaa");
    assert.equal(bad.ok, false);
    assert.deepEqual(nextTier(["main"], [false], "aaaaaaa"), { ok: true, next: "main" });
});

test("JSON: キーの名前と並びは、シェル版と同じ", () => {
    const json = promoteJson({
        mode: "pr",
        ok: false,
        skipped: false,
        branch: "b",
        head: "h",
        target: "staging",
        nextTier: "",
        prOpen: "",
        tiers: ["develop", "staging", "main"],
        violations: [{ rule: "R1", detail: "x" }],
        error: "",
    });
    assert.equal(
        json,
        '{"mode":"pr","ok":false,"skipped":false,"branch":"b","head":"h","target":"staging","next_tier":"","pr_open":"","tiers":["develop","staging","main"],"violations":[{"rule":"R1","detail":"x"}],"error":""}',
    );
});

test("版・ワークフローのパス: package.json・ロックファイル・.github/workflows/ だけ（config は含めない）", async () => {
    const { isToolingPath } = await import("../../../src/core/daily/promote.ts");
    for (const p of ["sf-tools/package.json", "sf-tools/package-lock.json", ".github/workflows/wf-validate.yml"])
        assert.equal(isToolingPath(p), true, p);
    for (const p of ["sf-tools/config/branches.txt", "package.json", "force-app/x.cls", ".github/dependabot.yml", ""])
        assert.equal(isToolingPath(p), false, p);
});
