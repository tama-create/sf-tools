// src/core/shared/gh-identity.ts のテスト（シェル版の test_gh_owner_candidates と同じ期待値）
import assert from "node:assert/strict";
import { test } from "node:test";
import { ghExistingProjects, ghOwnerCandidates } from "../../../src/core/shared/gh-identity.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

test("オーナーの候補: 組織 → 自分の順・重複は 1 つ（admin と member で、問い合わせが違う）", async () => {
    const t = fakeToolbox((c) => {
        const target = c.args[1];
        if (target === "user/memberships/orgs") return result({ stdout: "org-a\norg-b\n" });
        if (target === "user/orgs") return result({ stdout: "org-m\r\ntama\n" });
        return result({ stdout: "tama\n" });
    });
    assert.deepEqual(await ghOwnerCandidates(t.box, "admin"), ["org-a", "org-b", "tama"]);
    assert.deepEqual(await ghOwnerCandidates(t.box), ["org-m", "tama"]);
});

test("gh が使えない・失敗のときは、何も出さない", async () => {
    const fail = fakeToolbox(() => result({ code: 1, stderr: "not logged in" }));
    assert.deepEqual(await ghOwnerCandidates(fail.box, "admin"), []);
    assert.deepEqual(await ghExistingProjects(fail.box, "o"), []);
    const missing = fakeToolbox(() => {
        throw new Error("ENOENT");
    });
    assert.deepEqual(await ghOwnerCandidates(missing.box), []);
});

test("既存のプロジェクト: gh repo list の結果を、そのまま一覧にする", async () => {
    const t = fakeToolbox(() => result({ stdout: "acme\nbeta\n" }));
    assert.deepEqual(await ghExistingProjects(t.box, "org"), ["acme", "beta"]);
    assert.deepEqual(t.calls[0]?.args.slice(0, 5), ["repo", "list", "org", "--limit", "200"]);
});
