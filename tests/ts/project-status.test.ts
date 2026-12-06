// sft project status のテスト（src/core/project-status.ts・src/core/diag.ts）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runDiag } from "../../src/core/diag.ts";
import { orgKindLabel, runProjectStatus, tierSwitchWfProblems, tierWfBlock } from "../../src/core/project-status.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

const T = "tpl";
const deps = { folderName: "force-x", templateDir: T };
const BLOCK = "  # >>> sf-tools: tier-switch v1\n  run: check\n  # <<< sf-tools: tier-switch v1\n";
const GOOD_WF = `jobs:\n${BLOCK}  # sf-tools: tier-check\n`;

type World = {
  vars: Record<string, string>;
  secrets: string[];
  branches: string[];
  workflows: string[];
  rulesets: Record<string, { name: string; checks: string[]; include?: string[] }>;
  originMain: Record<string, string>;
  remoteHeads: string[];
  fetchFails?: boolean;
};

function world(partial: Partial<World> = {}): World {
  return {
    vars: {
      SLACK_CHANNEL_ID: "C1",
      SF_USERNAME_PROD: "u@x",
      SF_INSTANCE_URL_PROD: "https://login.salesforce.com",
      SF_ORG_ID_PROD: "00D1",
      SF_ORG_KIND_PROD: "production",
      SF_ORG_NAME_PROD: "Acme",
    },
    secrets: ["PAT_TOKEN", "SLACK_BOT_TOKEN", "SF_PRIVATE_KEY", "SF_CONSUMER_KEY_PROD"],
    branches: ["main"],
    workflows: ["wf-metasync.yml", "wf-release.yml", "wf-sequence.yml", "wf-validate.yml"],
    rulesets: { "1": { name: "protect-main", checks: ["対象ファイル確認", "デプロイ検証", "順序チェック"] } },
    originMain: {
      "sf-tools/config/branches.txt": "main\n",
      ".github/workflows/wf-release.yml": GOOD_WF,
      ".github/workflows/wf-validate.yml": GOOD_WF,
      ".github/workflows/wf-metasync.yml": "run: sf-metasync.sh\n# git push は sf-metasync.sh\n",
    },
    remoteHeads: [],
    ...partial,
  };
}

function respond(w: World) {
  return (c: Call) => {
    const a = c.args;
    if (c.command === "git") {
      if (a[0] === "remote") return result({ stdout: "https://github.com/acme/force-x.git\n" });
      if (a[0] === "fetch") return result({ code: w.fetchFails ? 1 : 0 });
      if (a[0] === "show") {
        const text = w.originMain[String(a[1]).replace(/^origin\/main:/, "")];
        return text === undefined ? result({ code: 128 }) : result({ stdout: text });
      }
      if (a[0] === "ls-remote") return result({ code: w.remoteHeads.includes(String(a[4])) ? 0 : 2 });
      return result();
    }
    const joined = a.join(" ");
    if (a[0] === "variable" && a[1] === "get") {
      const v = w.vars[String(a[2])];
      return v === undefined ? result({ code: 1 }) : result({ stdout: `${v}\n` });
    }
    if (a[0] === "variable" && a[1] === "list") return result({ stdout: Object.keys(w.vars).join("\n") });
    if (a[0] === "secret") return result({ stdout: w.secrets.join("\n") });
    if (a[0] === "repo") return result({ stdout: "{}" });
    if (a[0] === "run") return result({ stdout: "completed success 2026-12-01T10:20:30Z\n" });
    if (joined.includes("/branches")) return result({ stdout: w.branches.join("\n") });
    if (joined.includes("/contents/")) return result({ stdout: w.workflows.join("\n") });
    const one = joined.match(/rulesets\/(\d+)/);
    if (one) {
      const rs = w.rulesets[one[1] as string];
      if (!rs) return result({ code: 1 });
      return result({ stdout: (joined.includes("include") ? (rs.include ?? []) : rs.checks).join("\n") });
    }
    if (joined.includes("/rulesets")) {
      return result({
        stdout: Object.entries(w.rulesets)
          .map(([id, r]) => `${id} ${r.name}`)
          .join("\n"),
      });
    }
    return result({ code: 1 });
  };
}

function setup(w: World, local = "main\n") {
  const t = fakeToolbox(respond(w));
  t.files.set("sf-tools/config/branches.txt", local);
  t.files.set(`${T}/wf-release.yml`, GOOD_WF);
  t.files.set(`${T}/wf-validate.yml`, GOOD_WF);
  return t;
}

test("そろっていれば 0。接続先・組織・確認日時の既定を表示する", async () => {
  const t = setup(world());
  assert.equal(await runProjectStatus([], t.box, deps), 0);
  const text = t.err.join("\n");
  assert.match(text, /リポジトリ: acme\/force-x/);
  assert.match(text, /✓ セットアップに、不足はありません。/);
  assert.match(text, /main {5}→ https:\/\/login\.salesforce\.com/);
  assert.match(text, /種類: 本番 \/ ユーザー: u@x/);
  assert.match(text, /組織: Acme（ID 00D1）\/ 最終確認: 不明/);
  assert.match(text, /有効な段階: main$/m);
  assert.match(text, /直近の実行は、成功です（2026-12-01 10:20 UTC）/);
  assert.doesNotMatch(text, /WARNING|ERROR/);
});

test("force-* の外・origin が GitHub でなければ止める", async () => {
  const t = setup(world());
  assert.equal(await runProjectStatus([], t.box, { ...deps, folderName: "x" }), 1);
  assert.match(t.err.join("\n"), /force-\* ディレクトリ内で実行してください/);
  assert.equal(await runProjectStatus(["--bad"], t.box, deps), 1);
});

test("本番が main 以外・同じ組織・不足は 1。未接続の段階も表示する", async () => {
  const w = world({ branches: ["main", "staging"] });
  Object.assign(w.vars, {
    SF_USERNAME_STG: "s@x",
    SF_INSTANCE_URL_STG: "https://test.salesforce.com",
    SF_ORG_ID_STG: "00D1",
    SF_ORG_KIND_STG: "production",
  });
  const t = setup(w, "main\nstaging\ndevelop\n");
  assert.equal(await runProjectStatus([], t.box, deps), 1);
  const text = t.err.join("\n");
  assert.match(text, /staging は、main と、同じ組織につながっています/);
  assert.match(text, /\[ERROR\] {3}staging が、Salesforce の本番組織につながっています/);
  assert.match(text, /develop {2}→ （未接続）/);
  assert.match(text, /✗ SF_CONSUMER_KEY_STG がありません/);
  assert.match(text, /直し方: force-\* の中で sft project add-tier develop/);
});

test("段階の切り替え: 無効の段階の残り・名前でない行・SF_TOOLS_BRANCH・workflow の非対応", async () => {
  const w = world({ remoteHeads: ["staging"] });
  w.secrets.push("SF_CONSUMER_KEY_STG");
  w.vars.SF_TOOLS_BRANCH = "feature";
  w.rulesets["2"] = { name: "protect-staging", checks: [], include: ["refs/heads/staging"] };
  w.originMain["sf-tools/config/branches.txt"] = "main\nfoo\ndevelop\n";
  w.originMain[".github/workflows/wf-propagate.yml"] = "x";
  const t = setup(w);
  assert.equal(await runProjectStatus([], t.box, deps), 1);
  const text = t.err.join("\n");
  assert.match(text, /「foo」は、段階の名前/);
  assert.match(text, /develop は段階として無効です/);
  assert.match(text, /staging ブランチは残っています/);
  assert.match(text, /staging の接続情報が残っています/);
  assert.match(text, /staging を対象にする Ruleset が残っています: protect-staging/);
  assert.match(text, /対応していません（または、雛形と違います）: wf-propagate\.yml$/m);
  assert.match(text, /SF_TOOLS_BRANCH が「feature」です/);
});

test("fetch の失敗・origin/main に branches.txt がない は WARNING で続ける", async () => {
  const t = setup(world({ fetchFails: true }));
  assert.equal(await runProjectStatus([], t.box, deps), 0);
  assert.match(t.err.join("\n"), /段階の切り替えの診断を省きます/);
  const w = world();
  delete w.originMain["sf-tools/config/branches.txt"];
  const t2 = setup(w);
  assert.equal(await runProjectStatus([], t2.box, deps), 0);
  assert.match(t2.err.join("\n"), /origin\/main に sf-tools\/config\/branches\.txt がありません/);
});

test("診断: 一覧を読めないときは ？ で数えない。Ruleset の名前の違いは ✗", async () => {
  const w = world();
  w.rulesets["1"] = { name: "protect-main", checks: ["validate / 対象ファイル確認"] };
  const t = setup(w);
  assert.equal(await runDiag(t.box, "acme/force-x", ["main"]), 1);
  assert.match(t.err.join("\n"), /余分: validate \/ 対象ファイル確認 \/ 足りない: 対象ファイル確認・デプロイ検証・順序チェック/);
  const down = fakeToolbox(() => result({ code: 1 }));
  assert.equal(await runDiag(down.box, "acme/force-x", ["main"]), 1); // リポジトリがない、だけが不足
  assert.match(down.err.join("\n"), /？ Secrets の一覧を、確認できませんでした/);
});

test("判定の部品: tierWfBlock・orgKindLabel・tierSwitchWfProblems", async () => {
  assert.equal(tierWfBlock(`a\n${BLOCK}b\n`), "# >>> sf-tools: tier-switch v1\nrun: check\n# <<< sf-tools: tier-switch v1");
  assert.equal(tierWfBlock("no"), "");
  assert.equal(orgKindLabel("sandbox"), "Sandbox");
  assert.equal(orgKindLabel("x"), "種類を判定できません");
  const w = world();
  w.originMain[".github/workflows/wf-metasync.yml"] = "run: sf-metasync.sh\n  git push\n";
  w.originMain[".github/workflows/wf-validate.yml"] = BLOCK;
  const t = setup(w);
  assert.deepEqual(await tierSwitchWfProblems(t.box, T), ["wf-validate.yml", "wf-metasync.yml"]);
});

test("tierSwitchWfProblems: sft 版の雛形（templates-ts/ の実物）は、対応している扱い。印のないシェル版は、これまでどおり対応していない扱い", async () => {
  const dir = new URL("../../templates-ts/.github/workflows/", import.meta.url);
  const real = (f: string): string => readFileSync(new URL(f, dir), "utf8");
  const t = fakeToolbox((c) => {
    const a = c.args.join(" ");
    const m = /^show origin\/main:\.github\/workflows\/(.+)$/.exec(a);
    if (c.command === "git" && m) {
      if (m[1] === "wf-shell.yml") return result({ stdout: "run: sf-metasync.sh\n" });
      return result({ stdout: real(m[1] as string) });
    }
    return result({ code: 1 });
  });
  assert.deepEqual(await tierSwitchWfProblems(t.box, "/ない"), []);
  const old = fakeToolbox((c) =>
    c.command === "git" && c.args.join(" ").includes("wf-metasync.yml") ? result({ stdout: "x: 1\n" }) : result({ code: 1 }),
  );
  assert.ok((await tierSwitchWfProblems(old.box, "/ない")).includes("wf-metasync.yml"));
});

test("tierSwitchWfProblems: 印のあるシェル版の yml は、シェル版の雛形と比べて対応している扱い（sft 版の雛形が既定でも）。run 以外の check-branch の文字は対応と見なさない", async () => {
  const shellDir = "/shell";
  const w = world();
  w.originMain[".github/workflows/wf-release.yml"] = `${BLOCK}# sf-tools: tier-check\n`;
  w.originMain[".github/workflows/wf-validate.yml"] = `${BLOCK}# sf-tools: tier-check\n`;
  w.originMain[".github/workflows/wf-metasync.yml"] = "run: sf-metasync.sh\n";
  const t = setup(w);
  t.files.set(`${shellDir}/wf-release.yml`, BLOCK);
  t.files.set(`${shellDir}/wf-validate.yml`, BLOCK);
  assert.deepEqual(await tierSwitchWfProblems(t.box, "/ts-なし", shellDir), []);
  assert.deepEqual(
    await tierSwitchWfProblems(t.box, "/ts-なし"),
    ["wf-release.yml", "wf-validate.yml"],
    "シェル版の雛形がなければ、印のある yml は比べられない",
  );
  const x = world();
  x.originMain[".github/workflows/wf-release.yml"] = '        run: echo "ci check-branch"\n';
  x.originMain[".github/workflows/wf-validate.yml"] = "# $SFT ci check-branch\n";
  x.originMain[".github/workflows/wf-metasync.yml"] = "run: sf-metasync.sh\n";
  assert.deepEqual(await tierSwitchWfProblems(setup(x).box, "/ts-なし"), ["wf-validate.yml"]);
});
