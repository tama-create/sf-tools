// src/core/daily/status.ts と src/commands/status.ts のテスト（VS Code の拡張機能に出す状況: 読み取りだけ・毎回読み直す）
import assert from "node:assert/strict";
import { test } from "node:test";
import { statusCommand } from "../../src/commands/status.ts";
import { buildStatus, type StatusSource } from "../../src/core/daily/status.ts";
import { fillUpstream, parseGitStatus } from "../../src/core/shared/launcher-status.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

const GIT = "# branch.oid abc123\n# branch.head feature/x\n1 .M N... 100644 100644 100644 a b src/a.ts\n? new.txt\n";

/** 版は、どの場面でも同じ */
const build = (source: Omit<StatusSource, "version">) => buildStatus({ version: "1.4.8", ...source });

test("状況: ブランチ・変更の数・組織・デバッグログの状態と警告を、読んだ内容から作る", () => {
    const s = build({
        gitStatus: GIT,
        sfConfig: '{"target-org":"my-dev"}',
        apexStatus: "STATE=on\nWARNING=もうすぐ切れます\n",
    });
    assert.deepEqual(s, {
        v: 1,
        version: "1.4.8",
        branch: "feature/x",
        org: "my-dev",
        changes: 2,
        logState: "on",
        logWarning: "もうすぐ切れます",
        logText: "",
        branchLine: "",
        stages: [],
        stageNote: "",
        wantCheck: false,
    });
});

test("状況: 読めないものは空。detached は、ブランチが空。画面を崩す文字は掃除する", () => {
    const s = build({
        gitStatus: "# branch.head (detached)\n",
        sfConfig: '{"target-org":"a\\u202eb"}',
        apexStatus: null,
    });
    assert.deepEqual(s, {
        v: 1,
        version: "1.4.8",
        branch: "",
        org: "ab",
        changes: 0,
        logState: "",
        logWarning: "",
        logText: "",
        branchLine: "",
        stages: [],
        stageNote: "",
        wantCheck: false,
    });
    assert.equal(build({ gitStatus: "", sfConfig: "壊れた", apexStatus: null }).org, "");
});

test("sft status --json: JSON を 1 つ出す。git は --no-optional-locks で動かす（index を書き換えない）。引数が違えば、エラー", async () => {
    const t = fakeToolbox((call) => (call.command === "git" ? result({ stdout: GIT }) : result()));
    t.files.set(".sf/config.json", '{"target-org":"o1"}');
    assert.equal(await statusCommand.run(["--json"], t.box), 0);
    assert.equal(JSON.parse(t.out.join("\n")).org, "o1");
    const git = t.calls.find((c) => c.command === "git");
    assert.deepEqual(git?.args.slice(0, 2), ["--no-optional-locks", "status"]);
    assert.ok(git?.args.includes("--untracked-files=all"), "新しいフォルダの中も、ファイルごとに数える");
    assert.equal(await statusCommand.run([], t.box), 1);
    assert.equal(statusCommand.readOnly, true);
});

test("sft status --json: git が失敗しても、落ちない（ブランチなしの状況を出す）", async () => {
    const t = fakeToolbox((call) => (call.command === "git" ? result({ code: 128 }) : result()));
    assert.equal(await statusCommand.run(["--json"], t.box), 0);
    assert.equal(JSON.parse(t.out.join("\n")).branch, "");
});

const NOW = 1_800_000_000_000;
const HEAD = "abc1234def5678";
const GIT_HEAD = `# branch.oid ${HEAD}\n# branch.head feature/x\n`;
const nextStatus = (extra = "") =>
    `HEAD=${HEAD}\nBRANCH=feature/x\nAT=${NOW - 60_000}\nNEXT=staging\nPR=\nSKIPPED=false\nTIERS=develop staging main\n${extra}`;
const base = { gitStatus: GIT_HEAD, sfConfig: null, apexStatus: null, envBranches: ["develop", "staging"], nowMs: NOW };

test("状況: ログの詳細は、ランチャーの Log: と同じ（色なし）", () => {
    const s = build({
        ...base,
        apexStatus: "STATE=collecting\nEXPIRES_AT=20:37\nCOUNT_TODAY=13\nLAST_FETCH=18:38\n",
    });
    assert.equal(s.logText, "取得中 (20:37/13本・最後の取得 18:38)");
    assert.equal(build({ ...base, apexStatus: "STATE=starting\n" }).logText, "準備中");
    assert.equal(build({ ...base, apexStatus: null }).logText, "");
});

test("状況: ブランチの段階は、next-status.txt から作る（使える結果があれば、判定は要らない・「更新中」と出さない）", () => {
    const s = build({ ...base, nextStatus: nextStatus() });
    assert.equal(s.wantCheck, false);
    assert.match(s.branchLine, /^Branch: ✓ develop ⇒ ▸ staging \(次のPR/);
    assert.match(s.branchLine, /× main/);
    assert.ok(!/更新中|確かめています/.test(s.branchLine));
    assert.ok(!s.branchLine.includes(String.fromCharCode(27)), "色の制御文字を含まない");
});

test("状況: 使える結果がなければ、判定が要る（確かめています）。判定のあと（afterCheck）も使えなければ、理由を出す", () => {
    const none = build({ ...base, nextStatus: null });
    assert.equal(none.wantCheck, true);
    assert.match(none.branchLine, /確かめています/);
    const failed = build({ ...base, nextStatus: null, afterCheck: true });
    assert.equal(failed.wantCheck, true);
    assert.match(failed.branchLine, /確認できません: 判定の結果を取れませんでした/);
    // 先端のコミットが違う結果は使わない（前回の結果として出しつつ、判定をやり直す）
    const stale = build({ ...base, nextStatus: nextStatus().replace(HEAD, "1111111aaaaaaa") });
    assert.equal(stale.wantCheck, true);
});

test("状況: 環境ブランチの上は、注意を出して判定を頼まない。ブランチの上にいなければ、何も出さない。段階の入力がなければ、段階は出さない", () => {
    const env = build({ ...base, gitStatus: "# branch.oid a\n# branch.head develop\n", nextStatus: null });
    assert.match(env.branchLine, /環境ブランチの上です/);
    assert.equal(env.wantCheck, false);
    const detached = build({ ...base, gitStatus: "# branch.head (detached)\n", nextStatus: null });
    assert.equal(detached.branchLine, "");
    assert.equal(detached.wantCheck, false);
    const old = build({ gitStatus: GIT_HEAD, sfConfig: null, apexStatus: null });
    assert.equal(old.branchLine, "");
    assert.equal(old.wantCheck, false);
});

test("sft status --json: 段階の行は next-status.txt から読むだけ（通信しない）。--after-check を受け付け、ほかの引数は拒否する", async () => {
    const t = fakeToolbox((call) => (call.command === "git" ? result({ stdout: GIT_HEAD }) : result()));
    t.files.set("sf-tools/config/branches.txt", "develop\nstaging\n");
    assert.equal(await statusCommand.run(["--json"], t.box), 0);
    const first = JSON.parse(t.out.join("\n"));
    assert.equal(first.wantCheck, true);
    assert.match(first.branchLine, /確かめています/);
    assert.ok(
        t.calls.every((c) => c.command === "git"),
        "git 以外（gh など）は呼ばない",
    );
    t.out.length = 0;
    assert.equal(await statusCommand.run(["--json", "--after-check"], t.box), 0);
    assert.match(JSON.parse(t.out.join("\n")).branchLine, /確認できません/);
    assert.equal(await statusCommand.run(["--json", "--x"], t.box), 1);
    assert.equal(await statusCommand.run(["--after-check"], t.box), 1);
});

test("上流がないブランチは、どのリモートにもないコミットがあれば、上流より先とする", async () => {
    const status = "# branch.oid abc\n# branch.head JOB-1\n";
    const ahead = fakeToolbox((c) => result({ stdout: c.args[0] === "rev-list" ? "abc\n" : "" }));
    assert.equal(parseGitStatus(await fillUpstream(ahead.box, status)).unpushed, true);
    const merged = fakeToolbox(() => result());
    assert.equal(parseGitStatus(await fillUpstream(merged.box, status)).unpushed, undefined);
    const tracked = `${status}# branch.ab +0 -0\n`;
    assert.equal(await fillUpstream(ahead.box, tracked), tracked);
    assert.equal(ahead.calls.length, 1);
});
