// src/core/project/project-upgrade.ts のテスト
import assert from "node:assert/strict";
import { test } from "node:test";
import { runProjectUpgrade } from "../../../src/core/project/project-upgrade.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const pkg = (v: string) => JSON.stringify({ name: "x", dependencies: { "@tama-create/sf-tools": v } });
const OLD = "1.4.0-dev.5";
const NEW = "1.4.0-dev.6";
const HEAD = "a".repeat(40);
const TEMPLATES = "sf-tools/node_modules/@tama-create/sf-tools/templates/.github/workflows";

type W = {
    pins?: Record<string, string>;
    branches?: string;
    dirty?: boolean;
    viewMissing?: boolean;
    installFail?: boolean;
    resume?: boolean;
    openPr?: string;
    failWorkflow?: string;
    refs?: string;
    known?: string[];
};

function setup(w: W = {}) {
    const pins: Record<string, string> = { main: OLD, staging: OLD, develop: OLD, ...w.pins };
    let runId = 0;
    let lastPr = "";
    const runs = new Map<number, string>();
    const t = fakeToolbox((c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git") {
            if (a.startsWith("remote get-url") || a.includes("remote.origin.url"))
                return result({ stdout: "https://github.com/me/force-shop.git\n" });
            if (a === "show origin/main:sf-tools/config/branches.txt")
                return result({ stdout: w.branches ?? "main\nstaging\ndevelop\n" });
            const shown = /^show origin\/(\w+):sf-tools\/package\.json$/.exec(a);
            if (shown) return result({ stdout: pkg(pins[shown[1] as string] as string) });
            if (a.startsWith("status")) return result({ stdout: w.dirty ? " M x\n" : "" });
            if (a === "symbolic-ref --short HEAD") return result({ stdout: "admin\n" });
            if (a.startsWith("rev-parse -q --verify refs/remotes/")) {
                const name = a.split("refs/remotes/origin/")[1] as string;
                const found = (w.resume === true && name.endsWith(NEW)) || (w.known ?? []).includes(name);
                return result({ code: found ? 0 : 1 });
            }
            if (a.startsWith("for-each-ref")) return result({ stdout: w.refs ?? "" });
            if (a === "diff --cached --quiet") return result({ code: 1 });
            return result();
        }
        if (c.command === "npm") {
            if (a.startsWith("view @tama-create/sf-tools dist-tags"))
                return result({ stdout: `{\n "next": "${NEW}"\n}` });
            if (a.startsWith("view"))
                return w.viewMissing ? result({ code: 1 }) : result({ stdout: `${c.args[1]?.split("@").pop()}\n` });
            if (a.startsWith("ci")) {
                if (w.installFail) return result({ code: 1 });
                t.files.set(`${TEMPLATES}/wf-release.yml`, "new");
            }
            return result();
        }
        if (c.command === "gh") {
            if (a.startsWith("api user ")) return result({ stdout: "me\n" });
            if (a.startsWith("pr list")) return result({ stdout: w.openPr ?? "" });
            if (a.startsWith("pr create")) {
                lastPr = c.args[c.args.indexOf("--base") + 1] as string;
                return result({ stdout: "https://github.com/me/force-shop/pull/7\n" });
            }
            if (a.includes("headRefOid")) return result({ stdout: `${HEAD}\n` });
            if (a.startsWith("run list")) {
                runs.set(++runId, c.args[c.args.indexOf("--workflow") + 1] as string);
                return result({ stdout: `${runId}\n` });
            }
            if (a.startsWith("run view")) {
                if (a.includes("--json status")) return result({ stdout: "completed\n" });
                const failed = runs.get(Number(c.args[2])) === w.failWorkflow;
                return result({ stdout: failed ? "failure\n" : "success\n" });
            }
            return result();
        }
        return result();
    });
    t.files.set("sf-tools/package.json", pkg(OLD));
    t.files.set("sf-tools/package-lock.json", "old-lock");
    const done = (cmd: string, start: string) =>
        t.calls.filter((c) => c.command === cmd && c.args.join(" ").startsWith(start));
    const bases = () => done("gh", "pr create").map((c) => c.args[c.args.indexOf("--base") + 1]);
    return { ...t, done, bases, lastPr: () => lastPr };
}

const always =
    (a: Answer | "need"): Ask =>
    async () =>
        a;
const deps = { folderName: "force-shop" };

test("upgrade: 1 回目は develop だけを上げて終わる。main・作業ブランチは、そのまま", async () => {
    const t = setup();
    const asked: string[] = [];
    const ask: Ask = async (_name, q) => {
        asked.push(q);
        return "yes";
    };
    assert.equal(await runProjectUpgrade([NEW], t.box, deps, ask), 0);
    assert.equal(t.done("git", `checkout -B system-upgrade-sft-${NEW} origin/main`).length, 1);
    assert.equal(t.files.get(".github/workflows/wf-release.yml"), "new");
    assert.equal(t.done("git", "checkout -f admin").length, 1, "実行前のブランチに戻る");
    assert.deepEqual(t.bases(), ["develop"]);
    assert.equal(t.done("gh", "pr merge").length, 1);
    assert.deepEqual(asked, ["続行しますか？", "develop へマージしますか？"]);
    assert.equal(t.done("gh", "api -X DELETE").length, 0);
    assert.match(t.err.join("\n"), /次は staging です/);
});

test("upgrade: 2 回目は staging（前の段階で確かめたかを聞く）。作業ブランチがあれば、作り直さない", async () => {
    const t = setup({ resume: true, pins: { develop: NEW } });
    const asked: string[] = [];
    assert.equal(
        await runProjectUpgrade([NEW], t.box, deps, async (_n, q) => {
            asked.push(q);
            return "yes";
        }),
        0,
    );
    assert.equal(t.done("git", "checkout").length, 0);
    assert.deepEqual(t.bases(), ["staging"]);
    assert.match(asked[0] ?? "", /develop で、新しい版の動作を確かめ終えましたか/);
});

test("upgrade: 最後の段階（main）を上げた回に、作業ブランチを消し、管理者用のクローンも新しくする", async () => {
    const t = setup({ resume: true, pins: { develop: NEW, staging: NEW }, refs: `system-upgrade-sft-${NEW}\n` });
    assert.equal(await runProjectUpgrade([NEW], t.box, deps, always("yes")), 0);
    assert.deepEqual(t.bases(), ["main"]);
    assert.equal(t.done("gh", "api -X DELETE").length, 1);
    assert.equal(t.done("git", "merge --ff-only origin/main").length, 1);
});

test("upgrade: develop だけが別の版で止まっているときは、その版の作業ブランチから作る（main から作ると、ぶつかる）", async () => {
    const t = setup({ pins: { develop: "1.4.0-dev.7" }, known: ["system-upgrade-sft-1.4.0-dev.7"] });
    assert.equal(await runProjectUpgrade([NEW], t.box, deps, always("yes")), 0);
    const branch = `checkout -B system-upgrade-sft-${NEW} origin/system-upgrade-sft-1.4.0-dev.7`;
    assert.equal(t.done("git", branch).length, 1);
    assert.deepEqual(t.bases(), ["develop"]);
});

test("upgrade: マージを断る・検査の失敗では、そこで止める", async () => {
    const no = setup();
    let count = 0;
    assert.equal(await runProjectUpgrade([NEW], no.box, deps, async () => (++count === 1 ? "yes" : "no")), 1);
    assert.equal(no.done("gh", "pr merge").length, 0);
    const bad = setup({ failWorkflow: "wf-validate.yml" });
    assert.equal(await runProjectUpgrade([NEW], bad.box, deps, always("yes")), 1);
    assert.equal(bad.done("gh", "pr merge").length, 0);
    assert.match(bad.err.join("\n"), /wf-validate\.yml が失敗しました/);
});

test("upgrade: npm にない版・確認の拒否・確認待ち・未コミットの変更では、何も変えない", async () => {
    for (const [w, answer, code] of [
        [{ viewMissing: true }, "yes", 1],
        [{}, "no", 1],
        [{}, "need", 20],
        [{ dirty: true }, "yes", 1],
    ] as const) {
        const t = setup(w);
        assert.equal(await runProjectUpgrade([NEW], t.box, deps, always(answer)), code);
        assert.equal(t.done("git", "checkout").length, 0);
        assert.equal(t.done("gh", "pr create").length, 0);
    }
});

test("upgrade: 新しい版を入れられなければ、実行前のブランチに戻って止める", async () => {
    const t = setup({ installFail: true });
    assert.equal(await runProjectUpgrade([NEW], t.box, deps, always("yes")), 1);
    assert.equal(t.done("git", "checkout -f admin").length, 1);
    assert.equal(t.done("git", "push").length, 0);
});

test("upgrade: 入力の誤りと、実行できない場所では止まる", async () => {
    const run = (args: string[], d = deps) => runProjectUpgrade(args, setup().box, d, always("yes"));
    assert.equal(await run([]), 1);
    assert.equal(await run(["abc"]), 1);
    assert.equal(await run(["1.4.0", "1.5.0"]), 1);
    assert.equal(await run(["--bad"]), 1);
    assert.equal(await run(["1.4.0"], { folderName: "sf-tools" }), 1);
    for (const v of ["1.0.0; x", "-g", "1.0.0 --x", "1.0.0\n2"]) assert.equal(await run([v]), 1);
    const n = setup();
    n.files.set("sf-tools/package.json", "null");
    assert.equal(await runProjectUpgrade([NEW], n.box, deps, always("yes")), 1);
});

test("upgrade: 全段階がその版なら何もしない。古い版に下げるときは警告する", async () => {
    const same = setup({ pins: { main: NEW, staging: NEW, develop: NEW } });
    assert.equal(await runProjectUpgrade([NEW], same.box, deps, always("yes")), 0);
    assert.equal(same.done("gh", "pr create").length, 0);
    const down = setup();
    assert.equal(await runProjectUpgrade(["1.3.0"], down.box, deps, always("no")), 1);
    assert.match(down.err.join("\n"), /古い版に下げる段階があります/);
});

test("upgrade: --check は、固定している版と札を表示する（npm 12 の配列の出力も同じ）。札を取れなければ 2", async () => {
    const t = setup();
    assert.equal(await runProjectUpgrade(["--check"], t.box, deps, always("yes")), 0);
    assert.match(t.err.join("\n"), /固定している版: 1\.4\.0-dev\.5/);
    assert.match(t.err.join("\n"), /試験版（next） 1\.4\.0-dev\.6/);
    assert.match(t.err.join("\n"), /段階の版: develop 1\.4\.0-dev\.5 ／ staging 1\.4\.0-dev\.5 ／ main 1\.4\.0-dev\.5/);
    const npm = (r: ReturnType<typeof result>) => {
        const u = fakeToolbox((c: Call) => (c.command === "npm" ? r : result()));
        u.files.set("sf-tools/package.json", pkg(OLD));
        return u;
    };
    const wrapped = npm(result({ stdout: '[\n {\n  "next": "1.4.0-dev.5"\n }\n]' }));
    assert.equal(await runProjectUpgrade(["--check"], wrapped.box, deps, always("yes")), 0);
    assert.match(wrapped.err.join("\n"), /試験版（next） 1\.4\.0-dev\.5/);
    assert.equal(await runProjectUpgrade(["--check"], npm(result({ code: 1 })).box, deps, always("yes")), 2);
});

test("upgrade: CLAUDE.md・AGENTS.md の案内が古い形なら、警告を出す（書き換えない）", async () => {
    const t = setup();
    t.files.set("CLAUDE.md", "@~/sf-tools/doc/ai-dev-loop.md\n");
    assert.equal(await runProjectUpgrade([NEW], t.box, deps, always("yes")), 0);
    assert.match(t.err.join("\n"), /CLAUDE\.md.*の「sf-tools の案内」の行が、古い形です/);
    assert.equal(t.files.get("CLAUDE.md"), "@~/sf-tools/doc/ai-dev-loop.md\n");
});
