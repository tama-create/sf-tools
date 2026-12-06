import assert from "node:assert/strict";
import { test } from "node:test";
import type { Answer, Ask } from "../../src/core/ai-answers.ts";
import {
  phaseCheckEnv,
  phaseGenFiles,
  phaseProjectInfo,
  phaseRepoCreate,
  phaseSetupBranches,
  rewriteBranches,
} from "../../src/core/create-setup.ts";
import { parseKv } from "../../src/core/create-state.ts";
import { ENV, makeCtx, REPO, stateText } from "./create-fixture.ts";
import { result } from "./fake-toolbox.ts";

const answer =
  (a: Answer): Ask =>
  async () =>
    a;

test("Phase 1: ツール・Java・VS Code の拡張・gh の認証を確かめる。足りなければ、まとめて止める", async () => {
  let s = makeCtx({});
  await phaseCheckEnv(s.ctx);
  assert.match(s.t.err.join("\n"), /✅ node: node 1.0/);
  s = makeCtx({ missing: "sf", java: "11.0.1", ext: "" });
  await assert.rejects(phaseCheckEnv(s.ctx), /不足しています/);
  const text = s.t.err.join("\n");
  assert.match(text, /❌ sf が見つかりません/);
  assert.match(text, /\[ERROR\] Java 11/);
  assert.match(text, /code --install-extension salesforce.salesforcedx-vscode/);
  s = makeCtx({ auth: 1 });
  await assert.rejects(phaseCheckEnv(s.ctx), /gh auth login/);
});

test("Phase 2: 確認と版の選択のあと、状態ファイルを作り直す（開発版は、もう一度確かめる）", async () => {
  let s = makeCtx({}, ["2", "1"], async (_n, q) => (q.includes("開発版") ? "no" : "yes"));
  s.t.files.set(ENV, 'OLD="1"\n');
  await phaseProjectInfo(s.ctx);
  const kv = parseKv(s.t.files.get(ENV) ?? "");
  assert.equal(kv.REPO_FULL_NAME, "acme/force-shop");
  assert.equal(kv.REPO_DIR, REPO);
  assert.equal(kv.SF_TOOLS_BRANCH, "main");
  assert.equal(kv.OLD, undefined);
  s = makeCtx({}, ["2"]);
  await phaseProjectInfo(s.ctx);
  assert.equal(parseKv(s.t.files.get(ENV) ?? "").SF_TOOLS_BRANCH, "development");
  s = makeCtx({}, ["q"]);
  await assert.rejects(phaseProjectInfo(s.ctx), /中断/);
  s = makeCtx({}, [], answer("no"));
  await assert.rejects(phaseProjectInfo(s.ctx), /中断/);
});

test("Phase 3: なければ作ってクローンし、雛形をコピーする（.gitignore・プロジェクト名の置き換え）", async () => {
  const s = makeCtx({});
  s.t.files.set(ENV, stateText);
  await phaseRepoCreate(s.ctx);
  const gh = s.t.calls.filter((c) => c.command === "gh").map((c) => c.args.join(" "));
  assert.ok(gh.includes("repo create acme/force-shop --private"));
  const git = s.t.calls.filter((c) => c.command === "git").map((c) => c.args.join(" "));
  assert.ok(git.includes(`clone -c core.longpaths=true https://github.com/acme/force-shop.git ${REPO}`));
  assert.equal(s.t.files.get(`${REPO}/.gitignore`), "node_modules\n");
  assert.equal(s.t.files.has(`${REPO}/gitignore.template`), false);
  assert.equal(s.t.files.get(`${REPO}/sfdx-project.json`), '{"name":"force-shop"}');
  assert.equal(s.t.files.get(`${REPO}/.github/workflows/wf-release.yml`), "wf");
});

test("Phase 3: ワークフローの雛形（sft 版）があれば、シェル版を上書きして置く。中身がなければ止める", async () => {
  const s = makeCtx({});
  s.t.files.set(ENV, stateText);
  s.t.files.set("/tpl-ts/wf-release.yml", "sft-wf");
  await phaseRepoCreate({ ...s.ctx, deps: { ...s.ctx.deps, workflowsDir: "/tpl-ts" } });
  assert.equal(s.t.files.get(`${REPO}/.github/workflows/wf-release.yml`), "sft-wf");
  const e = makeCtx({});
  e.t.files.set(ENV, stateText);
  await assert.rejects(phaseRepoCreate({ ...e.ctx, deps: { ...e.ctx.deps, workflowsDir: "/ない" } }));
});

test("Phase 3: 既存のクローンは、main にして pull する。別のリポジトリのクローン・.git のないフォルダは止める", async () => {
  let s = makeCtx({ repoExists: true, branch: "admin" });
  s.t.files.set(ENV, stateText);
  s.t.files.set(`${REPO}/.git`, "");
  s.t.files.set(REPO, "");
  await phaseRepoCreate(s.ctx);
  const git = s.t.calls.filter((c) => c.command === "git").map((c) => c.args.join(" "));
  assert.ok(git.includes(`-C ${REPO} checkout main`));
  assert.ok(git.includes(`-C ${REPO} pull --ff-only origin main`));
  assert.ok(!s.t.calls.some((c) => c.args[0] === "repo" && c.args[1] === "create"));
  s = makeCtx({ repoExists: true });
  s.t.files.set(ENV, stateText.replace('GITHUB_OWNER="acme"', 'GITHUB_OWNER="other"').replace("acme/force-shop", "other/force-shop"));
  s.t.files.set(`${REPO}/.git`, "");
  s.t.files.set(REPO, "");
  await assert.rejects(phaseRepoCreate(s.ctx), /クローンではありません/);
  s = makeCtx({ repoExists: true });
  s.t.files.set(ENV, stateText);
  s.t.files.set(REPO, "");
  await assert.rejects(phaseRepoCreate(s.ctx), /Git リポジトリではありません/);
});

test("Phase 4: 設定ファイル（ないものだけ）・release/・.gitmessage と commit.template", async () => {
  const s = makeCtx({});
  s.t.files.set(ENV, stateText);
  s.t.files.set(`${REPO}/sf-tools/config/branches.txt`, "main\nstaging\n");
  await phaseGenFiles(s.ctx);
  assert.equal(s.t.files.get(`${REPO}/sf-tools/config/branches.txt`), "main\nstaging\n");
  assert.equal(s.t.files.get(`${REPO}/sf-tools/config/metadata.txt`), "ApexClass\n");
  assert.equal(s.t.files.get(`${REPO}/.gitmessage`), "# msg\n");
  const cfg = s.t.calls.find((c) => c.args.join(" ") === "config commit.template .gitmessage");
  assert.equal(cfg?.options?.cwd, REPO);
  assert.match(s.t.err.join("\n"), /凍結した入口/);
  // sft の版の固定（sf-tools/package.json と、ロックファイルを作る npm の呼び出し）
  assert.equal(
    s.t.files.get(`${REPO}/sf-tools/package.json`),
    `${JSON.stringify({ private: true, dependencies: { "@tama-create/sf-tools": "0.1.0" } }, null, 2)}\n`,
  );
  const lock = s.t.calls.find((c) => c.command === "npm" && c.args.includes("--package-lock-only"));
  assert.deepEqual(lock?.args, ["install", "--package-lock-only", "--ignore-scripts", "--prefix", "sf-tools"]);
  assert.equal(lock?.options?.cwd, REPO);
});

test("Phase 4: sf-tools/package.json があれば固定しない・開発中の版は固定しない・npm が失敗したら止める", async () => {
  const a = makeCtx({});
  a.t.files.set(ENV, stateText);
  a.t.files.set(`${REPO}/sf-tools/package.json`, "{}");
  a.t.files.set(`${REPO}/sf-tools/package-lock.json`, "{}");
  await phaseGenFiles(a.ctx);
  assert.equal(a.t.files.get(`${REPO}/sf-tools/package.json`), "{}");
  assert.equal(
    a.t.calls.some((c) => c.args.includes("--package-lock-only")),
    false,
  );
  const b = makeCtx({});
  b.t.files.set(ENV, stateText);
  await phaseGenFiles({ ...b.ctx, deps: { ...b.ctx.deps, version: "0.0.0-dev.0" } });
  assert.equal(b.t.files.has(`${REPO}/sf-tools/package.json`), false);
  assert.match(b.t.err.join("\n"), /開発中の版/);
  // npm が失敗したら止める。package.json だけが残っていても、やり直しで、ロックファイルを作る
  const c = makeCtx({ extra: (x) => (x.command === "npm" && x.args.includes("--package-lock-only") ? result({ code: 1 }) : undefined) });
  c.t.files.set(ENV, stateText);
  await assert.rejects(phaseGenFiles(c.ctx), /package-lock\.json の作成に失敗/);
  assert.equal(c.t.files.has(`${REPO}/sf-tools/package.json`), true);
  const d = makeCtx({});
  d.t.files.set(ENV, stateText);
  d.t.files.set(`${REPO}/sf-tools/package.json`, "{}");
  await phaseGenFiles(d.ctx);
  assert.ok(
    d.t.calls.some((x) => x.args.includes("--package-lock-only")),
    "ロックファイルがなければ作る",
  );
});

test("Phase 5: branches.txt は # の行だけを残して書き直し、BRANCH_COUNT を追記する", async () => {
  assert.equal(rewriteBranches("# a\r\nmain\n  # b\nold\n", ["main", "staging"]), "# a\n  # b\n\nmain\nstaging\n");
  assert.equal(rewriteBranches(null, ["main"]), "\nmain\n");
  const s = makeCtx({}, ["1"]);
  s.t.files.set(ENV, stateText);
  s.t.files.set(`${REPO}/sf-tools/config/branches.txt`, "# 段階\nmain\n");
  await phaseSetupBranches(s.ctx);
  assert.equal(s.t.files.get(`${REPO}/sf-tools/config/branches.txt`), "# 段階\n\nmain\nstaging\ndevelop\n");
  assert.equal(parseKv(s.t.files.get(ENV) ?? "").BRANCH_COUNT, "3");
  const q = makeCtx({}, ["q"]);
  q.t.files.set(ENV, stateText);
  await assert.rejects(phaseSetupBranches(q.ctx), /中断/);
});

test("Phase 3〜5: 状態ファイルに値がなければ止める", async () => {
  const s = makeCtx({});
  await assert.rejects(phaseRepoCreate(s.ctx), /REPO_FULL_NAME が未設定/);
  await assert.rejects(phaseGenFiles(s.ctx), /REPO_DIR が未設定/);
});
