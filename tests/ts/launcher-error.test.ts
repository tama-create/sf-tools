// ランチャーの Branch の行: 判定が失敗した・終わらなかったとき、「確かめています」のまま残さず、理由を出す
import assert from "node:assert/strict";
import { test } from "node:test";
import { makePaint, parseGitStatus, parseNextError, statusLines } from "../../src/core/launcher-status.ts";
import { type LauncherItem, runLauncher } from "../../src/ui/launcher.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

const plain = makePaint(false);
const HEAD = "b".repeat(40);
const GIT = `# branch.oid ${HEAD}\n# branch.head JOB-1\n1 .M N... x\n`;
const base = { git: parseGitStatus(GIT), org: "dev", apexlog: null, envBranches: ["main"], checking: false };

test("ERROR=: 先端のコミットが同じときだけ読む。掃除して 100 文字で切る", () => {
  assert.equal(parseNextError(`HEAD=${HEAD}\nERROR=手元が違います\n`, HEAD), "手元が違います");
  assert.equal(parseNextError(`HEAD=${"c".repeat(40)}\nERROR=x\n`, HEAD), "");
  assert.equal(parseNextError(null, HEAD), "");
  assert.equal(parseNextError(`HEAD=${HEAD}\nERROR=${"あ".repeat(101)}\n`, HEAD), `${"あ".repeat(100)}…`);
});

test("見出し: 判定が失敗したら、理由つきで出す（判定中は、確かめています）", () => {
  const failed = statusLines({ ...base, nextStatus: `HEAD=${HEAD}\nERROR=手元が違います\n`, error: "手元が違います" }, plain);
  assert.match(failed.lines[1] ?? "", /（確認できません: 手元が違います） Enter で確かめ直す/);
  const again = statusLines({ ...base, nextStatus: null, checking: true, error: "手元が違います" }, plain);
  assert.match(again.lines[1] ?? "", /確かめています/);
});

test("ランチャー: 判定が終わらなければ、時間切れの理由を出す。Enter でやり直せる", async () => {
  const t = fakeToolbox((c: Call) => (c.args[0] === "status" ? result({ stdout: GIT }) : result()));
  let release: (k: string | null) => void = () => {};
  t.box.input.readKey = () =>
    new Promise((r) => {
      release = r;
    });
  const items: LauncherItem[] = [{ name: "check", label: "Check", description: "c", group: 0, run: async () => 0 }];
  let started = 0;
  let ticks = 0;
  const tick = async () => {
    ticks++;
    if (ticks === 2) release(""); // 時間切れの表示のあと、Enter でやり直す
    if (ticks === 4) release("q");
    if (ticks > 4) return new Promise<void>(() => {});
    await new Promise((r) => setImmediate(r));
  };
  const code = await runLauncher([], t.box, {
    items,
    folderName: "force-x",
    color: false,
    tick,
    startPrStatus: () => {
      started++;
      return new Promise<never>(() => {}); // 終わらない判定
    },
    checkTimeout: async () => {}, // すぐ時間切れ
  });
  assert.equal(code, 0);
  assert.equal(started, 2); // 最初と、Enter のやり直し
  assert.match(t.err.join("\n"), /確認できません: 時間切れ/);
});
