// src/core/daily/push.ts のテスト
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanCommitMessage, runPush } from "../../../src/core/daily/push.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

test("コミットメッセージの整形: コメント・前後の空行を除き、件名と本文の間の空行は残す", () => {
    assert.equal(cleanCommitMessage("# c\r\n\r\n件名\r\n\r\n  \r\n本文\r\n# d\r\n\r\n"), "件名\n\n\n本文");
    assert.equal(cleanCommitMessage("# だけ\n \n"), "");
    assert.equal(cleanCommitMessage("  # 空白つきコメント\n要約"), "要約");
});

type S = {
    branch?: string;
    staged?: boolean;
    unpushed?: string;
    mergeFail?: boolean;
    fetchFail?: boolean;
    noUpstream?: boolean;
    pushFail?: boolean;
};
function world(s: S = {}, env: Record<string, string> = {}) {
    let added = false;
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args.join(" ");
            if (c.command === "code") return result();
            if (c.command !== "git") return result();
            if (a === "rev-parse --show-toplevel") return result({ stdout: "/repo\n" });
            if (a === "rev-parse --show-prefix") return result({ stdout: "" });
            if (a.includes("symbolic-ref")) return result({ stdout: `${s.branch ?? "feat"}\n` });
            if (a.includes("fetch origin main")) return result({ code: s.fetchFail ? 1 : 0 });
            if (a.includes("merge origin/main")) return result({ code: s.mergeFail ? 1 : 0, stdout: "CONFLICT" });
            if (a.includes(" add ")) added = true;
            if (a.includes("diff --cached --quiet")) return result({ code: s.staged && added ? 1 : 0 });
            if (a.includes("@{u}") && a.startsWith("-C /repo rev-parse"))
                return result({ code: s.noUpstream ? 128 : 0, stdout: "origin/feat\n" });
            if (c.args.includes("push"))
                return result({ code: s.pushFail ? 1 : 0, stderr: s.pushFail ? "fatal: denied\n" : "" });
            if (a.includes("rev-list")) return result({ stdout: `${s.unpushed ?? "0"}\n` });
            return result();
        },
        [],
        env,
    );
    const removed: string[] = [];
    const deps = { makeTempDir: () => "T", removeDir: (p: string) => removed.push(p), capability: () => null };
    return { ...t, deps, removed };
}
const gitCalls = (t: ReturnType<typeof world>, word: string) =>
    t.calls.filter((c) => c.command === "git" && c.args.includes(word));

test("引数・AI 操作: -m の値なし・不明なオプションは 1。AI 操作で -m がなければ、取り込みの前に 20", async () => {
    assert.equal(await runPush(["-m"], world().box, world().deps), 1);
    assert.equal(await runPush(["--zzz"], world().box, world().deps), 1);
    assert.equal(await runPush(["-m", "nofile"], world().box, world().deps), 1);
    const ai = world({}, { SF_TOOLS_AI: "1" });
    assert.equal(await runPush([], ai.box, ai.deps), 20);
    assert.equal(ai.calls.length, 0);
});

test("保護ブランチ・detached HEAD では、コミットもプッシュもしない", async () => {
    const prot = world({ branch: "main" });
    prot.files.set("sf-tools/config/branches.txt", "main\n");
    assert.equal(await runPush([], prot.box, prot.deps), 1);
    assert.equal(gitCalls(prot, "add").length, 0);
});

test("変更なし・未プッシュなし: 何もしない。未プッシュがあれば、push だけ", async () => {
    const none = world({});
    assert.equal(await runPush([], none.box, none.deps), 0);
    assert.equal(gitCalls(none, "commit").length, 0);
    assert.equal(gitCalls(none, "push").length, 0);
    const ahead = world({ unpushed: "2" });
    assert.equal(await runPush([], ahead.box, ahead.deps), 0);
    assert.equal(gitCalls(ahead, "push").length, 1);
    assert.equal(gitCalls(ahead, "commit").length, 0);
});

test("取り込み: fetch の失敗・マージの失敗（--abort する）は 1", async () => {
    assert.equal(await runPush([], world({ fetchFail: true }).box, world().deps), 1);
    const m = world({ mergeFail: true });
    assert.equal(await runPush([], m.box, m.deps), 1);
    assert.equal(gitCalls(m, "--abort").length, 1);
});

test("-m: メッセージを整形して commit・push する。一時フォルダは消す", async () => {
    const t = world({ staged: true });
    t.files.set("msg.txt", "# c\n件名\n\n本文\n");
    assert.equal(await runPush(["-m", "msg.txt"], t.box, t.deps), 0);
    assert.equal(t.files.get("T/commit-msg.txt"), "件名\n\n本文\n");
    assert.equal(gitCalls(t, "commit").length, 1);
    assert.equal(gitCalls(t, "push").length, 1);
    assert.deepEqual(t.removed, ["T"]);
    assert.equal(
        t.calls.some((c) => c.command === "code"),
        false,
    );
});

test("エディタ: メッセージが空なら、コミットせず 0。ターゲットファイルのエラーなら、コミットを止める", async () => {
    const empty = world({ staged: true });
    assert.equal(await runPush([], empty.box, empty.deps), 0);
    assert.equal(
        empty.calls.some((c) => c.command === "code"),
        true,
    );
    assert.equal(gitCalls(empty, "commit").length, 0);
    const bad = world({ staged: true });
    bad.files.set("sf-tools/release/branch_name.txt", "feat");
    bad.files.set("sf-tools/release/feat/deploy-target.txt", "force-app/none.cls\n");
    bad.files.set("sf-tools/release/feat/remove-target.txt", "");
    bad.files.set("msg.txt", "件名");
    assert.equal(await runPush(["-m", "msg.txt"], bad.box, bad.deps), 1);
    assert.equal(gitCalls(bad, "commit").length, 0);
});

test("上流のない新しいブランチ: push -u origin <ブランチ> で送る。失敗したら、理由を見せて 1（再実行で、未プッシュを送り直す）", async () => {
    const t = world({ staged: true, noUpstream: true });
    t.files.set("msg.txt", "件名");
    assert.equal(await runPush(["-m", "msg.txt"], t.box, t.deps), 0);
    assert.deepEqual(gitCalls(t, "push")[0]?.args, [
        "-C",
        "/repo",
        "push",
        "-u",
        "origin",
        "refs/heads/feat:refs/heads/feat",
    ]);
    const fail = world({ staged: true, noUpstream: true, pushFail: true });
    fail.files.set("msg.txt", "件名");
    assert.equal(await runPush(["-m", "msg.txt"], fail.box, fail.deps), 1);
    assert.ok(fail.err.join("\n").includes("fatal: denied"));
    const again = world({ noUpstream: true, unpushed: "1" });
    assert.equal(await runPush([], again.box, again.deps), 0);
    assert.deepEqual(gitCalls(again, "push")[0]?.args, [
        "-C",
        "/repo",
        "push",
        "-u",
        "origin",
        "refs/heads/feat:refs/heads/feat",
    ]);
});

test("push のあと: offerPr を呼ぶ（人の操作のときだけ）。PR が出せなくても、push の結果は 0", async () => {
    let offered = 0;
    const offer = (rc: number) => async () => {
        offered++;
        return rc;
    };
    const w = world({ staged: true });
    assert.equal(await runPush(["-m", "m.txt"], w.box, { ...w.deps, offerPr: offer(0) }), 1); // -m のファイルがない
    w.files.set("m.txt", "件名");
    assert.equal(await runPush(["-m", "m.txt"], w.box, { ...w.deps, offerPr: offer(1) }), 0);
    assert.equal(offered, 1);
    assert.match(w.err.join("\n"), /PR は出していません（push は済んでいます）/);
    // 未プッシュだけの push のあとも聞く
    const ahead = world({ unpushed: "1" });
    assert.equal(await runPush([], ahead.box, { ...ahead.deps, offerPr: offer(0) }), 0);
    assert.equal(offered, 2);
    // AI 操作・失敗した push のあとは聞かない
    const ai = world({ unpushed: "1" }, { SF_TOOLS_AI: "1" });
    ai.files.set("m.txt", "件名");
    assert.equal(await runPush(["-m", "m.txt"], ai.box, { ...ai.deps, offerPr: offer(0) }), 0);
    const bad = world({ unpushed: "1", pushFail: true });
    assert.equal(await runPush([], bad.box, { ...bad.deps, offerPr: offer(0) }), 1);
    assert.equal(offered, 2);
});

test("変更も未プッシュもなくても、offerPr を呼ぶ（develop にマージしたあと staging へ出すときなど）", async () => {
    let offered = 0;
    const none = world({});
    assert.equal(
        await runPush([], none.box, {
            ...none.deps,
            offerPr: async () => {
                offered++;
                return 0;
            },
        }),
        0,
    );
    assert.equal(offered, 1);
    assert.equal(gitCalls(none, "commit").length, 0);
    assert.equal(gitCalls(none, "push").length, 0);
});

test("秘密の値を持つ名前のファイルが含まれれば、コミットしない", async () => {
    const t = world({ staged: true });
    const run = t.box.run;
    t.box.run = async (command, args, options) =>
        args.includes("--name-status")
            ? result({ stdout: "A\0config/server.key\0M\0.env.example\0" })
            : run(command, args, options);
    t.files.set("msg", "件名");
    assert.equal(await runPush(["-m", "msg"], t.box, t.deps), 1);
    assert.equal(gitCalls(t, "commit").length, 0);
    assert.match(t.err.join("\n"), /server\.key/);
});

test("入力のあいだにステージの内容が変わったら、コミットしない", async () => {
    const t = world({ staged: true });
    t.files.set("msg.txt", "件名\n");
    const run = t.box.run;
    let trees = 0;
    t.box.run = async (command, args, options) =>
        args.includes("write-tree") ? result({ stdout: `tree${++trees}\n` }) : run(command, args, options);
    assert.equal(await runPush(["-m", "msg.txt"], t.box, t.deps), 1);
    assert.equal(gitCalls(t, "commit").length, 0);
    assert.match(t.err.join("\n"), /ステージの内容が変わりました/);
});

test("push の宛先はいつも明示する。上流が別のブランチなら、同じ名前のブランチへ送って上流を設定し直す", async () => {
    const same = world({ unpushed: "1" });
    assert.equal(await runPush([], same.box, same.deps), 0);
    assert.deepEqual(gitCalls(same, "push")[0]?.args.slice(-3), ["push", "origin", "refs/heads/feat:refs/heads/feat"]);
    const other = world({ unpushed: "1" });
    const run = other.box.run;
    other.box.run = async (command, args, options) =>
        args.includes("@{u}") ? result({ stdout: "origin/develop\n" }) : run(command, args, options);
    assert.equal(await runPush([], other.box, other.deps), 0);
    assert.deepEqual(gitCalls(other, "push")[0]?.args.slice(-4), [
        "push",
        "-u",
        "origin",
        "refs/heads/feat:refs/heads/feat",
    ]);
});

test("取り込みで固定した版が変わったら、コミットの前に入れる。AI 操作では入れずに 20", async () => {
    const plan = { kind: "install" as const, folder: "/repo/sf-tools", locked: "1.2.3", installed: "1.2.2" };
    const t = world({ staged: true });
    t.files.set("msg.txt", "件名\n");
    assert.equal(await runPush(["-m", "msg.txt"], t.box, { ...t.deps, pinPlan: async () => plan }), 0);
    const order = t.calls.map((c) => (c.command === "npm" ? "npm" : c.args.includes("commit") ? "commit" : ""));
    assert.deepEqual(order.filter(Boolean), ["npm", "commit"]);
    const ai = world({ staged: true }, { SF_TOOLS_AI: "1" });
    ai.files.set("msg.txt", "件名\n");
    assert.equal(await runPush(["-m", "msg.txt"], ai.box, { ...ai.deps, pinPlan: async () => plan }), 20);
    assert.equal(ai.calls.filter((c) => c.command === "npm" || c.args.includes("commit")).length, 0);
});
