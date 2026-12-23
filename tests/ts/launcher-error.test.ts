// ランチャーの Branch の行: 判定が失敗した・終わらなかったとき、「確かめています」のまま残さず、理由を出す
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    makePaint,
    parseGitStatus,
    parseNextError,
    parsePrevStatus,
    statusLines,
} from "../../src/core/shared/launcher-status.ts";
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
    const failed = statusLines(
        { ...base, nextStatus: `HEAD=${HEAD}\nERROR=手元が違います\n`, error: "手元が違います" },
        plain,
    );
    assert.match(failed.branchLine, /（確認できません: 手元が違います） Enter で確かめ直す/);
    const again = statusLines({ ...base, nextStatus: null, checking: true, error: "手元が違います" }, plain);
    assert.match(again.branchLine, /確かめています/);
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
        version: "1.4.8",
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

test("ランチャー: 開く前に始めた判定を引き継ぐ（もう一度始めない）。終われば、自動で描き直す", async () => {
    const t = fakeToolbox((c: Call) => (c.args[0] === "status" ? result({ stdout: GIT }) : result()));
    let release: (k: string | null) => void = () => {};
    t.box.input.readKey = () =>
        new Promise((r) => {
            release = r;
        });
    const items: LauncherItem[] = [{ name: "check", label: "Check", description: "c", group: 0, run: async () => 0 }];
    let started = 0;
    let finishEarly: () => void = () => {};
    let finished = false;
    const promise = new Promise<void>((r) => {
        finishEarly = () => {
            finished = true;
            r();
        };
    });
    let ticks = 0;
    const tick = async () => {
        ticks++;
        if (ticks === 1) {
            t.files.set("sf-tools/logs/next-status.txt", `HEAD=${HEAD}\nNEXT=main\nPR=\nSKIPPED=false\nTIERS=main\n`);
            finishEarly(); // 判定が終わる
        }
        if (ticks === 3) release("q");
        if (ticks > 3) return new Promise<void>(() => {});
        await new Promise((r) => setImmediate(r));
    };
    const code = await runLauncher([], t.box, {
        items,
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick,
        startPrStatus: () => {
            started++;
            return Promise.resolve();
        },
        earlyCheck: { promise, done: () => finished },
    });
    assert.equal(code, 0);
    assert.equal(started, 0);
    const text = t.err.join("\n");
    assert.match(text, /確かめています/);
    assert.match(text, /▸ main/); // 終わったら、入力を待ったまま、描き直す
});

test("前回の結果: 同じブランチで 1 日以内なら、先端が違っても出す（判定中・判定後の注記つき）。別のブランチ・古いものは出さない", () => {
    const NOW = 1_800_000_000_000;
    const old = "c".repeat(40);
    const file = (branch: string, at: number) =>
        `HEAD=${old}\nBRANCH=${branch}\nAT=${at}\nNEXT=staging\nPR=\nSKIPPED=false\nTIERS=develop staging main\n`;
    assert.equal(parsePrevStatus(file("JOB-1", NOW - 1000), "JOB-1", NOW)?.next, "staging");
    assert.equal(parsePrevStatus(file("JOB-2", NOW - 1000), "JOB-1", NOW), null); // 別のブランチ
    assert.equal(parsePrevStatus(file("JOB-1", NOW - 25 * 3600 * 1000), "JOB-1", NOW), null); // 古すぎる
    assert.equal(parsePrevStatus(file("JOB-1", NOW + 5000), "JOB-1", NOW), null); // 未来の時刻
    assert.equal(
        parsePrevStatus(`HEAD=${old}\nNEXT=staging\nPR=\nSKIPPED=false\nTIERS=develop staging main\n`, "JOB-1", NOW),
        null,
    ); // 印がない
    const prev = parsePrevStatus(file("JOB-1", NOW - 1000), "JOB-1", NOW);
    const checking = statusLines({ ...base, nextStatus: file("JOB-1", NOW - 1000), prev, checking: true }, plain);
    assert.match(checking.branchLine, /✓ develop ⇒ ▸ staging \(次のPR\) ⇒ × main {2}（前回の結果。更新中…）/);
    assert.equal(checking.wantCheck, true);
    const idle = statusLines({ ...base, nextStatus: file("JOB-1", NOW - 1000), prev }, plain);
    assert.match(idle.branchLine, /（前回の結果）$/);
    // 今の先端の判定が失敗しているときは、前回の結果より理由を優先する
    const failed = statusLines({ ...base, nextStatus: null, prev, error: "手元が違います" }, plain);
    assert.match(failed.branchLine, /確認できません: 手元が違います/);
    assert.doesNotMatch(failed.branchLine, /前回の結果/);
});

const STATUS = `HEAD=${HEAD}\nNEXT=develop\nPR=\nSKIPPED=false\nTIERS=develop staging main\n`;
const oneItem = (ran: string[]): LauncherItem[] => [
    {
        name: "push",
        label: "Push",
        description: "p",
        group: 0,
        run: async () => {
            ran.push("push");
            return 0;
        },
    },
];

test("ランチャー: 項目を動かしたあとは、前回の結果を出したまま、判定し直す（push・PR の作成で状況が変わるため）", async () => {
    const t = fakeToolbox((c: Call) => (c.args[0] === "status" ? result({ stdout: GIT }) : result()), ["1", "q"]);
    t.files.set("sf-tools/logs/next-status.txt", STATUS);
    const ran: string[] = [];
    let started = 0;
    const code = await runLauncher([], t.box, {
        items: oneItem(ran),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick: () => new Promise<void>(() => {}),
        startPrStatus: async () => {
            started++;
        },
    });
    assert.equal(code, 0);
    assert.deepEqual(ran, ["push"]);
    assert.equal(started, 1); // 項目を動かしたあとの 1 回（最初の描画では、保存した結果があるので、始めない）
    assert.match(t.err.join("\n"), /更新中/);
});

test("ランチャー: 60 秒たつと、Enter を待たずに判定し直す（ブラウザで PR をマージして戻ったとき）", async () => {
    const t = fakeToolbox((c: Call) => (c.args[0] === "status" ? result({ stdout: GIT }) : result()));
    t.files.set("sf-tools/logs/next-status.txt", STATUS);
    let now = 1_800_000_000_000;
    t.box.clock = { now: () => new Date(now), sleep: async () => {} };
    let release: (k: string | null) => void = () => {};
    t.box.input.readKey = () =>
        new Promise((r) => {
            release = r;
        });
    let started = 0;
    let ticks = 0;
    const tick = async () => {
        ticks++;
        if (ticks === 1) now += 30_000; // 30 秒: まだやり直さない
        if (ticks === 2) now += 31_000; // 61 秒: やり直す
        if (ticks === 4) release("q");
        if (ticks > 4) return new Promise<void>(() => {});
        await new Promise((r) => setImmediate(r));
    };
    const code = await runLauncher([], t.box, {
        items: oneItem([]),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick,
        startPrStatus: async () => {
            started++;
        },
    });
    assert.equal(code, 0);
    assert.equal(started, 1);
});

test("ランチャー: 60 秒ごとの判定し直しで、表示が変わらなければ、メニューを描き直さない。変わったときだけ描き直す", async () => {
    const t = fakeToolbox((c: Call) => (c.args[0] === "status" ? result({ stdout: GIT }) : result()));
    t.files.set("sf-tools/logs/next-status.txt", STATUS);
    let now = 1_800_000_000_000;
    t.box.clock = { now: () => new Date(now), sleep: async () => {} };
    let release: (k: string | null) => void = () => {};
    t.box.input.readKey = () =>
        new Promise((r) => {
            release = r;
        });
    let ticks = 0;
    let started = 0;
    const tick = async () => {
        ticks++;
        if (ticks === 1) now += 61_000; // 判定し直し（更新中の点灯）
        if (ticks === 2) now += 0; // 判定が終わる（結果は同じ）
        if (ticks === 4) {
            // 結果が変わる（次の段階が進む）
            t.files.set(
                "sf-tools/logs/next-status.txt",
                `HEAD=${HEAD}\nNEXT=staging\nPR=\nSKIPPED=false\nTIERS=develop staging main\n`,
            );
            now += 61_000;
        }
        if (ticks === 7) release("q");
        if (ticks > 7) return new Promise<void>(() => {});
        await new Promise((r) => setImmediate(r));
    };
    const code = await runLauncher([], t.box, {
        items: oneItem([]),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick,
        startPrStatus: async () => {
            started++;
        },
    });
    assert.equal(code, 0);
    assert.ok(started >= 2);
    const text = t.err.join("\n");
    // 描き直すのは、最初（更新中つき）・その消去・結果が変わったとき（更新中つき）・その消去の 4 回だけ。60 秒ごとの判定し直しでは、内容が同じなら流さない
    const frames = text.split(">> SF-TOOLS <<").slice(1);
    assert.equal(frames.length, 4);
    assert.doesNotMatch(frames[3] ?? "", /更新中/);
    assert.match(text, /▸ staging/);
});

test("見出し: 最初の段階が次の PR 先なら、「このコミットは未リリース」と添える（2 段目以降には添えない）", () => {
    const first = statusLines(
        { ...base, nextStatus: `HEAD=${HEAD}\nNEXT=develop\nPR=\nSKIPPED=false\nTIERS=develop staging main\n` },
        plain,
    );
    assert.match(first.branchLine, /▸ develop \(次のPR・このコミットは未リリース\)/);
    const second = statusLines(
        { ...base, nextStatus: `HEAD=${HEAD}\nNEXT=staging\nPR=\nSKIPPED=false\nTIERS=develop staging main\n` },
        plain,
    );
    assert.match(second.branchLine, /▸ staging \(次のPR\)/);
});

test("ランチャー: 判定が終わって内容が同じでも、画面に残った「更新中」は消すために描き直す（残ると、終わったあとも更新中に見える）", async () => {
    const t = fakeToolbox((c: Call) => (c.args[0] === "status" ? result({ stdout: GIT }) : result()));
    t.files.set("sf-tools/logs/next-status.txt", STATUS);
    let release: (k: string | null) => void = () => {};
    t.box.input.readKey = () =>
        new Promise((r) => {
            release = r;
        });
    let ticks = 0;
    let finish: () => void = () => {};
    const tick = async () => {
        ticks++;
        if (ticks === 1) release(""); // Enter: 前回の結果を出したまま、判定し直す（更新中が画面に出る）
        if (ticks === 3) finish(); // 判定が終わる（内容は同じ）
        if (ticks === 5) release("q");
        if (ticks > 5) return new Promise<void>(() => {});
        await new Promise((r) => setImmediate(r));
    };
    const code = await runLauncher([], t.box, {
        items: oneItem([]),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick,
        startPrStatus: () =>
            new Promise<void>((r) => {
                finish = r;
            }),
    });
    assert.equal(code, 0);
    const frames = t.err.join("\n").split(">> SF-TOOLS <<").slice(1);
    assert.match(frames[frames.length - 1] ?? "", /Branch: ▸ develop \(次のPR/);
    assert.doesNotMatch(frames[frames.length - 1] ?? "", /更新中/); // 最後に画面に残る内容に、更新中がない
    assert.ok(frames.some((f) => /更新中/.test(f)));
});
