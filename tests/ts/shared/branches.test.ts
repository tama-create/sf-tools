// src/core/shared/branches.ts・identity.ts のテスト
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    branchList,
    isProtectedBranch,
    isReservedOrgAlias,
    requiredStatusCheckNames,
    requiredStatusCheckNamesFor,
    tierList,
} from "../../../src/core/shared/branches.ts";
import { normalizeProjectName, parseGithubRemote } from "../../../src/core/shared/identity.ts";

test("ブランチ一覧: コメント・空行・CR を除く。ファイルがない・空は main だけ（警告つき）", () => {
    assert.deepEqual(branchList("main\r\n# c\n  # c2\n\nstaging\n").branches, ["main", "staging"]);
    assert.equal(branchList("main\r\n").warnings.length, 0);
    for (const text of [null, "", "# だけ\n\n"]) {
        const r = branchList(text);
        assert.deepEqual(r.branches, ["main"]);
        assert.equal(r.warnings.length, 1);
    }
});

test("保護ブランチ: 固定の文字列として、行全体で比べる", () => {
    const list = ["main", "release.1", "-x"];
    assert.equal(isProtectedBranch("main", list), true);
    assert.equal(isProtectedBranch("Main", list), false);
    assert.equal(isProtectedBranch("releaseX1", list), false);
    assert.equal(isProtectedBranch("-x", list), true);
    assert.equal(isProtectedBranch("mai", list), false);
});

test("予約名: prod / staging / develop / main だけ（大文字小文字を区別する）", () => {
    for (const a of ["prod", "staging", "develop", "main"]) assert.equal(isReservedOrgAlias(a), true);
    for (const a of ["Prod", "dev", "my-org", ""]) assert.equal(isReservedOrgAlias(a), false);
});

test("必須チェックの名前", () => {
    assert.deepEqual(requiredStatusCheckNames(), ["デプロイ検証", "順序チェック"]);
});

test("必須チェックの名前（段階ごと）: develop は「デプロイ検証」だけ（順序チェックは develop への PR で動かない）。main / staging は 2 つ", () => {
    assert.deepEqual(requiredStatusCheckNamesFor("develop"), ["デプロイ検証"]);
    assert.deepEqual(requiredStatusCheckNamesFor("staging"), ["デプロイ検証", "順序チェック"]);
    assert.deepEqual(requiredStatusCheckNamesFor("main"), ["デプロイ検証", "順序チェック"]);
});

function tiers(text: string | null, strict = false): string {
    const r = tierList(text, { strict });
    return r.ok ? r.tiers.join(" ") : "NG";
}

test("段階: 決まった順・main は常に有効・develop は staging があるときだけ", () => {
    assert.equal(tiers("develop\nstaging\nmain\n"), "main staging develop");
    assert.equal(tiers("staging\n"), "main staging");
    assert.equal(tiers("main\nmain\n"), "main");
    assert.equal(tiers(" staging \r\n"), "main staging");
    assert.equal(tiers("main\ndevelop\n"), "main");
    assert.equal(tiers(null), "main");
    assert.equal(tiers(""), "main");
});

test("段階: 警告（段階でない行・staging のない develop・空）", () => {
    const w = (t: string | null) => {
        const r = tierList(t);
        return r.ok ? r.warnings.length : -1;
    };
    assert.equal(w("main\nfeature\n"), 1);
    assert.equal(w("main\ndevelop\n"), 1);
    assert.equal(w(""), 1);
    assert.equal(w(null), 1);
    assert.equal(w("main\nstaging\ndevelop\n"), 0);
});

test("段階 --strict: 判断の材料がないときは失敗（一方通行の確認）", () => {
    assert.equal(tiers(null, true), "NG");
    assert.equal(tiers("", true), "NG");
    assert.equal(tiers("# main\n", true), "NG");
    assert.equal(tiers("staging\n", true), "NG");
    assert.equal(tiers("main\ndevelop\n", true), "NG");
    assert.equal(tiers("main\nstaging\ndevelop\n", true), "main staging develop");
    assert.equal(tiers("main\nfeature\n", true), "main");
});

test("GitHub の URL: 対応する形と、取り出せない形", () => {
    const ok = [
        "https://github.com/o/r",
        "https://github.com/o/r.git",
        "https://github.com/o/r/",
        "https://user@github.com/o/r.git",
        "http://github.com/o/r",
        "git@github.com:o/r.git",
        "ssh://git@github.com/o/r.git",
        "https://GitHub.com/o/r.git",
        "git@GITHUB.com:o/r.git",
    ];
    for (const u of ok) assert.deepEqual(parseGithubRemote(u), { owner: "o", repo: "r" }, u);
    const ng = [
        "https://gitlab.com/o/r",
        "https://github.com/o",
        "https://github.com/o/r/x",
        "https://github.com//r",
        "https://github.com/o//",
        "git@github.com:o",
        "git@github-work:o/r.git",
        "https://github.com.example.com/o/r",
        "https://evilgithub.com/o/r",
        "http://user@github.com/o/r",
        "",
        "/tmp/x",
    ];
    for (const u of ng) assert.equal(parseGithubRemote(u), null, u);
});

test("プロジェクト名: force- を除く・文字と長さの制約", () => {
    assert.equal(normalizeProjectName(" force-Abc "), "Abc");
    assert.equal(normalizeProjectName("FORCE-force-x"), "force-x");
    assert.equal(normalizeProjectName("a.b_c-d"), "a.b_c-d");
    assert.equal(normalizeProjectName("a".repeat(50)), "a".repeat(50));
    for (const bad of ["a".repeat(51), "", "force-", "a--b", "-a", "a_", "a b", "x.git", "日本語"])
        assert.equal(normalizeProjectName(bad), null, bad);
});
