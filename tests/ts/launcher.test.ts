// ランチャーのテスト（src/core/shared/launcher-status.ts・src/ui/launcher.ts・src/commands/launcher.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands } from "../../src/commands/index.ts";
import { launcherItems, withStartItem } from "../../src/commands/launcher.ts";
import type { Command } from "../../src/core/shared/command.ts";
import {
    apexlogState,
    apexlogSummary,
    cleanText,
    makePaint,
    parseGitStatus,
    parseNextStatus,
    statusLines,
    targetOrg,
    uncommittedTargets,
} from "../../src/core/shared/launcher-status.ts";
import { comparable, displayWidth, type LauncherItem, runLauncher } from "../../src/ui/launcher.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

const plain = makePaint(false);
const HEAD = "a".repeat(40);
const GIT = `# branch.oid ${HEAD}\n# branch.head JOB-1\n1 .M N... x\n? new.txt\n`;

test("掃除・git の状況・組織・デバッグログの表示", () => {
    assert.equal(cleanText(`a\u0007b\u200bc\u202ed\ufeffe\u009bf`), "abcdef");
    assert.deepEqual(parseGitStatus(GIT), { branch: "JOB-1", head: HEAD, changes: 2 });
    assert.deepEqual(parseGitStatus("# branch.oid (initial)\n# branch.head (detached)\n"), {
        branch: "",
        head: "",
        changes: 0,
    });
    assert.equal(targetOrg('{"target-org":"dev\\u0007"}'), "dev");
    assert.equal(targetOrg(`{"target-org":"${"x".repeat(61)}"}`), `${"x".repeat(60)}…`);
    assert.equal(targetOrg("壊れ"), "");
    assert.equal(apexlogState("A=1\nSTATE=starting\n"), "starting");
    assert.deepEqual(apexlogSummary("STATE=collecting\nEXPIRES_AT=18:00\nCOUNT_TODAY=3\nTAKEOVER=1\n", plain), {
        text: "取得中 (18:00/3本)・別の sft から引き継ぎ",
        warn: "",
    });
    // 最後の取得（LAST_FETCH の HH:MM）。形が違えば出さない
    const nl = "\n";
    assert.equal(
        apexlogSummary(
            ["STATE=collecting", "EXPIRES_AT=14:58", "COUNT_TODAY=16", "LAST_FETCH=10:31", ""].join(nl),
            plain,
        ).text,
        "取得中 (14:58/16本・最後の取得 10:31)",
    );
    assert.equal(
        apexlogSummary(["STATE=collecting", "COUNT_TODAY=1", "LAST_FETCH=x", ""].join(nl), plain).text,
        "取得中 (1本)",
    );
    assert.equal(apexlogSummary("STATE=error\nREASON=期限切れ\nWARNING=w\n", plain).text, "取れていません（期限切れ）");
    assert.deepEqual(apexlogSummary("STATE=?\nWARNING=w\n", plain), { text: "", warn: "" });
    assert.equal(makePaint(true).green("x"), "\u001b[0;32mx\u001b[0m");
});

test("next-status.txt: 先端のコミット・形が合うときだけ使う", () => {
    const ok = `HEAD=${HEAD}\nNEXT=staging\nPR=12\nSKIPPED=false\nTIERS=develop staging main\n`;
    assert.deepEqual(parseNextStatus(ok, HEAD), {
        next: "staging",
        pr: "12",
        skipped: false,
        tiers: ["develop", "staging", "main"],
    });
    assert.equal(parseNextStatus(ok, "b".repeat(40)), null);
    assert.equal(parseNextStatus(ok.replace("SKIPPED=false", "SKIPPED=x"), HEAD), null);
    assert.equal(parseNextStatus(ok.replace("NEXT=staging", "NEXT=a b"), HEAD), null);
    assert.equal(parseNextStatus(ok.replace("PR=12", "PR=1234567890"), HEAD)?.pr, "");
});

test("見出し: 段階の並び・発行中の PR・全段階済み・環境ブランチ・確かめる案内", () => {
    const base = {
        git: parseGitStatus(GIT),
        org: "dev",
        apexlog: null,
        envBranches: ["main", "staging"],
        checking: false,
    };
    const status = (next: string, pr = "") =>
        `HEAD=${HEAD}\nNEXT=${next}\nPR=${pr}\nSKIPPED=false\nTIERS=develop staging main\n`;
    let r = statusLines({ ...base, nextStatus: status("staging", "7") }, plain);
    assert.equal(r.lines[0], "  >> SF-TOOLS <<   JOB-1 @ dev ／ 変更 2 件");
    assert.equal(r.branchLine, "Branch: ✓ develop ⇒ ▸ staging (PR #7 発行中) ⇒ × main");
    assert.equal(r.wantCheck, false);
    r = statusLines({ ...base, nextStatus: status("none") }, plain);
    assert.match(r.branchLine, /✓ main {2}\(全段階にリリース済み\)$/);
    r = statusLines({ ...base, nextStatus: null }, plain);
    assert.equal(r.wantCheck, true);
    assert.match(r.branchLine, /（Enter で確かめる）/);
    assert.match(statusLines({ ...base, nextStatus: null, checking: true }, plain).branchLine, /確かめています/);
    r = statusLines({ ...base, git: { ...base.git, branch: "staging" }, nextStatus: null }, plain);
    assert.match(r.branchLine, /環境ブランチの上です/);
    r = statusLines(
        { ...base, git: { branch: "", head: "", changes: 0 }, nextStatus: null, apexlog: "STATE=stopped\n" },
        plain,
    );
    assert.deepEqual(r.lines, [
        "  >> SF-TOOLS <<   （ブランチの上にいません） ／ dev ／ Log: 止まっています。sft で取り始めます",
    ]);
    r = statusLines({ ...base, nextStatus: `HEAD=${HEAD}\nNEXT=x\nSKIPPED=false\nTIERS=a a\n` }, plain);
    assert.match(r.branchLine, /Enter で確かめる/);
});

test("見出し: 名前の下に版を出す。右の列は、版の長さが変わってもそろう。続く行がなければ、版だけの行", () => {
    const base = {
        git: parseGitStatus(GIT),
        org: "dev",
        apexlog: null,
        envBranches: ["main"],
        checking: false,
        nextStatus: null,
        targetsEmpty: true,
    };
    const second = (version?: string) => statusLines({ ...base, version }, plain).lines[1] ?? "";
    assert.equal(second("1.4.8").slice(0, 19), "     v1.4.8        ");
    for (const v of ["1.4.8", "1.4.8-dev.1", "10.20.30-dev.9", undefined])
        assert.equal(second(v).indexOf("Branch: "), v === "10.20.30-dev.9" ? 22 : 19, v);
    // ログの警告があれば、その行に付ける（版は 1 回だけ）
    const warned = statusLines({ ...base, version: "1.4.8", apexlog: "STATE=collecting\nWARNING=x\n" }, plain).lines;
    assert.match(warned[1] ?? "", /^ {5}v1\.4\.8 {8}⚠ Log: x$/);
    assert.equal(warned.filter((l) => l.includes("v1.4.8")).length, 1);
    const detached = { ...base, git: { branch: "", head: "", changes: 0 }, version: "1.4.8" };
    assert.deepEqual(statusLines(detached, plain).lines.slice(1), ["     v1.4.8"]);
    // 色は、名前だけを目立たせ、版は薄くする
    const colored = statusLines({ ...base, version: "1.4.8" }, makePaint(true)).lines;
    const esc = String.fromCharCode(27);
    assert.ok(colored[0]?.startsWith(`  ${esc}[1m>> SF-TOOLS <<${esc}[0m`));
    assert.ok(colored[1]?.startsWith(`     ${esc}[2mv1.4.8${esc}[0m        Branch: `));
});

test("見出し: コミット前に対象を書いたら、同じ先端でも「対象なし」の古い結果は使わない", () => {
    const base = { git: parseGitStatus(GIT), org: "dev", apexlog: null, envBranches: ["main"], checking: false };
    const nextStatus = `HEAD=${HEAD}
NEXT=develop
PR=
SKIPPED=true
TIERS=develop main
`;
    const same = statusLines({ ...base, nextStatus, targetsEmpty: true }, plain);
    assert.match(same.branchLine, /出す対象は、まだありません/);
    assert.equal(same.wantCheck, false);
    const filled = statusLines({ ...base, nextStatus, targetsEmpty: false }, plain);
    assert.match(filled.branchLine, /Enter で確かめる/);
    assert.equal(filled.wantCheck, true);
});

test("見出し: 対象が空なら、判定を待たず・失敗の理由も出さず、最初の段階を次にする", () => {
    const base = { git: parseGitStatus(GIT), org: "dev", apexlog: null, checking: true, targetsEmpty: true };
    const r = statusLines(
        { ...base, envBranches: ["main", "staging", "develop"], nextStatus: null, error: "x" },
        plain,
    );
    assert.equal(r.branchLine, "Branch: ▸ develop ⇒ × staging ⇒ × main  （出す対象は、まだありません）");
    assert.equal(r.wantCheck, false);
    assert.match(statusLines({ ...base, envBranches: ["main"], nextStatus: null }, plain).branchLine, /▸ main {2}/);
});

test("見出し: push していないコミットがあれば、判定せず「Push すると出せます」", () => {
    const git = parseGitStatus(`${GIT}# branch.ab +1 -0\n`);
    assert.equal(git.unpushed, true);
    assert.equal(parseGitStatus(`${GIT}# branch.ab +0 -2\n`).unpushed, undefined);
    const base = { git, org: "dev", apexlog: null, envBranches: ["main"], checking: false, nextStatus: null };
    const r = statusLines({ ...base, targetsEmpty: false }, plain);
    assert.match(r.branchLine, /Push すると出せます/);
    assert.equal(r.wantCheck, false);
});

test("見出し: 対象のファイルがコミット前なら、次の PR 先を出さない", () => {
    assert.equal(uncommittedTargets("? sf-tools/release/JOB-1/\n", "JOB-1"), true);
    assert.equal(
        uncommittedTargets("1 .M N... 100644 100644 100644 a b sf-tools/release/JOB-1/deploy-target.txt\n", "JOB-1"),
        true,
    );
    assert.equal(uncommittedTargets("? force-app/x.cls\n? sf-tools/release/JOB-2/\n", "JOB-1"), false);
    const base = { git: parseGitStatus(GIT), org: "dev", apexlog: null, envBranches: ["main"], checking: false };
    const nextStatus = `HEAD=${HEAD}\nNEXT=develop\nPR=\nSKIPPED=false\nTIERS=develop main\n`;
    const r = statusLines({ ...base, nextStatus, targetsEmpty: false, uncommitted: true }, plain);
    assert.match(r.branchLine, /Push すると出せます/);
    assert.doesNotMatch(r.branchLine, /次のPR/);
    assert.equal(r.wantCheck, false);
});

function items(log: string[], codes: Record<string, number> = {}): LauncherItem[] {
    const runOf = (name: string) => async () => {
        log.push(name);
        return codes[name] ?? 0;
    };
    return [
        { name: "check", label: "Check", description: "c", group: 0, confirm: true, run: runOf("check") },
        { name: "pr", label: "PullRequest", description: "p", group: 0, confirm: true, run: runOf("pr") },
        { name: "switch-org", label: "SwitchOrg", description: "s", group: 2, run: runOf("switch") },
    ];
}

const never = () => new Promise<void>(() => {});
const gitBox = (keys: string[]) =>
    fakeToolbox((c: Call) => (c.args[0] === "status" ? result({ stdout: GIT }) : result()), keys);

test("番号で動かし、結果を 1 行で出し、メニューに戻る。ほかのキー・Ctrl+C は聞き直す。q で 0", async () => {
    const ran: string[] = [];
    const t = gitBox(["x", String.fromCharCode(3), "9", "1", "2", "q"]);
    const deps = {
        items: items(ran, { pr: 3 }),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick: never,
        startPrStatus: null,
    };
    assert.equal(await runLauncher([], t.box, deps), 0);
    assert.deepEqual(ran, ["check", "pr"]);
    assert.ok(t.calls.some((c) => c.args[0] === "status" && c.args.includes("--untracked-files=all")));
    const text = t.err.join("\n");
    assert.match(text, /▶ sft check/);
    assert.match(text, /✓ Check: 終わりました（成功）/);
    assert.match(text, /✗ PullRequest: 失敗、または中断しました（終了コード 3）/);
    assert.match(text, /\[1\] Check {7}c/);
    assert.match(text, /\n {2}──────────\n {2}\[3\] SwitchOrg/);
    assert.match(text, /終了します/);
    assert.equal(t.prompts.filter((p) => p.includes("番号を入力 (1-3 / Enter で再表示 / q で終了)")).length, 5); // Ctrl+C など文字でないものは、プロンプトを重ねない
});

test("実行前の確認（confirmBeforeRun）: Y・y のときだけ動かす。N・ほかのキーは動かさず、メニューに戻る。確認を出さない設定なら、すぐ動く", async () => {
    // 1 → N（動かさない）→ 1 → y（動かす）→ 2 → 空の Enter（聞き直し）→ n（動かさない）→ 2 → Y（動かす）→ q
    const ran: string[] = [];
    const t = gitBox(["1", "n", "1", "y", "2", "", "n", "2", "Y", "q"]);
    const deps = {
        items: items(ran),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick: never,
        startPrStatus: null,
        confirmBeforeRun: true,
    };
    assert.equal(await runLauncher([], t.box, deps), 0);
    assert.deepEqual(ran, ["check", "pr"]);
    assert.equal(t.prompts.filter((p) => p.includes("「Check」を実行しますか？")).length, 2);
    assert.equal(t.prompts.filter((p) => p.includes("「PullRequest」を実行しますか？")).length, 3);
    assert.equal(t.err.filter((l) => l.includes("実行しませんでした")).length, 2);
    // 確認を出さない設定（省略）なら、確認なしですぐ動く（既存の動き）
    const ran2: string[] = [];
    const u = gitBox(["1", "q"]);
    assert.equal(
        await runLauncher([], u.box, {
            items: items(ran2),
            folderName: "force-x",
            version: "1.4.8",
            color: false,
            tick: never,
            startPrStatus: null,
        }),
        0,
    );
    assert.deepEqual(ran2, ["check"]);
    assert.equal(u.prompts.filter((p) => p.includes("実行しますか？")).length, 0);
});

test("描き直し: 端末なら、前のメニューの一番上までカーソルを戻して消し、同じ場所に描く。収まらない・項目を動かしたあとは流す", async () => {
    const ESC = String.fromCharCode(27);
    const rawOut: string[] = [];
    const screen = (columns: number, rows = 40) => ({
        columns: () => columns,
        rows: () => rows,
        raw: (s: string) => rawOut.push(s),
    });
    const base = {
        items: items([]),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick: never,
        startPrStatus: null,
    };
    // メニュー 10 行 + Enter が出す改行 1 つ = 11 行戻る
    await runLauncher([], gitBox(["\r", "q"]).box, { ...base, screen: screen(120) });
    assert.deepEqual(rawOut, [`${ESC}[11A\r${ESC}[J`]);
    // 聞き直しで増えた行も数える: x（打った文字と改行で +1。次の入力はプロンプトを出す）・Ctrl+C（プロンプトを出した入力なので +1。次の入力はプロンプトなし）・Enter（プロンプトなしなので、改行は出ない +0）
    rawOut.length = 0;
    await runLauncher([], gitBox(["x", String.fromCharCode(3), "\r", "q"]).box, { ...base, screen: screen(120) });
    assert.deepEqual(rawOut, [`${ESC}[12A\r${ESC}[J`]); // 10 + 1 + 1 + 0
    // 端末の幅が足りない・端末でない（screen なし）: 戻らず、流す
    rawOut.length = 0;
    await runLauncher([], gitBox(["\r", "q"]).box, { ...base, screen: screen(40) });
    await runLauncher([], gitBox(["\r", "q"]).box, base);
    assert.deepEqual(rawOut, []);
    // 項目を動かすときは、今のメニューを消して（メニュー 10 行 + 打った番号の改行 1 つ = 11 行戻る）、その場所から出力を始める。
    // 動かしたあとの最初のメニューは、出力の下に流す（出力が入って位置が分からない）。その次の Enter からは、戻る
    rawOut.length = 0;
    await runLauncher([], gitBox(["1", "\r", "q"]).box, { ...base, screen: screen(120) });
    assert.deepEqual(rawOut, [`${ESC}[11A\r${ESC}[J`, `${ESC}[11A\r${ESC}[J`]);
    // 端末の幅が足りないときは、項目のときも消さない
    rawOut.length = 0;
    await runLauncher([], gitBox(["1", "q"]).box, { ...base, screen: screen(40) });
    assert.deepEqual(rawOut, []);
});

test("描き直し: 端末の幅より長い行は、折り返した行数で戻る", async () => {
    const ESC = String.fromCharCode(27);
    const rawOut: string[] = [];
    const screen = { columns: () => 80, rows: () => 60, raw: (s: string) => rawOut.push(s) };
    const t = gitBox(["\r", "q"]);
    const lines: string[] = [];
    const err = t.box.output.err;
    t.box.output.err = (l) => {
        lines.push(l);
        err(l);
    };
    await runLauncher([], t.box, {
        items: items([]).map((i, n) => (n === 0 ? { ...i, description: "a".repeat(90) } : i)),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick: never,
        startPrStatus: null,
        screen,
    });
    const block = lines.slice(0, 10);
    const rows = block.reduce((n, l) => n + Math.max(1, Math.ceil(displayWidth(l) / 80)), 0);
    assert.ok(rows > 10);
    assert.deepEqual(rawOut, [`${ESC}[${rows + 1}A\r${ESC}[J`]);
});

test("裏の準備: 終わるまで、選んだ項目を動かさずに待ち、警告は項目の前に出す", async () => {
    const ran: string[] = [];
    let finished = false;
    const background = {
        done: () => finished,
        wait: async () => {
            assert.deepEqual(ran, []);
            finished = true;
        },
        take: () => (finished ? ["[WARNING] Java"] : []),
    };
    const t = gitBox(["1", "q"]);
    const lines: string[] = [];
    t.box.output.err = (l) => {
        lines.push(l);
    };
    await runLauncher([], t.box, {
        items: items(ran),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick: never,
        startPrStatus: null,
        background,
    });
    assert.equal(ran.length, 1);
    assert.ok(lines.includes("[INFO] 手元の準備の終わりを待っています..."));
    assert.ok(lines.includes("[WARNING] Java"));
});

test("表示の幅: 全角は 2、色の指定は数えない", () => {
    assert.equal(displayWidth("abc"), 3);
    assert.equal(displayWidth("日本語"), 6);
    assert.equal(displayWidth(`${String.fromCharCode(27)}[1mA${String.fromCharCode(27)}[0m・B`), 4);
});

test("入力の終わりで 0。引数・force-* の外は 1", async () => {
    const deps = {
        items: items([]),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick: never,
        startPrStatus: null,
    };
    assert.equal(await runLauncher([], gitBox([]).box, deps), 0);
    assert.equal(await runLauncher(["1"], gitBox([]).box, deps), 1);
    assert.equal(await runLauncher([], gitBox([]).box, { ...deps, folderName: "x" }), 1);
});

test("裏の判定: 先端ごとに 1 回だけ頼み、終わったら、入力を待ったまま描き直す", async () => {
    let started = 0;
    let finish: () => void = () => {};
    const t = gitBox([]);
    let release: (k: string | null) => void = () => {};
    t.box.input.readKey = (prompt) => {
        t.prompts.push(prompt);
        return new Promise((r) => {
            release = r;
        });
    };
    let ticks = 0;
    const tick = async () => {
        ticks++;
        if (ticks === 1) {
            finish();
            return;
        }
        if (ticks === 2) {
            t.files.set("sf-tools/logs/next-status.txt", `HEAD=${HEAD}\nNEXT=main\nPR=\nSKIPPED=false\nTIERS=main\n`);
            return;
        }
        if (ticks === 3) release("q");
        return never();
    };
    const startPrStatus = () => {
        started++;
        return new Promise<void>((r) => {
            finish = r;
        });
    };
    const code = await runLauncher([], t.box, {
        items: items([]),
        folderName: "force-x",
        version: "1.4.8",
        color: false,
        tick,
        startPrStatus,
    });
    assert.equal(code, 0);
    assert.equal(started, 1);
    const text = t.err.join("\n");
    assert.match(text, /確かめています/);
    assert.equal(t.prompts.length, 1); // 描き直しても、入力は待ったまま
});

test("描き直すかの比べ: Log の括弧（期限・本数・最後の取得）と「更新中」の違いは除く。段階・状態の違いは残す", () => {
    const a = "  TSUTAO-TEST @ tama-dev ／ Log: 取得中 (00:06/26本・最後の取得 22:06)\n  Branch: ✓ develop ⇒ ▸ staging";
    const b =
        "  TSUTAO-TEST @ tama-dev ／ Log: 取得中 (00:06/27本・最後の取得 22:09)  \n  Branch: ✓ develop ⇒ ▸ staging";
    assert.equal(comparable(a), comparable(b.replace("  \n", "\n")));
    assert.equal(comparable(`${a}  （更新中…）`), comparable(a));
    assert.notEqual(comparable(a), comparable(a.replace("取得中", "準備中")));
    assert.notEqual(comparable(a), comparable(a.replace("▸ staging", "▸ main")));
    // Log の見出し以外の括弧（「本」を含んでいても）や、「⚠ Log:」の警告の文の括弧の違いは、除かない（変わったら描き直す）
    const other = (n: string) => `${a}\n  Branch: ✓ develop (本番の組織 ${n})`;
    assert.notEqual(comparable(other("a")), comparable(other("b")));
    const warn = (n: string) => `${a}\n  ⚠ Log: 取得に失敗 (${n}本)`;
    assert.notEqual(comparable(warn("1")), comparable(warn("2")));
});

test("Enter だけ: メニューを描き直し、保存した結果があっても判定し直す。項目は動かさない", async () => {
    for (const enter of ["", "\r"]) {
        const t = gitBox([enter, "q"]);
        t.files.set(
            "sf-tools/logs/next-status.txt",
            `HEAD=${HEAD}\nNEXT=develop\nPR=\nSKIPPED=false\nTIERS=develop main\n`,
        );
        let started = 0;
        const log: string[] = [];
        const startPrStatus = async () => {
            started++;
        };
        const code = await runLauncher([], t.box, {
            items: items(log),
            folderName: "force-x",
            version: "1.4.8",
            color: false,
            tick: () => never(),
            startPrStatus,
        });
        assert.equal(code, 0);
        assert.equal(started, 1);
        assert.deepEqual(log, []);
        const text = t.err.join("\n");
        assert.equal(text.match(/>> SF-TOOLS <</g)?.length, 2);
        assert.match(text, /更新中/);
    }
});

test("項目は、表の menu の順。VS Code のターミナルでも、SwitchOrg は出す", () => {
    const box = fakeToolbox().box;
    assert.deepEqual(
        launcherItems(commands, box).map((i) => i.label),
        ["Pull", "Check", "Dryrun", "Deploy", "Push & PR", "SwitchOrg"],
    );
    const vs = fakeToolbox(undefined, [], { TERM_PROGRAM: "vscode" }).box;
    assert.equal(
        launcherItems(commands, vs).some((i) => i.label === "SwitchOrg"),
        true,
    );
});

test("SwitchOrg が成功したら、組織の切り替えを知らせる（失敗・ほかの項目では知らせない）", async () => {
    const box = fakeToolbox().box;
    let code = 0;
    const fake = (name: string, order: number) =>
        ({
            ...(commands[0] as Command),
            name,
            menu: { label: name, description: "", group: 0, order },
            run: async () => code,
        }) as Command;
    let told = 0;
    const items = launcherItems([fake("switch-org", 2), fake("check", 1)], box, async () => void told++);
    await items[0]?.run();
    assert.equal(told, 0);
    await items[1]?.run();
    assert.equal(told, 1);
    code = 1;
    await items[1]?.run();
    assert.equal(told, 1);
});

test("項目 Start: 最後（SwitchOrg の後ろ）に入る。VS Code のターミナル・開き直しの手段がないときは入らない", () => {
    const mk = (run: () => Promise<number>) => ({ name: "start", group: 2, run });
    const items = [
        { name: "pr", group: 0, run: async () => 0 },
        { name: "switch-org", group: 2, run: async () => 0 },
    ];
    const t = fakeToolbox(() => result(), [], {});
    const names = (x: { name: string }[]) => x.map((i) => i.name);
    assert.deepEqual(names(withStartItem(items, t.box, async () => 0, mk)), ["pr", "switch-org", "start"]);
    assert.deepEqual(names(withStartItem(items, t.box, undefined, mk)), ["pr", "switch-org"]);
    const vs = fakeToolbox(() => result(), [], { TERM_PROGRAM: "vscode" });
    assert.deepEqual(names(withStartItem(items, vs.box, async () => 0, mk)), ["pr", "switch-org"]);
    assert.deepEqual(names(withStartItem([items[0] as (typeof items)[number]], t.box, async () => 0, mk)), [
        "pr",
        "start",
    ]);
});

test("見出し: リリースの段階は、端末には横 1 行で出し、縦の並びは VS Code 向けに返す", () => {
    const base = { git: parseGitStatus(GIT), org: "dev", apexlog: null, envBranches: ["main", "staging", "develop"] };
    const status = (next: string, pr: string) =>
        `HEAD=${HEAD}\nNEXT=${next}\nPR=${pr}\nSKIPPED=false\nTIERS=develop staging main\n`;
    const pad = " ".repeat(19);
    const r = statusLines({ ...base, nextStatus: status("staging", "59"), checking: false }, plain);
    assert.deepEqual(r.lines.slice(1), [`${pad}Branch: ✓ develop ⇒ ▸ staging (PR #59 発行中) ⇒ × main`]);
    assert.deepEqual(r.stages, [
        { name: "develop", state: "done", note: "リリース済み" },
        { name: "staging", state: "next", note: "PR #59 発行中" },
        { name: "main", state: "wait", note: "まだ" },
    ]);
    assert.equal(r.stageNote, "");
    const updating = statusLines({ ...base, nextStatus: status("staging", ""), checking: true }, plain);
    assert.deepEqual(updating.lines.slice(1), [`${pad}Branch: ✓ develop ⇒ ▸ staging (次のPR) ⇒ × main  （更新中…）`]);
    assert.equal(updating.stages[1]?.note, "次の PR 先");
    assert.equal(updating.stageNote, "（更新中…）");
    const asking = statusLines({ ...base, nextStatus: null, checking: true }, plain);
    assert.deepEqual(asking.lines.slice(1), [`${pad}Branch: （確かめています…）`]);
    assert.deepEqual(asking.stages, []);
    // 出す対象がない・push していないときも、1 行のまま（注記は行の終わり）
    const unsent = statusLines(
        { ...base, nextStatus: null, checking: false, targetsEmpty: false, uncommitted: true },
        plain,
    );
    assert.deepEqual(unsent.lines.slice(1), [`${pad}Branch: ▸ develop ⇒ × staging ⇒ × main  （Push すると出せます）`]);
});
