// src/core/daily/hook.ts のテスト（pre-commit・pre-push）
import assert from "node:assert/strict";
import { test } from "node:test";
import { hookCommand } from "../../../src/commands/hook.ts";
import { isFetchableName, runPreCommit, runPrePush } from "../../../src/core/daily/hook.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

test("pre-commit: ターゲットファイルのエラーなら、中止（1）", () => {
    const ok = fakeToolbox();
    assert.equal(runPreCommit(ok.box, { capability: () => null, readPushRefs: async () => "" }), 0);
    const bad = fakeToolbox();
    bad.files.set("sf-tools/release/branch_name.txt", "feat");
    bad.files.set("sf-tools/release/feat/deploy-target.txt", "force-app/none.cls\n");
    bad.files.set("sf-tools/release/feat/remove-target.txt", "");
    assert.equal(runPreCommit(bad.box, { capability: () => null, readPushRefs: async () => "" }), 1);
});

test("fetch してよいブランチ名: 英数字で始まり、英数字・. _ / - だけ", () => {
    for (const n of ["main", "release/1.0", "a_b-c.d"]) assert.equal(isFetchableName(n), true, n);
    for (const n of ["-x", "a b", "a;b", "../x", ""]) assert.equal(isFetchableName(n), false, n);
});

type W = {
    branch?: string | null;
    ownOnOrigin?: boolean;
    ownMissing?: string;
    mainMissing?: string;
    mergeFail?: boolean;
    logFail?: boolean;
};
function world(w: W = {}) {
    return fakeToolbox((c: Call) => {
        const a = c.args.join(" ");
        if (c.command !== "git") return result();
        if (a === "symbolic-ref -q --short HEAD")
            return w.branch === null ? result({ code: 1 }) : result({ stdout: `${w.branch ?? "feat"}\n` });
        if (a.startsWith("ls-remote --exit-code origin")) {
            const b = c.args[3];
            return result({
                code:
                    b === "main" || b === (w.branch ?? "feat") ? (b === "main" || w.ownOnOrigin !== false ? 0 : 2) : 2,
            });
        }
        if (a.startsWith("fetch")) return result();
        if (a.includes("..origin/main"))
            return w.logFail ? result({ code: 128 }) : result({ stdout: w.mainMissing ?? "" });
        if (a.includes("..origin/")) return result({ stdout: w.ownMissing ?? "" });
        if (a.startsWith("merge --abort")) return result();
        if (a.startsWith("merge")) return result({ code: w.mergeFail ? 1 : 0 });
        return result();
    });
}
const deps = (refs = "") => ({ capability: () => null, readPushRefs: async () => refs });
const merges = (t: ReturnType<typeof world>) =>
    t.calls.filter((c) => c.args[0] === "merge" && c.args[1] !== "--abort").map((c) => c.args[1]);

test("pre-push: detached HEAD・保護ブランチの上・保護ブランチへのプッシュは拒否", async () => {
    assert.equal(await runPrePush(world({ branch: null }).box, deps()), 1);
    assert.equal(await runPrePush(world({ branch: "main" }).box, deps()), 1);
    assert.equal(await runPrePush(world().box, deps("refs/heads/feat abc refs/heads/main def\n")), 1);
    assert.equal(await runPrePush(world().box, deps("refs/heads/feat abc refs/heads/feat def\n")), 0);
    // 保護ブランチの削除（:main）も拒否する
    assert.equal(await runPrePush(world().box, deps("(delete) 000 refs/heads/main def\n")), 1);
});

test("pre-push: 取り込むものがなければ、プッシュを続ける（0）", async () => {
    const t = world();
    assert.equal(await runPrePush(t.box, deps()), 0);
    assert.deepEqual(merges(t), []);
});

test("pre-push: origin の自ブランチ・main に未取り込みがあれば、merge して、プッシュを中止する（1）", async () => {
    const own = world({ ownMissing: "abc 変更\n" });
    assert.equal(await runPrePush(own.box, deps()), 1);
    assert.deepEqual(merges(own), ["origin/feat"]);
    const main = world({ mainMissing: "def 変更\n" });
    assert.equal(await runPrePush(main.box, deps()), 1);
    assert.deepEqual(merges(main), ["origin/main"]);
});

test("pre-push: merge の失敗は --abort して中止・差分を確認できなければ、取り込まずに中止・origin にまだないブランチは飛ばす", async () => {
    const fail = world({ mainMissing: "x\n", mergeFail: true });
    assert.equal(await runPrePush(fail.box, deps()), 1);
    assert.equal(
        fail.calls.some((c) => c.args[0] === "merge" && c.args[1] === "--abort"),
        true,
    );
    const noLog = world({ logFail: true });
    assert.equal(await runPrePush(noLog.box, deps()), 1);
    assert.deepEqual(merges(noLog), []);
    const fresh = world({ ownOnOrigin: false });
    assert.equal(await runPrePush(fresh.box, deps()), 0);
    assert.match(fresh.err.join("\n"), /まだ存在しません/);
});

test("コマンド: 使い方の誤り・知らないフックは 1", async () => {
    assert.equal(await hookCommand.run([], world().box), 1);
    assert.equal(await hookCommand.run(["run", "post-merge"], world().box), 1);
    assert.equal(await hookCommand.run(["run", "pre-commit", "x"], world().box), 1);
});

test("pre-push: main の取り込みで固定した版が変わったら、その場で入れてから中止する。AI 操作では入れない", async () => {
    const plan = { kind: "install" as const, folder: "/repo/sf-tools", locked: "1.2.3", installed: "1.2.2" };
    for (const [env, installs] of [
        [{}, 1],
        [{ SF_TOOLS_AI: "1" }, 0],
    ] as const) {
        const t = world({ mainMissing: "abc x" });
        t.box.env = (name) => (env as Record<string, string>)[name];
        assert.equal(await runPrePush(t.box, { ...deps(), pinPlan: async () => plan }), 1);
        assert.equal(t.calls.filter((c) => c.command === "npm").length, installs);
        assert.match(t.err.join("\n"), /もう一度プッシュしてください/);
    }
});
