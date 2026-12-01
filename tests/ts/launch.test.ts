// 受け渡しのテスト（src/core/delegate.ts・src/io/pinned-project.ts・src/launch.ts。doc/rebuild-design.md 4.2）。
// 最後の 2 つは本物の起動: 組み立てた結果を偽の「中の版」としてプロジェクトに置き、全体の入口から動かす（先に npm run build が要る）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { decidePlan, PACKAGE_NAME, type PinFacts } from "../../src/core/delegate.ts";
import { CTRL_C } from "../../src/io/keys.ts";
import { readVersion } from "../../src/io/package-version.ts";
import { findPinnedProject } from "../../src/io/pinned-project.ts";
import { DELEGATED, type LaunchContext, launch } from "../../src/launch.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const globalEntry = realpathSync(join(root, "bin", "sft.js"));
const base = realpathSync(mkdtempSync(join(tmpdir(), "sft-launch-")));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

/** フォルダのコピー。fs.cpSync は、Windows の日本語のパスで黙って失敗する・落ちるので使わない */
function copyFolder(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const item of readdirSync(from, { withFileTypes: true })) {
    if (item.isDirectory()) copyFolder(join(from, item.name), join(to, item.name));
    else copyFileSync(join(from, item.name), join(to, item.name));
  }
}

type ProjectShape = { wanted?: string; locked?: string | null; installed?: string | null };

/** 版を固定したプロジェクトを作る。戻り値は、2 つ下のフォルダと、中の版の入口 */
function makeProject(name: string, { wanted = "9.9.9", locked = "9.9.9", installed = "9.9.9" }: ProjectShape = {}) {
  const project = join(base, name);
  const tools = join(project, "sf-tools");
  const deep = join(project, "force-app", "main");
  mkdirSync(deep, { recursive: true });
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, "package.json"), JSON.stringify({ dependencies: { [PACKAGE_NAME]: wanted } }));
  if (locked !== null) {
    writeFileSync(
      join(tools, "package-lock.json"),
      JSON.stringify({ packages: { [`node_modules/${PACKAGE_NAME}`]: { version: locked } } }),
    );
  }
  const inner = join(tools, "node_modules", ...PACKAGE_NAME.split("/"));
  const install = (version: string) => {
    mkdirSync(join(inner, "bin"), { recursive: true });
    copyFileSync(join(root, "bin", "sft.js"), join(inner, "bin", "sft.js"));
    copyFolder(join(root, "dist"), join(inner, "dist"));
    writeFileSync(join(inner, "package.json"), JSON.stringify({ name: PACKAGE_NAME, version, type: "module" }));
  };
  if (installed !== null) install(installed);
  return { project, tools, deep, entry: join(inner, "bin", "sft.js"), install };
}

const facts = (partial: Partial<PinFacts>): PinFacts => ({
  folder: "p/sf-tools",
  wanted: "1.2.0",
  locked: "1.2.0",
  installed: "1.2.0",
  entry: "p/entry.js",
  ...partial,
});

test("判定: 固定がなければ自分・そろっていれば渡す・違えば入れる・壊れていれば止まる", () => {
  assert.deepEqual(decidePlan(null), { kind: "self" });
  assert.deepEqual(decidePlan(facts({})), { kind: "delegate", entry: "p/entry.js" });
  for (const partial of [{ installed: null, entry: null }, { installed: "1.1.0" }, { entry: null }]) {
    assert.equal(decidePlan(facts(partial)).kind, "install", JSON.stringify(partial));
  }
  assert.equal(decidePlan(facts({ locked: null })).kind, "broken");
  assert.equal(decidePlan(facts({ wanted: "1.3.0" })).kind, "broken");
  assert.equal(decidePlan(facts({ wanted: "file:../x.tgz" })).kind, "delegate");
});

test("探す: 下のフォルダからも見つける。package.json のない sf-tools/（今の force-*）は、固定なし", () => {
  const made = makeProject("探す 日本語 #1 %25");
  const found = findPinnedProject(made.deep);
  assert.equal(found?.folder, made.tools);
  assert.equal(found?.installed, "9.9.9");
  assert.equal(found?.entry, made.entry);
  const plain = join(base, "plain");
  mkdirSync(join(plain, "sf-tools", "release"), { recursive: true });
  assert.equal(findPinnedProject(plain), null);
});

function context(cwd: string, keys: string[] = [], env: NodeJS.ProcessEnv = {}, argv: string[] = ["--version"]) {
  const fake = fakeToolbox(undefined, keys);
  const loaded: string[] = [];
  const value: LaunchContext = {
    argv,
    selfEntry: globalEntry,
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

test("固定がなければ自分で動く。固定があれば渡して、中の版の終了コードを返し、印の環境変数を入れる", async () => {
  const self = context(base);
  assert.equal(await launch(self.value), 0);
  assert.deepEqual(self.fake.out, [readVersion()]);
  assert.deepEqual(self.loaded, []);

  const made = makeProject("渡す");
  const handed = context(made.deep);
  assert.equal(await launch(handed.value), 7);
  assert.deepEqual(handed.loaded, [made.entry]);
  assert.equal(handed.env[DELEGATED], made.entry);
});

test("渡された側は、もう一度探さない。印の環境変数はすぐ消す（子のプロセスに残さない）", async () => {
  const made = makeProject("受ける");
  const c = context(made.deep, [], { [DELEGATED]: globalEntry });
  assert.equal(await launch(c.value), 0);
  assert.deepEqual(c.loaded, []);
  assert.equal(DELEGATED in c.env, false);
  // ほかの入口あての印（親のプロセスから残ったもの）は、無視して探す
  const other = context(made.deep, [], { [DELEGATED]: "別の入口" });
  assert.equal(await launch(other.value), 7);
});

test("壊れた固定（ロックがない・JSON でない）は、自分の版で動かずに止まる", async () => {
  const noLock = makeProject("ロックなし", { locked: null });
  const badJson = makeProject("壊れ");
  writeFileSync(join(badJson.tools, "package.json"), "{ broken");
  for (const made of [noLock, badJson]) {
    const c = context(made.deep);
    assert.equal(await launch(c.value), 1);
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

test("版が違うとき、人が N・q・入力なしなら 1、Ctrl+C なら 130。入れない", async () => {
  const made = makeProject("断る", { installed: null });
  for (const [keys, code] of [
    [["n"], 1],
    [["q"], 1],
    [[], 1],
    [[CTRL_C], 130],
  ] as [string[], number][]) {
    const c = context(made.deep, [...keys]);
    assert.equal(await launch(c.value), code);
    assert.equal(c.fake.calls.length, 0);
    assert.deepEqual(c.loaded, []);
  }
});

test("Y なら npm ci で入れて、そろったら渡す。そろわなければ、渡さずに止まる", async () => {
  const made = makeProject("入れる", { installed: null });
  const ok = context(made.deep, ["y"]);
  ok.fake.box.run = async (command, args) => {
    assert.equal(command, "npm");
    assert.deepEqual(args.slice(0, 3), ["ci", "--prefix", made.tools]);
    assert.ok(args.includes("--ignore-scripts"));
    made.install("9.9.9");
    return result();
  };
  assert.equal(await launch(ok.value), 7);
  assert.deepEqual(ok.loaded, [made.entry]);

  for (const response of [result({ code: 1 }), result()]) {
    const broken = makeProject(`入らない-${response.code}`, { installed: null });
    const c = context(broken.deep, ["y"]);
    c.fake.box.run = async () => response;
    assert.equal(await launch(c.value), 1);
    assert.deepEqual(c.loaded, []);
  }
});

/** CI や AI の端末の印を引き継がずに、本物の Node で全体の入口を動かす */
const quietEnv = { ...process.env, GITHUB_ACTIONS: "", SF_TOOLS_AI: "", [DELEGATED]: "" };

test("本物の起動: プロジェクトの下から動かすと、中の版が動き、終了コードも返る", async () => {
  const made = makeProject("本物 日本語 #1 %", { installed: "9.9.9" });
  const options = { cwd: made.deep, env: { ...quietEnv, SFT_DEBUG: "1" } };
  const { stdout, stderr } = await exec(process.execPath, [globalEntry, "--version"], options);
  assert.equal(stdout.trim(), "9.9.9");
  assert.equal(stderr.split("[受け渡し]").length, 2, "受け渡しは 1 回だけ");
  await assert.rejects(exec(process.execPath, [globalEntry, "nosuch"], options), { code: 1 });
});

test("本物の起動: 固定のない場所では全体の版が動く。版が違えば、入力なしでは入れずに 1", async () => {
  const outside = await exec(process.execPath, [globalEntry, "--version"], { cwd: base, env: quietEnv });
  assert.equal(outside.stdout.trim(), readVersion());
  const made = makeProject("本物の違い", { installed: "9.9.8" });
  const running = exec(process.execPath, [globalEntry, "--version"], { cwd: made.deep, env: quietEnv, timeout: 20_000 });
  running.child.stdin?.end();
  await assert.rejects(running, (error: { code?: number; stdout?: string; stderr?: string }) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.match(error.stderr ?? "", /固定した版/);
    return true;
  });
});
