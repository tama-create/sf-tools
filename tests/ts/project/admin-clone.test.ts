// src/core/project/admin-clone.ts のテスト（シェル版の test_project-identity.sh の clone_matches_repo・state_matches_repo・
// clone_setup_completed と同じ期待値）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    clearSetupMark,
    cloneMatchesRepo,
    cloneSetupCompleted,
    markSetupComplete,
    stateMatchesRepo,
} from "../../../src/core/project/admin-clone.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

/** origin の URL と、印・admin ブランチの有無を決めた、偽物の git */
function gitBox(opts: { url?: string | null; mark?: string | null; admin?: boolean }, dirs = ["c"]) {
    const log: string[] = [];
    const respond = (call: Call) => {
        const a = call.args.slice(2).join(" ");
        log.push(a);
        if (a === "remote get-url origin") return opts.url ? result({ stdout: `${opts.url}\n` }) : result({ code: 2 });
        if (a === "config --get sf-tools.setup-complete")
            return opts.mark == null ? result({ code: 1 }) : result({ stdout: `${opts.mark}\n` });
        if (a === "rev-parse --verify --quiet refs/heads/admin") return opts.admin ? result() : result({ code: 1 });
        return result(); // config の書き込みなど
    };
    const t = fakeToolbox(respond);
    for (const d of dirs) t.files.set(d, "");
    return { ...t, log };
}

test("クローンの照合: 大文字小文字を区別しない・origin がない／GitHub 以外／別のリポジトリ／フォルダなしは false", async () => {
    const same = gitBox({ url: "https://github.com/My-Org/force-Acme.git" });
    assert.equal(await cloneMatchesRepo(same.box, "c", "my-org", "FORCE-acme"), true);
    assert.equal(await cloneMatchesRepo(same.box, "c", "my-org", "force-other"), false);
    assert.equal(await cloneMatchesRepo(same.box, "nodir", "my-org", "force-acme"), false);
    assert.equal(await cloneMatchesRepo(same.box, "c", "", "force-acme"), false);
    assert.equal(await cloneMatchesRepo(gitBox({ url: "https://gitlab.com/o/r" }).box, "c", "o", "r"), false);
    assert.equal(await cloneMatchesRepo(gitBox({ url: null }).box, "c", "o", "r"), false);
});

test("状態ファイル: 最後の REPO_FULL_NAME・引用符と CR・大文字小文字を無視", () => {
    const t = fakeToolbox();
    t.files.set("s.env", 'REPO_FULL_NAME=old/force-x\r\nOTHER=1\nREPO_FULL_NAME="My-Org/Force-Acme"\r\n');
    assert.equal(stateMatchesRepo(t.box, "s.env", "my-org", "force-acme"), true);
    assert.equal(stateMatchesRepo(t.box, "s.env", "old", "force-x"), false);
    assert.equal(stateMatchesRepo(t.box, "none.env", "my-org", "force-acme"), false);
    t.files.set("e.env", "REPO_FULL_NAME=\n");
    assert.equal(stateMatchesRepo(t.box, "e.env", "", "x"), false);
    assert.equal(stateMatchesRepo(t.box, "e.env", "a", "b"), false);
});

test("完了の判定: 印 1 は完了・0 はやり直し中・未設定は admin ブランチがあれば完了にして印を付ける", async () => {
    const url = "https://github.com/o/force-a";
    assert.equal(await cloneSetupCompleted(gitBox({ url, mark: "1" }).box, "c", "o", "force-a"), true);
    const redo = gitBox({ url, mark: "0", admin: true });
    assert.equal(await cloneSetupCompleted(redo.box, "c", "o", "force-a"), false);
    assert.ok(!redo.log.includes("rev-parse --verify --quiet refs/heads/admin"));
    const legacy = gitBox({ url, mark: null, admin: true });
    assert.equal(await cloneSetupCompleted(legacy.box, "c", "o", "force-a"), true);
    assert.ok(legacy.log.includes("config sf-tools.setup-complete 1"));
    const none = gitBox({ url, mark: null, admin: false });
    assert.equal(await cloneSetupCompleted(none.box, "c", "o", "force-a"), false);
    assert.equal(
        await cloneSetupCompleted(gitBox({ url: "https://github.com/o/other", mark: "1" }).box, "c", "o", "force-a"),
        false,
    );
});

test("印を付ける・0 にする: クローンがなければ、付けず・何もしない", async () => {
    const g = gitBox({});
    assert.equal(await markSetupComplete(g.box, "c"), true);
    assert.equal(await markSetupComplete(g.box, "nodir"), false);
    await clearSetupMark(g.box, "c");
    await clearSetupMark(g.box, "nodir");
    assert.deepEqual(g.log, ["config sf-tools.setup-complete 1", "config sf-tools.setup-complete 0"]);
});
