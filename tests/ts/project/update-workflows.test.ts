import assert from "node:assert/strict";
import { test } from "node:test";
import { runUpdateWorkflows } from "../../../src/core/project/update-workflows.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result, withOrigin } from "../fake-toolbox.ts";

const T = "tpl";
const deps = { templateDir: T };
const answers = (...list: (Answer | "need")[]): Ask => {
    const queue = [...list];
    return async () => queue.shift() ?? "no";
};

function setup(branch = "JOB-1") {
    const t = fakeToolbox((c: Call) =>
        c.args[0] === "symbolic-ref"
            ? result({ stdout: `${branch}\n` })
            : c.args[0] === "diff"
              ? result({ code: 1, stdout: "-a\n+b\n" })
              : result({ stdout: c.args[0] === "remote" ? "https://github.com/acme/force-x.git\n" : "" }),
    );
    t.files.set("sf-tools/config/branches.txt", "main\nstaging\n");
    t.files.set(`${T}/wf-release.yml`, "new\n");
    t.files.set(`${T}/wf-validate.yml`, "same\n");
    t.files.set(".github/workflows/wf-validate.yml", "same\r\n");
    t.files.set(".github/workflows/old.yml", "x");
    return t;
}

test("違いを表示し、確認のうえ、新規と差分を上書きする（CR の違いは無視）", async () => {
    const t = setup();
    t.files.set(`${T}/wf-metasync.yml`, "b\n");
    t.files.set(".github/workflows/wf-metasync.yml", "a\n");
    assert.equal(await runUpdateWorkflows([], t.box, deps, answers("yes", "yes")), 0);
    assert.equal(t.files.get(".github/workflows/wf-release.yml"), "new\n");
    assert.equal(t.files.get(".github/workflows/wf-metasync.yml"), "b\n");
    assert.equal(t.files.get(".github/workflows/wf-validate.yml"), "same\r\n");
    const text = t.err.join("\n");
    assert.match(text, /雛形にないワークフロー.*old\.yml/);
    assert.match(text, /^\+b$/m);
});

test("--check は確認なしで、違えば 1・変更しない", async () => {
    const t = setup();
    assert.equal(await runUpdateWorkflows(["--check"], t.box, deps, answers()), 1);
    assert.equal(t.files.has(".github/workflows/wf-release.yml"), false);
});

test("最新なら 0", async () => {
    const t = setup();
    t.files.delete(`${T}/wf-release.yml`);
    assert.equal(await runUpdateWorkflows(["--check"], t.box, deps, answers()), 0);
});

test("N なら何も変えない。AI 操作で答えがなければ 20", async () => {
    const t = setup();
    assert.equal(await runUpdateWorkflows([], t.box, deps, answers("yes", "no")), 1);
    assert.equal(t.files.has(".github/workflows/wf-release.yml"), false);
    assert.equal(await runUpdateWorkflows([], setup().box, deps, answers("need")), 20);
});

test("環境ブランチ・force-* の外では動かない", async () => {
    assert.equal(await runUpdateWorkflows(["--check"], setup("staging").box, deps, answers()), 1);
    assert.equal(
        await runUpdateWorkflows(
            ["--check"],
            withOrigin(setup().box, "https://github.com/acme/x.git"),
            deps,
            answers(),
        ),
        1,
    );
});

test("--remove: 雛形にないものだけ、2 回の確認のあとで消す", async () => {
    const t = setup();
    assert.equal(await runUpdateWorkflows(["--remove", "old.yml"], t.box, deps, answers("yes", "yes")), 0);
    assert.equal(t.files.has(".github/workflows/old.yml"), false);
    const u = setup();
    assert.equal(await runUpdateWorkflows(["--remove", "wf-validate.yml"], u.box, deps, answers("yes", "yes")), 1);
    assert.equal(u.files.has(".github/workflows/wf-validate.yml"), true);
    assert.equal(await runUpdateWorkflows(["--remove", "../x.yml"], setup().box, deps, answers("yes", "yes")), 1);
    assert.equal(await runUpdateWorkflows(["--check", "--remove", "old.yml"], setup().box, deps, answers()), 1);
});
