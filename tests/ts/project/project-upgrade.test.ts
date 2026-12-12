import assert from "node:assert/strict";
import { test } from "node:test";
import { runProjectUpgrade } from "../../../src/core/project/project-upgrade.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const PKG = JSON.stringify(
    { name: "x", private: true, dependencies: { "@tama-create/sf-tools": "1.4.0-dev.5" } },
    null,
    2,
);
type W = { branch?: string; dirty?: boolean; viewMissing?: boolean; installFail?: boolean; noPkg?: boolean };

function setup(w: W = {}) {
    const t = fakeToolbox((c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git") {
            if (a === "symbolic-ref --short HEAD") return result({ stdout: `${w.branch ?? "work"}\n` });
            if (a.startsWith("status")) return result({ stdout: w.dirty ? " M x\n" : "" });
        }
        if (c.command === "npm") {
            if (a.startsWith("view @tama-create/sf-tools dist-tags"))
                return result({ stdout: '{\n "latest": "1.4.0-dev.1",\n "next": "1.4.0-dev.5"\n}' });
            if (a.startsWith("view"))
                return w.viewMissing ? result({ code: 1 }) : result({ stdout: `${c.args[1]?.split("@").pop()}\n` });
            if (a.startsWith("install")) {
                if (w.installFail) return result({ code: 1 });
                t.files.set("sf-tools/package-lock.json", "new-lock");
                return result();
            }
        }
        return result();
    });
    if (!w.noPkg) t.files.set("sf-tools/package.json", PKG);
    t.files.set("sf-tools/package-lock.json", "old-lock");
    return t;
}
const always =
    (a: Answer | "need"): Ask =>
    async () =>
        a;
const deps = { folderName: "force-shop" };

test("upgrade: 書き換えて、ロックを作り直す（コミットはしない）", async () => {
    const t = setup();
    assert.equal(await runProjectUpgrade(["1.4.0-dev.6"], t.box, deps, always("yes")), 0);
    const pkg = JSON.parse(t.files.get("sf-tools/package.json") ?? "{}");
    assert.equal(pkg.dependencies["@tama-create/sf-tools"], "1.4.0-dev.6");
    assert.equal(pkg.private, true);
    assert.equal(t.files.get("sf-tools/package-lock.json"), "new-lock");
    assert.ok(
        t.calls.some(
            (c) =>
                c.command === "npm" &&
                c.args.join(" ") === "install --package-lock-only --ignore-scripts --prefix sf-tools",
        ),
    );
    assert.ok(!t.calls.some((c) => c.command === "git" && ["add", "commit", "push"].includes(c.args[0] ?? "")));
    assert.match(t.err.join("\n"), /update-workflows/);
});

test("upgrade: npm install の失敗では、package.json とロックを元に戻す", async () => {
    const t = setup({ installFail: true });
    assert.equal(await runProjectUpgrade(["1.4.0"], t.box, deps, always("yes")), 1);
    assert.equal(t.files.get("sf-tools/package.json"), PKG);
    assert.equal(t.files.get("sf-tools/package-lock.json"), "old-lock");
});

test("upgrade: npm にない版・確認の拒否・確認待ちでは、書き換えない", async () => {
    const a = setup({ viewMissing: true });
    assert.equal(await runProjectUpgrade(["1.4.0"], a.box, deps, always("yes")), 1);
    assert.equal(a.files.get("sf-tools/package.json"), PKG);
    const b = setup();
    assert.equal(await runProjectUpgrade(["1.4.0"], b.box, deps, always("no")), 1);
    assert.equal(b.files.get("sf-tools/package.json"), PKG);
    const c = setup();
    assert.equal(await runProjectUpgrade(["1.4.0"], c.box, deps, always("need")), 20);
    assert.equal(c.files.get("sf-tools/package.json"), PKG);
});

test("upgrade: 入力の誤りと、実行できない場所では止まる", async () => {
    const run = (args: string[], w: W = {}, d = deps) => runProjectUpgrade(args, setup(w).box, d, always("yes"));
    assert.equal(await run([]), 1);
    assert.equal(await run(["abc"]), 1);
    assert.equal(await run(["1.4.0", "1.5.0"]), 1);
    assert.equal(await run(["--bad"]), 1);
    assert.equal(await run(["1.4.0"], {}, { folderName: "sf-tools" }), 1);
    assert.equal(await run(["1.4.0"], { noPkg: true }), 1);
    assert.equal(await run(["1.4.0"], { branch: "main" }), 1);
    assert.equal(await run(["1.4.0"], { dirty: true }), 1);
});

test("upgrade: 同じ版なら何もしない。--check は、固定している版と札を表示する", async () => {
    const t = setup();
    assert.equal(await runProjectUpgrade(["1.4.0-dev.5"], t.box, deps, always("yes")), 0);
    assert.ok(!t.calls.some((c) => c.command === "npm"));
    const u = setup();
    assert.equal(await runProjectUpgrade(["--check"], u.box, deps, always("yes")), 0);
    assert.match(u.err.join("\n"), /固定している版: 1\.4\.0-dev\.5/);
    assert.match(u.err.join("\n"), /"next": "1\.4\.0-dev\.5"/);
});

test("upgrade: --check は、npm 12 の出力（配列に包まれる）でも、npm 11 と同じ 1 行にする", async () => {
    const t = fakeToolbox((c: Call) =>
        c.command === "npm"
            ? result({ stdout: '[\n {\n  "latest": "1.4.0-dev.1",\n  "next": "1.4.0-dev.5"\n }\n]' })
            : result(),
    );
    t.files.set("sf-tools/package.json", PKG);
    assert.equal(await runProjectUpgrade(["--check"], t.box, deps, always("yes")), 0);
    assert.ok(t.err.includes('[INFO] npm の札: { "latest": "1.4.0-dev.1", "next": "1.4.0-dev.5" }'));
});

test("upgrade: ロックが元からなければ、失敗のとき作りかけを消す。npm にない版は、確認の前に止める", async () => {
    const t = setup({ installFail: true });
    t.files.delete("sf-tools/package-lock.json");
    const orig = t.box.run;
    t.box.run = async (cmd, args, o) => {
        if (cmd === "npm" && args[0] === "install") t.files.set("sf-tools/package-lock.json", "partial");
        return orig(cmd, args, o);
    };
    assert.equal(await runProjectUpgrade(["1.4.0"], t.box, deps, always("yes")), 1);
    assert.equal(t.files.get("sf-tools/package.json"), PKG);
    assert.equal(t.files.has("sf-tools/package-lock.json"), false);
    let asked = false;
    const m = setup({ viewMissing: true });
    assert.equal(
        await runProjectUpgrade(["1.4.0"], m.box, deps, async () => {
            asked = true;
            return "yes";
        }),
        1,
    );
    assert.equal(asked, false);
});

test("upgrade: 環境ブランチ（develop・staging）・壊れた package.json（null）・注入的な版・古い版への警告", async () => {
    const run = (args: string[], w: W = {}) => {
        const t = setup(w);
        return runProjectUpgrade(args, t.box, deps, always("yes")).then((c) => ({ c, t }));
    };
    const b = setup({ branch: "develop" });
    b.files.set("sf-tools/config/branches.txt", "main\nstaging\ndevelop\n");
    assert.equal(await runProjectUpgrade(["1.4.0"], b.box, deps, always("yes")), 1);
    assert.equal(b.files.get("sf-tools/package.json"), PKG);
    const n = setup();
    n.files.set("sf-tools/package.json", "null");
    assert.equal(await runProjectUpgrade(["1.4.0"], n.box, deps, always("yes")), 1);
    for (const v of ["1.0.0; x", "-g", "1.0.0 --x", "1.0.0\n2"]) assert.equal((await run([v])).c, 1);
    const d = await run(["1.3.0"]);
    assert.equal(d.c, 0);
    assert.match(d.t.err.join("\n"), /古い版に下げます/);
});

test("upgrade: --check で npm が失敗したら 2", async () => {
    const t = fakeToolbox((c: Call) => (c.command === "npm" ? result({ code: 1 }) : result()));
    t.files.set("sf-tools/package.json", PKG);
    assert.equal(await runProjectUpgrade(["--check"], t.box, deps, always("yes")), 2);
});

test("upgrade: CLAUDE.md・AGENTS.md が古い形（~/sf-tools を指す）なら、警告と置き換えの手順を出す。新しい形なら出さない（書き換えはしない）", async () => {
    const oldClaude =
        "<!-- ここから sf-tools の案内 -->\n@~/sf-tools/doc/ai-dev-loop.md\n<!-- ここまで sf-tools の案内 -->\n";
    const guide = "sf-tools/node_modules/@tama-create/sf-tools/doc/ai-dev-loop.md";
    const t = setup();
    t.files.set("CLAUDE.md", oldClaude);
    t.files.set("AGENTS.md", "~/sf-tools/doc/ai-dev-loop.md を読む");
    assert.equal(await runProjectUpgrade(["1.4.0-dev.6"], t.box, deps, always("yes")), 0);
    const err = t.err.join("\n");
    assert.match(err, /\[WARNING\] CLAUDE\.md・AGENTS\.md の「sf-tools の案内」の行が、古い形です/);
    assert.match(err, /templates\/CLAUDE\.md/);
    assert.equal(t.files.get("CLAUDE.md"), oldClaude, "CLAUDE.md は書き換えない");

    // 新しい形（固定した版の中の手順書を指す）なら、警告しない
    const ok = setup();
    ok.files.set("CLAUDE.md", `@${guide}\n`);
    ok.files.set("AGENTS.md", `最初に ${guide} を読む\n`);
    assert.equal(await runProjectUpgrade(["1.4.0-dev.6"], ok.box, deps, always("yes")), 0);
    assert.ok(!/古い形です/.test(ok.err.join("\n")));

    // 片方だけ古いときは、その 1 つだけ
    const one = setup();
    one.files.set("CLAUDE.md", `@${guide}\n`);
    one.files.set("AGENTS.md", "~/sf-tools/doc/ai-dev-loop.md\n");
    await runProjectUpgrade(["1.4.0-dev.6"], one.box, deps, always("yes"));
    assert.match(one.err.join("\n"), /\[WARNING\] AGENTS\.md の「sf-tools の案内」/);
});
