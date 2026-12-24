// 受け渡しのテスト（src/core/shared/delegate.ts・src/io/pinned-project.ts・src/launch.ts。doc/design/architecture.md 4.2）。
// 後ろの「本物の起動」は、組み立てた結果を偽の「中の版」としてプロジェクトに置き、本物の Node で動かす（先に npm run build が要る）
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
    copyFileSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { decidePlan, PACKAGE_NAME, type PinFacts, REGISTRY_PREFIX } from "../../src/core/shared/delegate.ts";
import type { Toolbox } from "../../src/core/shared/toolbox.ts";
import { launchInClone } from "../../src/io/job-deps.ts";
import { readVersion } from "../../src/io/package-version.ts";
import { findPinnedProject } from "../../src/io/pinned-project.ts";
import { realToolbox } from "../../src/io/toolbox.ts";
import { DELEGATED, type LaunchContext, launch } from "../../src/launch.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const globalEntry = realpathSync.native(join(root, "bin", "sft.js"));
// CI の Windows の一時フォルダは、短い形の名前（RUNNER~1）で渡されるので、本体と同じ方法で実際の名前にする
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "sft-launch-")));
const links: string[] = [];
after(() => {
    // 中身ごと消さないように、つないだ所を先に外す
    for (const link of links) unlinkSync(link);
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const lockName = `node_modules/${PACKAGE_NAME}`;
const lockText = (version: string) =>
    JSON.stringify({
        packages: {
            [lockName]: { version, resolved: `${REGISTRY_PREFIX}sf-tools-${version}.tgz`, integrity: "sha512-x" },
        },
    });

/** フォルダのコピー。fs.cpSync は、Windows の日本語のパスで黙って失敗する・落ちるので使わない */
function copyFolder(from: string, to: string) {
    mkdirSync(to, { recursive: true });
    for (const item of readdirSync(from, { withFileTypes: true })) {
        if (item.isDirectory()) copyFolder(join(from, item.name), join(to, item.name));
        else copyFileSync(join(from, item.name), join(to, item.name));
    }
}

/** テスト用の本物の git のリポジトリを作る */
function gitInit(folder: string) {
    execFileSync("git", ["init", "-q", folder], { stdio: "pipe" });
}

type ProjectShape = { wanted?: string; locked?: string | null; installed?: string | null };

/** 版を固定した Git のプロジェクトを作る。戻り値は、2 つ下のフォルダと、中の版の入口 */
function makeProject(name: string, { wanted = "9.9.9", locked = "9.9.9", installed = "9.9.9" }: ProjectShape = {}) {
    const project = join(base, name);
    const tools = join(project, "sf-tools");
    const deep = join(project, "force-app", "main");
    mkdirSync(deep, { recursive: true });
    mkdirSync(tools, { recursive: true });
    gitInit(project);
    writeFileSync(join(tools, "package.json"), JSON.stringify({ dependencies: { [PACKAGE_NAME]: wanted } }));
    if (locked !== null) writeFileSync(join(tools, "package-lock.json"), lockText(locked));
    const inner = join(tools, "node_modules", ...PACKAGE_NAME.split("/"));
    const install = (version: string) => {
        mkdirSync(join(inner, "bin"), { recursive: true });
        copyFileSync(join(root, "bin", "sft.js"), join(inner, "bin", "sft.js"));
        copyFolder(join(root, "dist"), join(inner, "dist"));
        writeFileSync(join(inner, "package.json"), JSON.stringify({ name: PACKAGE_NAME, version, type: "module" }));
        writeFileSync(join(tools, "node_modules", ".package-lock.json"), lockText(version));
    };
    if (installed !== null) install(installed);
    return { project, tools, deep, inner, entry: join(inner, "bin", "sft.js"), install };
}

const goodLock = { version: "1.2.0", resolved: `${REGISTRY_PREFIX}sf-tools-1.2.0.tgz`, integrity: "sha512-x" };
const facts = (partial: Partial<PinFacts> = {}): PinFacts => ({
    folder: "p/sf-tools",
    declared: [{ section: "dependencies", value: "1.2.0" }],
    lock: goodLock,
    installed: { name: PACKAGE_NAME, version: "1.2.0" },
    completed: "1.2.0",
    entry: "p/entry.js",
    ...partial,
});

test("引数なしの sft だけが、版をそろえる前に main を取り込む。AI 操作・Actions・中の版の直接起動では、しない", async () => {
    const p = makeProject("sync-main");
    const calls = async (context: Partial<LaunchContext>) => {
        const seen: string[] = [];
        const box: Toolbox = {
            ...fakeToolbox().box,
            run: async (command, args) => {
                seen.push([command, ...args].join(" "));
                return result({ code: 1 });
            },
        };
        const load = async () => 0;
        await launch({ argv: [], selfEntry: globalEntry, cwd: p.deep, env: {}, box, load, ...context });
        return seen.filter((c) => c.includes("symbolic-ref"));
    };
    const [once] = await calls({});
    assert.match(once ?? "", /^git -C .*sync-main symbolic-ref --short HEAD$/);
    assert.deepEqual(await calls({ argv: ["check"] }), []);
    assert.deepEqual(await calls({ env: { SF_TOOLS_AI: "1" } }), []);
    assert.deepEqual(await calls({ env: { GITHUB_ACTIONS: "true" } }), []);
});

test("判定: 固定がなければ自分・そろっていれば渡す・足りなければ入れる", () => {
    assert.deepEqual(decidePlan(null), { kind: "self" });
    assert.deepEqual(decidePlan(facts()), { kind: "delegate", folder: "p/sf-tools", entry: "p/entry.js" });
    const dev = facts({ declared: [{ section: "devDependencies", value: "1.2.0" }] });
    assert.equal(decidePlan(dev).kind, "delegate");
    const needs: Partial<PinFacts>[] = [
        { installed: null, entry: null },
        { installed: { name: PACKAGE_NAME, version: "1.1.0" } },
        { entry: null },
        // npm が入れ終えていない（途中で切れた）
        { completed: null },
        { completed: "1.1.0" },
    ];
    for (const partial of needs) assert.equal(decidePlan(facts(partial)).kind, "install", JSON.stringify(partial));
});

test("判定: 固定の書き方が少しでもおかしければ、止まる（自分の版で動かない）", () => {
    const one = (value: unknown, section = "dependencies") => ({ declared: [{ section, value }] });
    const loose = ["^1.2.0", "~1.2.0", "=1.2.0", "v1.2.0", " 1.2.0", "1.2.0+build.1", ">=1", "latest", "*", ""];
    const other = ["npm:other@1.2.0", "git+https://example.com/x.git", "file:../x.tgz", null, 120];
    const bad: Partial<PinFacts>[] = [
        ...[...loose, ...other].map((value) => one(value)),
        one("1.2.0", "optionalDependencies"),
        one("1.2.0", "peerDependencies"),
        {
            declared: [
                { section: "dependencies", value: "1.2.0" },
                { section: "devDependencies", value: "1.3.0" },
            ],
        },
        one("1.3.0"),
        { lock: null },
        { lock: { ...goodLock, version: 1 } },
        { lock: { ...goodLock, resolved: "https://evil.example.com/sf-tools-1.2.0.tgz" } },
        { lock: { ...goodLock, resolved: "file:../x.tgz" } },
        { lock: { ...goodLock, resolved: `${REGISTRY_PREFIX}../../../other/-/other-1.2.0.tgz` } },
        { lock: { ...goodLock, resolved: `${REGISTRY_PREFIX}sf-tools-1.1.0.tgz` } },
        { lock: { ...goodLock, resolved: undefined } },
        { lock: { ...goodLock, integrity: "" } },
        { installed: { name: "別のパッケージ", version: "1.2.0" } },
    ];
    for (const partial of bad) assert.equal(decidePlan(facts(partial)).kind, "broken", JSON.stringify(partial));
    // 指定と、ロックと、中の版が、同じ値でそろっていても、版の形でなければ止まる
    for (const value of [...loose, "latest", "file:../x.tgz"]) {
        const same = facts({
            ...one(value),
            lock: { ...goodLock, version: value },
            installed: { name: PACKAGE_NAME, version: value },
            completed: value,
        });
        assert.equal(decidePlan(same).kind, "broken", value);
    }
});

test("探す: 下のフォルダからも見つける。package.json のない sf-tools/（今の force-*）は、固定なし", async () => {
    const made = makeProject("探す 日本語 #1 %25");
    const found = await findPinnedProject(made.deep);
    assert.equal(found?.folder, made.tools);
    assert.deepEqual(found?.installed, { name: PACKAGE_NAME, version: "9.9.9" });
    assert.equal(found?.completed, "9.9.9");
    assert.equal(found?.entry, made.entry);
    const plain = join(base, "plain");
    mkdirSync(join(plain, "sf-tools", "release"), { recursive: true });
    gitInit(plain);
    assert.equal(await findPinnedProject(plain), null);
});

test("探す: Git の作業ツリーの外（上の階層）の固定は、使わない", async () => {
    const outer = makeProject("上の階層");
    // 下にある別の Git のリポジトリ（.git がフォルダでも、worktree のファイルでも）
    const nested = join(outer.project, "別の", "リポジトリ");
    mkdirSync(join(nested, "src"), { recursive: true });
    gitInit(nested);
    assert.equal(await findPinnedProject(join(nested, "src")), null);
    assert.equal(await findPinnedProject(nested), null);
    // Git の中でなければ、同じフォルダにあっても使わない
    const noGit = makeProject("Git でない");
    rmSync(join(noGit.project, ".git"), { recursive: true, force: true, maxRetries: 5 });
    assert.equal(await findPinnedProject(noGit.project), null);
});

test("探す: 空の .git のファイルは、作業ツリーの一番上と認めない（上の階層への植え込み）", async () => {
    // 版を固定した形のフォルダと空の .git を置き、その下の、Git でないフォルダから探す
    const planted = makeProject("植え込み");
    rmSync(join(planted.project, ".git"), { recursive: true, force: true, maxRetries: 5 });
    writeFileSync(join(planted.project, ".git"), "");
    const c = context(planted.deep);
    assert.equal(await launch(c.value), 1);
    assert.deepEqual(c.loaded, []);
    assert.deepEqual(c.fake.out, []);
});

test("探す: 固定の指定がなければ git を呼ばない。git が失敗したら止まる", async () => {
    const none = join(base, "git を呼ばない");
    mkdirSync(none, { recursive: true });
    let called = 0;
    const failing = async () => {
        called += 1;
        return result({ code: 128, stderr: "fatal: detected dubious ownership in repository" });
    };
    assert.equal(await findPinnedProject(none, failing), null);
    assert.equal(called, 0);
    const made = makeProject("持ち主が違う");
    await assert.rejects(findPinnedProject(made.deep, failing), /dubious ownership/);
});

test("探す: ジャンクション越しの場所からでも、実際の場所で見つける。中の版がリンクなら、先の場所を入口にする", async () => {
    const made = makeProject("リンク先", { installed: null });
    const outside = join(base, "中の版の実体");
    made.install("9.9.9");
    copyFolder(made.inner, outside);
    rmSync(made.inner, { recursive: true, force: true, maxRetries: 5 });
    symlinkSync(outside, made.inner, "junction");
    links.push(made.inner);
    const link = join(base, "プロジェクトへの近道");
    symlinkSync(made.project, link, "junction");
    links.push(link);
    const found = await findPinnedProject(join(link, "force-app", "main"));
    assert.equal(found?.folder, made.tools);
    assert.equal(found?.entry, join(outside, "bin", "sft.js"));
});

function context(
    cwd: string,
    keys: string[] = [],
    env: NodeJS.ProcessEnv = {},
    argv: string[] = ["--version"],
    selfEntry = globalEntry,
) {
    const fake = fakeToolbox(undefined, keys);
    const loaded: string[] = [];
    const value: LaunchContext = {
        argv,
        selfEntry,
        cwd,
        env,
        box: fake.box,
        load: async (entry) => {
            loaded.push(entry);
            return 7;
        },
    };
    return { value, fake, loaded, env };
}

test("固定がなければ自分で動く。固定があれば渡して、中の版の終了コードを返し、約束の版つきの印を入れる", async () => {
    const self = context(base);
    assert.equal(await launch(self.value), 0);
    assert.deepEqual(self.fake.out, [readVersion()]);
    assert.deepEqual(self.loaded, []);

    const made = makeProject("渡す");
    const handed = context(made.deep);
    assert.equal(await launch(handed.value), 7);
    assert.deepEqual(handed.loaded, [made.entry]);
    assert.equal(handed.env[DELEGATED], `1|${made.entry}`);
});

test("渡された側は、もう一度は渡さない。印はすぐ消す。宛先が違う印は、止まる", async () => {
    const made = makeProject("受ける");
    // 約束の版が新しくても、宛先が自分なら受ける
    for (const version of ["1", "2"]) {
        const c = context(made.deep, [], { [DELEGATED]: `${version}|${globalEntry}` });
        assert.equal(await launch(c.value), 0);
        assert.deepEqual(c.loaded, []);
        assert.equal(DELEGATED in c.env, false);
    }
    if (process.platform === "win32") {
        const c = context(made.deep, [], { [DELEGATED]: `1|${globalEntry.toUpperCase()}` });
        assert.equal(await launch(c.value), 0);
        assert.deepEqual(c.loaded, []);
    }
    for (const marker of ["1|別の入口", "形が違う"]) {
        const c = context(made.deep, [], { [DELEGATED]: marker });
        assert.equal(await launch(c.value), 1, marker);
        assert.deepEqual(c.loaded, []);
        assert.deepEqual(c.fake.out, []);
        assert.equal(DELEGATED in c.env, false);
    }
});

test("壊れた固定（ロックがない・JSON でない・オブジェクトでない）は、自分の版で動かずに止まる", async () => {
    const noLock = makeProject("ロックなし", { locked: null });
    const badJson = makeProject("壊れ");
    writeFileSync(join(badJson.tools, "package.json"), "{ broken");
    const nullJson = makeProject("null");
    writeFileSync(join(nullJson.tools, "package.json"), "null");
    for (const made of [noLock, badJson, nullJson]) {
        const c = context(made.deep);
        assert.equal(await launch(c.value), 1, made.project);
        assert.deepEqual(c.fake.out, []);
        assert.match(c.fake.err[0] ?? "", /^\[ERROR\] /);
    }
});

test("版が違うとき: AI は 20・Actions は 1。どちらも聞かず、入れない", async () => {
    const made = makeProject("違う", { installed: "9.9.8" });
    const cases: [NodeJS.ProcessEnv, string[], number][] = [
        [{ SF_TOOLS_AI: "1" }, ["--version"], 20],
        [{}, ["version", "--ai"], 20],
        [{ GITHUB_ACTIONS: "true" }, ["--version"], 1],
    ];
    for (const [env, argv, code] of cases) {
        const c = context(made.deep, ["y"], env, argv);
        assert.equal(await launch(c.value), code);
        assert.equal(c.fake.prompts.length, 0);
        assert.equal(c.fake.calls.length, 0);
        assert.deepEqual(c.loaded, []);
    }
});

test("中の版を直接起動して版が違うときは、聞かず・入れずに止まる（読み込み済みの古いコードを動かさない）", async () => {
    const made = makeProject("直接", { installed: "9.9.8" });
    const c = context(made.deep, ["y"], {}, ["--version"], made.entry);
    assert.equal(await launch(c.value), 1);
    assert.equal(c.fake.prompts.length, 0);
    assert.equal(c.fake.calls.length, 0);
    assert.deepEqual(c.loaded, []);
    assert.deepEqual(c.fake.out, []);
});

test("中の版の直接起動は、ジャンクション越しの場所からでも、入れずに止まる", async () => {
    const made = makeProject("直接 近道", { installed: "9.9.8" });
    const link = join(base, "直接の近道");
    symlinkSync(made.project, link, "junction");
    links.push(link);
    for (const [cwd, selfEntry] of [
        [join(link, "force-app"), made.entry],
        [made.deep, join(link, "sf-tools", "node_modules", ...PACKAGE_NAME.split("/"), "bin", "sft.js")],
    ] as const) {
        const c = context(cwd, ["y"], {}, ["--version"], selfEntry);
        assert.equal(await launch(c.value), 1);
        assert.equal(c.fake.prompts.length, 0);
        assert.equal(c.fake.calls.length, 0);
        assert.deepEqual(c.fake.out, []);
    }
});

test("入れ直した回に、入った版の入口が自分でも、自分の（古い）コードは動かさない", async () => {
    // 中の版がリンクで、実体がプロジェクトの外にある場合（自分が「中にいる」と分からない形）
    const made = makeProject("実体が外", { installed: "9.9.8" });
    const outside = join(base, "外の実体");
    copyFolder(made.inner, outside);
    const c = context(made.deep, ["y"], {}, ["check"], join(outside, "bin", "sft.js"));
    c.fake.box.run = async () => {
        rmSync(made.inner, { recursive: true, force: true, maxRetries: 5 });
        made.install("9.9.9");
        copyFolder(made.inner, outside);
        rmSync(made.inner, { recursive: true, force: true, maxRetries: 5 });
        symlinkSync(outside, made.inner, "junction");
        links.push(made.inner);
        return result();
    };
    assert.equal(await launch(c.value), 1);
    assert.deepEqual(c.fake.out, []);
    assert.deepEqual(c.loaded, []);
    assert.match(c.fake.err.at(-1) ?? "", /入れ直す前の版/);
});

test("版がそろっていれば、中の入口をジャンクション越しの書き方で起動しても、自分と分かって渡し直さない", async () => {
    // 凍結する入口の realpath と、本体の実際の場所の調べ方が違っても、同じ場所と分かること
    const made = makeProject("そろった直接");
    const link = join(base, "そろった近道");
    symlinkSync(made.project, link, "junction");
    links.push(link);
    const c = context(
        made.deep,
        [],
        {},
        ["--version"],
        join(link, "sf-tools", "node_modules", ...PACKAGE_NAME.split("/"), "bin", "sft.js"),
    );
    assert.equal(await launch(c.value), 0);
    assert.deepEqual(c.loaded, []);
    assert.deepEqual(c.fake.out, [readVersion()]);
});

/** このプロセスの環境変数を一時的に変えて確かめる */
async function withEnv(name: string, value: string, work: () => Promise<void>) {
    const before = process.env[name];
    process.env[name] = value;
    try {
        await work();
    } finally {
        if (before === undefined) delete process.env[name];
        else process.env[name] = before;
    }
}

test("探す: git の環境変数（GIT_DIR・GIT_CEILING_DIRECTORIES）があっても、正しい固定が見つかる", async () => {
    const made = makeProject("環境変数");
    const other = join(base, "別のリポジトリ");
    gitInit(other);
    const settings: [string, string][] = [
        ["GIT_DIR", join(other, ".git")],
        ["GIT_WORK_TREE", other],
        ["GIT_CEILING_DIRECTORIES", made.project],
    ];
    for (const [name, value] of settings) {
        await withEnv(name, value, async () => {
            assert.equal((await findPinnedProject(made.deep))?.folder, made.tools, name);
        });
    }
});

test("探す: git が教える一番上が、今の場所の上になければ、止まる（上の階層の固定を使わない）", async () => {
    const outer = makeProject("外側の固定");
    const inner = join(outer.project, "中の別リポジトリ");
    gitInit(inner);
    const elsewhere = join(base, "よその場所");
    mkdirSync(elsewhere, { recursive: true });
    execFileSync("git", ["-C", inner, "config", "core.worktree", elsewhere], { stdio: "pipe" });
    await assert.rejects(findPinnedProject(inner), /今の場所の上にありません/);
});

test("sft mcp: 版が入っていなくても、質問しない（標準入力は通信路）。入れ方を知らせて 1 で止まる", async () => {
    const made = makeProject("mcp", { installed: null });
    // 入力に「y」を用意しても、読まれない・npm ci は動かない
    const c = context(made.deep, ["y"], {}, ["mcp"]);
    assert.equal(await launch(c.value), 1);
    assert.equal(c.fake.calls.length, 0);
    assert.deepEqual(c.loaded, []);
    const shown = c.fake.err.join("\n");
    assert.match(shown, /入っていません/);
    assert.match(shown, /npm ci --ignore-scripts を実行/);
    assert.ok(!shown.includes("入れますか"), "質問は出さない");
});

test("人が使うときは、聞かずに npm ci で入れて、そろったら渡す。そろわなければ、渡さずに止まる", async () => {
    const made = makeProject("入れる", { installed: null });
    const ok = context(made.deep, [], {}, ["check"]);
    ok.fake.box.run = async (command, args) => {
        assert.equal(command, "npm");
        assert.deepEqual(args.slice(0, 3), ["ci", "--prefix", made.tools]);
        assert.ok(args.includes("--ignore-scripts"));
        made.install("9.9.9");
        return result();
    };
    assert.equal(await launch(ok.value), 7);
    assert.deepEqual(ok.loaded, [made.entry]);
    assert.equal(ok.fake.prompts.length, 0);

    for (const response of [result({ code: 1 }), result()]) {
        const broken = makeProject(`入らない-${response.code}`, { installed: null });
        const c = context(broken.deep, ["y"], {}, ["check"]);
        c.fake.box.run = async () => response;
        assert.equal(await launch(c.value), 1);
        assert.deepEqual(c.loaded, []);
    }
});

test("版と使い方の表示では、固定した版が入っていなくても、npm ci を動かさない。知らせて、自分の版で表示する", async () => {
    const made = makeProject("見るだけ", { installed: "9.0.0" });
    for (const args of [["-v"], ["--version"], ["version"], ["-h"], ["--help"], ["check", "--help"]]) {
        const c = context(made.deep, [], {}, args);
        assert.equal(await launch(c.value), 0, args.join(" "));
        assert.deepEqual(c.loaded, []);
        assert.ok(!c.fake.calls.some((x) => JSON.stringify(x).includes('"ci"')), args.join(" "));
        assert.match(c.fake.err.join("\n"), /使う版は 9\.9\.9 です（入っている版: 9\.0\.0）/);
    }
});

test("npm ci の出力と、失敗の例外の文は、伏せ字にする。分かれて届いても漏れない", async () => {
    const token = `npm_${"a1".repeat(18)}`;
    const chatty = makeProject("出力", { installed: null });
    const c = context(chatty.deep, ["y"], {}, ["check"]);
    c.fake.box.run = async (_command, _args, options) => {
        options?.onChunk?.(`auth ${token.slice(0, 10)}`, "stdout");
        options?.onChunk?.("警告の行\n", "stderr");
        options?.onChunk?.(`${token.slice(10)}\n`, "stdout");
        return result({ code: 1 });
    };
    assert.equal(await launch(c.value), 1);
    assert.ok(!c.fake.err.join("\n").includes(token.slice(10)));
    assert.ok(c.fake.err.includes("auth npm_***masked***"));

    const failing = makeProject("例外", { installed: null });
    const thrown = context(failing.deep, ["y"], {}, ["check"]);
    thrown.fake.box.run = async () => {
        throw new Error(`起動できません: ${token}`);
    };
    assert.equal(await launch(thrown.value), 1);
    assert.equal(thrown.fake.err.at(-1), "[ERROR] 起動できません: npm_***masked***");
});

/** CI や AI の端末の印を引き継がずに、本物の Node で動かす */
// SF_TOOLS_AI: --version が、版の一覧を取るための通信をしないように（AI 操作では、版の 1 行だけ）
const quietEnv = { ...process.env, GITHUB_ACTIONS: "", SF_TOOLS_AI: "1", [DELEGATED]: "" };

test("本物の起動: プロジェクトの下から動かすと、中の版が動き、終了コードも返る", async () => {
    const made = makeProject("本物 日本語 #1 %", { installed: "9.9.9" });
    const options = { cwd: made.deep, env: { ...quietEnv, SFT_DEBUG: "1" } };
    const { stdout, stderr } = await exec(process.execPath, [globalEntry, "--version"], options);
    assert.equal(stdout.trim(), "9.9.9");
    assert.equal(stderr.split("[受け渡し]").length, 2, "受け渡しは 1 回だけ");
    await assert.rejects(exec(process.execPath, [globalEntry, "nosuch"], options), { code: 1 });
});

test("本物の起動: 中の入口を、つないだ場所（別の書き方のパス）から直接起動しても、自分と分かる", async () => {
    const made = makeProject("つなぐ", { installed: "9.9.9" });
    const link = join(base, "link-inner");
    symlinkSync(made.inner, link, "junction");
    links.push(link);
    const options = { cwd: made.deep, env: { ...quietEnv, SFT_DEBUG: "1" } };
    const { stdout, stderr } = await exec(
        process.execPath,
        ["--preserve-symlinks-main", join(link, "bin", "sft.js"), "--version"],
        options,
    );
    assert.equal(stdout.trim(), "9.9.9");
    assert.ok(!stderr.includes("[受け渡し]"), stderr);
});

test("本物の起動: 固定のない場所では全体の版が動く。版が違えば、Actions では入れずに 1", async () => {
    const outside = await exec(process.execPath, [globalEntry, "--version"], { cwd: base, env: quietEnv });
    assert.equal(outside.stdout.trim(), readVersion());
    const made = makeProject("本物の違い", { installed: "9.9.8" });
    const running = exec(process.execPath, [globalEntry, "--version"], {
        cwd: made.deep,
        env: { ...quietEnv, GITHUB_ACTIONS: "true" },
        timeout: 20_000,
    });
    running.child.stdin?.end();
    await assert.rejects(running, (error: { code?: number; stdout?: string; stderr?: string }) => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, "");
        assert.match(error.stderr ?? "", /固定した版/);
        return true;
    });
});

test("sft job のクローン後: 固定した版へ、引数なしで渡す（job の引数は残さない）", async () => {
    const p = makeProject("job-clone");
    const cwd = process.cwd();
    const argv = [...process.argv];
    const delegated = process.env[DELEGATED];
    const loaded: { entry: string; args: string[] }[] = [];
    try {
        process.argv.splice(2, process.argv.length, "job", "--name", "X");
        const code = await launchInClone(fakeToolbox().box, p.project, async (entry) => {
            loaded.push({ entry, args: process.argv.slice(2) });
            return 0;
        });
        assert.equal(code, 0);
        assert.deepEqual(loaded, [{ entry: realpathSync.native(p.entry), args: [] }]);
    } finally {
        process.chdir(cwd);
        process.argv.splice(0, process.argv.length, ...argv);
        if (delegated === undefined) delete process.env[DELEGATED];
        else process.env[DELEGATED] = delegated;
    }
});

/** 作業フォルダに、管理者用のフォルダ（版を固定した本物の git のクローン）を置く */
function adminClone(work: string, name: string) {
    const made = makeProject(`${work}/admin/${name}`);
    execFileSync("git", ["-C", made.project, "remote", "add", "origin", `https://github.com/o/${name}.git`]);
    return made;
}

/** 移る先を集める、起動の組（ファイルと git は本物。GitHub からの取得だけは、呼んだことを集めて、失敗にする。入力は keys） */
function fromOutside(cwd: string, work: string, keys: string[] = [], argv = ["project", "status"]) {
    const c = context(cwd, keys, { SFT_WORK_DIR: join(base, work) }, argv);
    const moved: string[] = [];
    const fetched: string[] = [];
    const real = realToolbox();
    const run: Toolbox["run"] = async (command, args, options) => {
        if (!args.includes("fetch")) return real.run(command, args, options);
        fetched.push(realpathSync.native(args[1] ?? ""));
        return result({ code: 1 });
    };
    c.value.box = { ...c.fake.box, files: real.files, run };
    c.value.chdir = (dir) => moved.push(realpathSync.native(dir));
    return { ...c, moved, fetched };
}

test("sft project の保守: force-* の外で打つと、管理者用のフォルダへ移り、そのプロジェクトの中の版へ渡す", async () => {
    const made = adminClone("保守1", "force-one");
    const c = fromOutside(base, "保守1");
    assert.equal(await launch(c.value), 7);
    assert.deepEqual(c.moved, [made.project]);
    assert.deepEqual(c.loaded, [made.entry]);
    assert.match(c.fake.err.join("\n"), /管理者用のフォルダで実行します: o\/force-one（/);
    // 読み取りだけなら、管理者用のフォルダの中身も変えない
    assert.deepEqual(c.fetched, []);
    // 版の戻し（project upgrade --rollback）は、移ってから、固定した版に渡さず、今の版で動く（固定した版が壊れていても戻せる）
    writeFileSync(join(made.tools, "package-lock.json"), "{ broken");
    const back = fromOutside(base, "保守1", [], ["project", "upgrade", "--rollback"]);
    await launch(back.value);
    assert.deepEqual(back.moved, [made.project]);
    // 変更するものは、始めに、管理者用のフォルダを最新にそろえる。できなければ、知らせて続ける
    assert.deepEqual(back.fetched, [made.project]);
    assert.match(back.fake.err.join("\n"), /\[WARNING\] .*GitHub から取得できませんでした/);
    // すでにその中にいるときも、そろえる（移った知らせは出さない）
    const inside = fromOutside(made.project, "保守1", [], ["project", "upgrade", "--rollback"]);
    await launch(inside.value);
    assert.deepEqual([inside.moved, inside.fetched], [[], [made.project]]);
    assert.doesNotMatch(inside.fake.err.join("\n"), /で実行します/);
    assert.deepEqual(back.loaded, []);
    assert.equal(DELEGATED in back.env, false);
    assert.doesNotMatch(back.fake.err.join("\n"), /JSON として読めません/);
    // AI 操作では、移らずに、確認待ちで止まる
    const ai = fromOutside(base, "保守1");
    ai.env.SF_TOOLS_AI = "1";
    ai.value.box = { ...(ai.value.box as Toolbox), env: (name) => ai.env[name] };
    assert.equal(await launch(ai.value), 20);
    assert.deepEqual(ai.moved, []);
});

test("sft project の保守: 複数あれば番号で選ぶ。q なら、移らず・動かさずに止まる。なければ、確かめてから作る", async () => {
    adminClone("保守2", "force-a");
    const b = adminClone("保守2", "force-b");
    const c = fromOutside(base, "保守2", ["2"]);
    assert.equal(await launch(c.value), 7);
    assert.deepEqual(c.moved, [b.project]);
    assert.deepEqual(c.loaded, [b.entry]);
    assert.match(c.fake.err.join("\n"), /1\) o\/force-a（.*\n.*2\) o\/force-b（/);
    const quit = fromOutside(base, "保守2", ["q"]);
    assert.equal(await launch(quit.value), 1);
    assert.deepEqual([quit.moved, quit.loaded], [[], []]);
    assert.match(quit.fake.err.join("\n"), /中断しました/);
    // どのプロジェクトか分からないフォルダがあれば、残りが 1 つでも、理由を見せて、人が選ぶ
    const only = adminClone("保守3", "force-b");
    const strange = adminClone("保守3", "force-a");
    execFileSync("git", ["-C", strange.project, "remote", "set-url", "origin", "git@github-work:o/force-a.git"]);
    const pick = fromOutside(base, "保守3", ["1"]);
    assert.equal(await launch(pick.value), 7);
    assert.deepEqual(pick.moved, [only.project]);
    assert.match(
        pick.fake.err.join("\n"),
        /どのプロジェクトのものか分からないフォルダがあります.*\n {2}- .*force-a: origin が GitHub のリポジトリではありません[\s\S]*1\) o\/force-b（/,
    );
    const stuck = fromOutside(strange.project, "保守3", [], ["metasync"]);
    assert.equal(await launch(stuck.value), 1);
    assert.deepEqual([stuck.moved, stuck.loaded], [[], []]);
    assert.match(stuck.fake.err.join("\n"), /\[ERROR\] このフォルダが、どのプロジェクトのものか分からない/);
    // なければ、GitHub から探して、作ってよいかを聞く。断れば、何も作らない（gh は偽物）
    for (const [key, code, text] of [
        ["n", 1, /中断しました/],
        ["y", 1, /クローンに失敗しました: me\/force-x/],
    ] as const) {
        const none = fromOutside(base, "保守なし", [key]);
        const git = (none.value.box as Toolbox).run;
        const cloned: string[] = [];
        none.value.box = {
            ...(none.value.box as Toolbox),
            run: async (command, args, options) => {
                if (command === "gh" && args[1] === "user") return result({ stdout: "me\n" });
                if (command === "gh") return result({ stdout: args[0] === "repo" ? "x\n" : "" });
                if (args[0] !== "clone") return git(command, args, options);
                cloned.push(args.at(-2) ?? "");
                return result({ code: 128 });
            },
        };
        assert.equal(await launch(none.value), code);
        assert.deepEqual([none.moved, none.loaded], [[], []]);
        assert.deepEqual(cloned, key === "y" ? ["https://github.com/me/force-x.git"] : []);
        assert.match(none.fake.err.join("\n"), text);
    }
});
