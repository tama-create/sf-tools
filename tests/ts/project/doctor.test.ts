import assert from "node:assert/strict";
import { test } from "node:test";
import { javaMajor, runDoctor } from "../../../src/core/project/doctor.ts";
import { HOOK_ENTRY, hookScript } from "../../../src/core/project/hook-install.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

type World = { branch?: string; sfCode?: number; java?: string | null; npm?: number };

function respond(w: World) {
    return (c: Call) => {
        if (c.command === "git" && c.args[0] === "symbolic-ref")
            return w.branch === undefined ? result({ code: 1 }) : result({ stdout: `${w.branch}\n` });
        if (c.command === "sf") return result({ code: w.sfCode ?? 0 });
        if (c.command.endsWith("java")) {
            if (w.java === null) throw new Error("ENOENT");
            return result({ stderr: w.java ?? 'openjdk version "17.0.2" 2022-01-18' });
        }
        if (c.command === "npm") return result({ code: w.npm ?? 0 });
        return result({ code: 1 });
    };
}

function setup(w: World, env: Record<string, string> = {}) {
    const t = fakeToolbox(respond(w), [], env);
    t.files.set("sf-tools/config/metadata.txt", "");
    t.files.set("sf-tools/config/branches.txt", "");
    t.files.set("tpl/deploy-target.txt", "D");
    t.files.set("tpl/remove-target.txt", "R");
    t.files.set("tpl/README.md", "M");
    const mtimes = new Map<string, number>();
    const made: string[] = [];
    const deps = {
        releaseTemplateDir: "tpl",
        mtime: (p: string) => mtimes.get(p) ?? 0,
        nodePath: "/usr/bin/node",
        makeExecutable: (p: string) => void made.push(p),
        platform: "linux",
        sfBrokenMark: "/home/u/.sf-tools-sf-broken",
        isExecutable: () => false,
    };
    return { t, deps, mtimes, made };
}

test("javaMajor", () => {
    assert.equal(javaMajor('java version "1.8.0_351"'), 8);
    assert.equal(javaMajor('openjdk version "17.0.21.0.2"'), 17);
    assert.equal(javaMajor('Picked up JAVA_TOOL_OPTIONS: x\nopenjdk version "17-ea"'), 17);
    assert.equal(javaMajor("nothing"), null);
});

test("設定ファイルがなければ 1", async () => {
    const { t, deps } = setup({});
    t.files.delete("sf-tools/config/branches.txt");
    assert.equal(await runDoctor([], t.box, deps), 1);
});

test("作業ブランチ: release/<ブランチ>/ を作り、あるものは上書きしない", async () => {
    const { t, deps } = setup({ branch: "JOB-1" });
    t.files.set("sf-tools/release/JOB-1/README.md", "mine");
    assert.equal(await runDoctor([], t.box, deps), 0);
    assert.equal(t.files.get("sf-tools/release/JOB-1/deploy-target.txt"), "D");
    assert.equal(t.files.get("sf-tools/release/JOB-1/README.md"), "mine");
    assert.equal(t.files.get("sf-tools/release/branch_name.txt"), "JOB-1\n");
});

test("main・detached HEAD では release/<ブランチ>/ を作らない", async () => {
    const a = setup({ branch: "main" });
    assert.equal(await runDoctor([], a.t.box, a.deps), 0);
    assert.equal(a.t.files.has("sf-tools/release/branch_name.txt"), false);
    const b = setup({});
    assert.equal(await runDoctor([], b.t.box, b.deps), 0);
    assert.match(b.t.err.join("\n"), /detached HEAD/);
});

test("sf の終了コードが 0 でない・Java が古い・見つからないときは警告だけ", async () => {
    const a = setup({ sfCode: 1, java: 'openjdk version "11.0.17"' });
    assert.equal(await runDoctor([], a.t.box, a.deps), 0);
    const text = a.t.err.join("\n");
    assert.match(text, /終了コードが 0 ではありません/);
    assert.match(text, /Java 11 が使われます/);
    const b = setup({ java: null });
    assert.equal(await runDoctor([], b.t.box, b.deps), 0);
    assert.match(b.t.err.join("\n"), /Java が見つかりません/);
});

test("Actions 上・SF_TOOLS_SKIP_JAVA_CHECK=1 では sf・Java を確かめない", async () => {
    const a = setup({ branch: "main" }, { GITHUB_ACTIONS: "true" });
    await runDoctor([], a.t.box, a.deps);
    assert.equal(
        a.t.calls.some((c) => c.command === "sf" || c.command.endsWith("java")),
        false,
    );
    const b = setup({ branch: "main" }, { SF_TOOLS_SKIP_JAVA_CHECK: "1" });
    await runDoctor([], b.t.box, b.deps);
    assert.equal(
        b.t.calls.some((c) => c.command.endsWith("java")),
        false,
    );
});

test("入れ替えが途中で切れた印を表示する（制御文字は除く）", async () => {
    const { t, deps } = setup({ branch: "main" });
    t.files.set(deps.sfBrokenMark, "/x/cli\u001b[31m\n");
    await runDoctor([], t.box, deps);
    assert.match(t.err.join("\n"), /\/x\/cli\[31m/);
});

test("フック: 入口があり、違えば入れ直す。同じなら触らない。入口がなければ入れない", async () => {
    const a = setup({ branch: "main" });
    a.t.files.set(".git/HEAD", "");
    a.t.files.set(HOOK_ENTRY, "");
    await runDoctor([], a.t.box, a.deps);
    assert.deepEqual(a.made, [".git/hooks/pre-commit", ".git/hooks/pre-push"]);
    const b = setup({ branch: "main" });
    b.t.files.set(".git/HEAD", "");
    b.t.files.set(HOOK_ENTRY, "");
    b.t.files.set(".git/hooks/pre-commit", hookScript("pre-commit", "/usr/bin/node"));
    b.t.files.set(".git/hooks/pre-push", hookScript("pre-push", "/usr/bin/node"));
    await runDoctor([], b.t.box, b.deps);
    assert.deepEqual(b.made, []);
    const c = setup({ branch: "main" });
    c.t.files.set(".git/HEAD", "");
    await runDoctor([], c.t.box, c.deps);
    assert.equal(c.t.files.has(".git/hooks/pre-push"), false);
});

test("npm install: package.json があり、node_modules が古いときだけ", async () => {
    const a = setup({ branch: "main" });
    a.t.files.set("package.json", "{}");
    a.mtimes.set("package-lock.json", 10);
    a.mtimes.set("node_modules/.package-lock.json", 10);
    await runDoctor([], a.t.box, a.deps);
    assert.equal(
        a.t.calls.some((c) => c.command === "npm"),
        false,
    );
    const b = setup({ branch: "main", npm: 1 });
    b.t.files.set("package.json", "{}");
    b.mtimes.set("package-lock.json", 10);
    b.mtimes.set("node_modules/.package-lock.json", 5);
    assert.equal(await runDoctor([], b.t.box, b.deps), 0);
    assert.match(b.t.err.join("\n"), /npm install に失敗しました/);
});

test("Java: 成功を記録し、同じ java・PATH なら 24 時間は確かめない。古い・違う記録・失敗は確かめる", async () => {
    const NOW = new Date(2026, 11, 1, 9, 5, 7).getTime();
    const STAMP = "/home/u/.sf-tools-java-check";
    const javaCalls = (s: ReturnType<typeof setup>) => s.t.calls.filter((c) => c.command.endsWith("java")).length;
    const s = setup({ branch: "main" }, { PATH: "/bin" });
    const deps = { ...s.deps, javaCheckStamp: STAMP };
    await runDoctor([], s.t.box, deps);
    assert.equal(s.t.files.get(STAMP), "java\n/bin");
    s.mtimes.set(STAMP, NOW - 3600_000);
    await runDoctor([], s.t.box, deps);
    assert.equal(javaCalls(s), 1);
    s.mtimes.set(STAMP, NOW - 86_400_000);
    await runDoctor([], s.t.box, deps);
    assert.equal(javaCalls(s), 2);
    s.t.files.set(STAMP, "/other/java\n/bin");
    s.mtimes.set(STAMP, NOW);
    await runDoctor([], s.t.box, deps);
    assert.equal(javaCalls(s), 3);
    const old = setup({ branch: "main", java: 'openjdk version "11.0.17"' });
    await runDoctor([], old.t.box, { ...old.deps, javaCheckStamp: STAMP });
    assert.equal(old.t.files.has(STAMP), false);
});

test("共有の道具をつなげたら npm install しない。つなげなければ、今までどおり npm install", async () => {
    for (const [linked, npmRuns] of [
        [true, 0],
        [false, 1],
    ] as const) {
        const s = setup({ branch: "feature/x" });
        s.t.files.set("package.json", "{}");
        assert.equal(await runDoctor([], s.t.box, { ...s.deps, linkTools: async () => linked }), 0);
        assert.equal(s.t.calls.filter((c) => c.command === "npm").length, npmRuns, String(linked));
    }
});
