/**
 * ランチャー（sft を引数なしで、force-* の中で打ったときのメニュー）（doc/design/architecture.md 6.1）。
 * 項目は、サブコマンドの表（menu を持つもの）から作る。番号のキーを押すとすぐ動き（Enter は要らない）、終わるとメニューに戻る。
 * q と入力の終わりで終了（0）。範囲外の文字は聞き直す。矢印・端末からの通知・Ctrl+C など文字でないものは、黙って読み捨てる（プロンプトを重ねない。Ctrl+C は、メニューの中では無効: 誤って閉じない: 6.3）。
 * 何も打たずに Enter: メニューを描き直し、裏の判定をやり直す（PR のマージは先端のコミットを変えないため、保存した結果では次の段階に変わらない）。
 * 判定が動いているあいだの Enter は、描き直すだけ（2 つ同時には動かさない）。
 * 見出し（core/launcher-status.ts）は、メニューを描くたびに作る。入力を 5 秒ずつ待ち、デバッグログの状態（準備中・取得中）が
 * 変わった・裏の判定（sft pr --status）が終わったら、コマンドを動かさずに描き直す（待っている入力は、そのまま続ける）。
 * ただし、描く内容が前回と同じなら、何も出さない（comparable: Log の括弧の中の期限・本数・最後の取得の時刻や、「更新中」の点灯・消灯だけの違いでは、同じメニューを流さない）。
 * 描き直すときは、端末（deps.screen）なら、前のメニューの一番上までカーソルを戻し（ESC [ n A）、下を消して（ESC [ J）から、同じ場所に描く（下へ流さない）。
 * 戻る行数は、描いたメニューの行数と、入力の行（キーの読み取りが出す改行・聞き直し）から数える。
 * 項目を動かすときも、端末なら、今のメニューを消してから、その場所に項目の出力を始める（メニューが、出力の上と下に 2 つ並ばない）。終わったあとのメニューは、出力の下に描く。
 * 端末でない・メニューが画面に収まらない（画面より高い・右端の近くで終わる行があって、折り返しの行数が読めない）・項目を動かして出力が入ったあとは、戻らずに、下へ流す。
 * confirm を持つ項目（Deploy・Dryrun・SwitchOrg）は、選んだあと、動かす前に「実行しますか？ [Y/N]」と聞く（deps.confirmBeforeRun。誤って押したときのため。Y・y のときだけ動かす。それ以外は動かさず、メニューに戻る）。
 * 結果は 1 行（<名前> は、項目の表示名 label）: 0 →「✓ <名前>: 終わりました（成功）」/ それ以外 →「✗ <名前>: 失敗、または中断しました（終了コード N）」。
 * 版は固定: 自分のファイルの書き換わりを見て読み込み直すことはしない（architecture.md 4.2）。
 * 組織への接続・doctor・デバッグログの取得は、開く前に src/core/daily/start.ts が行う。項目 Start は、組織の接続・VS Code・doctor をやり直す（src/commands/start.ts。ランチャーは開き直さない）
 *
 * @packageDocumentation
 */

import { targetsAllEmpty } from "../core/daily/promote-check.ts";
import {
    apexlogState,
    fillUpstream,
    makePaint,
    parseGitStatus,
    parseNextError,
    parsePrevStatus,
    statusLines,
    targetOrg,
    uncommittedTargets,
} from "../core/shared/launcher-status.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";

/** ランチャーの項目 1 つ（番号のキーで動くサブコマンド） */
export type LauncherItem = {
    /** サブコマンドの名前（▶ の行に出す） */
    name: string;
    label: string;
    description: string;
    /** 線を引いて分ける組（0 = 取り込む・1 = 確かめる、リリースする・2 = 保存して PR を出す・3 = 組織の切り替え） */
    group: number;
    /** 選んだあとに、「実行しますか？」と確かめるか（deps.confirmBeforeRun のとき） */
    confirm?: boolean;
    run: () => Promise<number>;
};

/** ランチャーが使う部品（項目・フォルダ名・色・見直しの待ち・裏の判定とその時間切れ） */
export type LauncherDeps = {
    items: readonly LauncherItem[];
    folderName: string;
    /** 見出しに出す、動いている SF-TOOLS の版 */
    version: string;
    color: boolean;
    /** 次の見直しまで待つ（5 秒。プロセスの終わりを止めない） */
    tick: () => Promise<void>;
    /** 裏の判定（sft pr --status）を始める。終われば解決する。頼めなければ null */
    startPrStatus: (() => Promise<unknown>) | null;
    /** 裏の判定の時間切れ（90 秒。省略なら待ち続ける）。先に解決したら、判定は終わらなかったものとして理由つきで出す */
    checkTimeout?: () => Promise<void>;
    /** ランチャーを開く前に始めた判定（あれば、最初の描画で、これを待つ。同じ判定を、もう一度始めない） */
    earlyCheck?: { promise: Promise<unknown>; done: () => boolean };
    /** 項目を選んだあと、動かす前に「実行しますか？ [Y/N]」と聞く（誤って押したときのため。Y・y のときだけ動かす。VS Code の拡張機能の確認のダイアログと同じ）。省略なら聞かない */
    confirmBeforeRun?: boolean;
    /**
     * 端末の画面（端末のときだけ渡す）。あれば、メニューを描き直すとき、カーソルを戻して同じ場所に描く（下へ流さない）。
     * 端末の幅より長い行は、折り返した行数で数える。なければ・メニューが画面に収まらないとき（行が多い・折り返すかどうかが読めない）は、下へ流す。
     * raw は、改行を足さずに文字を出す
     */
    screen?: { columns: () => number; rows: () => number; raw: (text: string) => void };
    /** 裏で動く手元の準備。終わるまで、選んだ項目は動かさずに待つ。出す行（警告）があれば、終わったあとに出す */
    background?: { done: () => boolean; wait: () => Promise<void>; take: () => string[] };
};

/** 裏の判定を、この時間ごとにやり直す（60 秒） */
const RECHECK_MS = 60_000;
const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

/** 東アジアの全角（幅 2）か。曖昧な幅の記号（⇒ ▸ ✓ × ─ など）は 1 として数える */
function isWide(c: number): boolean {
    return (
        (c >= 0x1100 && c <= 0x115f) ||
        (c >= 0x2e80 && c <= 0x303e) ||
        (c >= 0x3041 && c <= 0x33ff) ||
        (c >= 0x3400 && c <= 0x4dbf) ||
        (c >= 0x4e00 && c <= 0x9fff) ||
        (c >= 0xa000 && c <= 0xa4cf) ||
        (c >= 0xac00 && c <= 0xd7a3) ||
        (c >= 0xf900 && c <= 0xfaff) ||
        (c >= 0xfe30 && c <= 0xfe6f) ||
        (c >= 0xff00 && c <= 0xff60) ||
        (c >= 0xffe0 && c <= 0xffe6) ||
        (c >= 0x1f300 && c <= 0x1f64f) ||
        (c >= 0x1f900 && c <= 0x1f9ff) ||
        (c >= 0x20000 && c <= 0x3fffd)
    );
}

/** 端末での表示の幅（色の指定は除く。全角は 2） */
export function displayWidth(text: string): number {
    let width = 0;
    for (const ch of text.replace(ANSI, "")) width += isWide(ch.codePointAt(0) ?? 0) ? 2 : 1;
    return width;
}

/**
 * 描いた内容の比べ用: 色を除き、「更新中」の点灯・消灯の違いと、Log の括弧の中（期限・本数・最後の取得の時刻）の違いを除く
 * （結果が変わらないなら、描き直さない。括弧の中は、取得のたびに変わるため、含めると、同じメニューが何度も流れる）
 */
export function comparable(text: string): string {
    return (
        text
            .replace(ANSI, "")
            .replace(/（前回の結果。更新中…）/g, "（前回の結果）")
            .replace(/ {2}（更新中…）/g, "")
            // 括弧を除くのは、見出しの Log の状態の括弧だけ（ほかの行の括弧や、「⚠ Log:」の警告の文は、変わったら描き直す）
            .replace(/((?<!⚠ )Log: [^()\n]*)\([^()\n]*\)/g, "$1(…)")
    );
}

/** 「更新中」の表示（Branch の行） */
const UPDATING = /更新中…/;

const LINE = "──────────────────────────────────────────────────";
const readOrNull = (box: Toolbox, path: string): string | null => {
    try {
        return box.files.exists(path) ? box.files.readText(path) : null;
    } catch {
        return null;
    }
};

/** ランチャーを動かす。番号のキーですぐ動き、終わるとメニューに戻る。q と入力の終わりで終了（0） */
export async function runLauncher(args: readonly string[], box: Toolbox, deps: LauncherDeps): Promise<number> {
    const paint = makePaint(deps.color);
    const err = (l: string) => box.output.err(l);
    if (args.length > 0) {
        err(paint.yellow("  ⚠ 引数は付けません"));
        return 1;
    }
    if (!deps.folderName.startsWith("force-")) {
        err(paint.yellow("  ⚠ force-* ディレクトリ内で実行してください。"));
        return 1;
    }
    const { items } = deps;
    const prompt = `  番号を入力 (1-${items.length} / Enter で再表示 / q で終了): `;
    /** 裏の判定を最後に頼んだときの、先端のコミットと対象のファイルの空・空でない */
    let checkedKey = "";
    let checking = false;
    let checkDone = false;
    /** Enter で頼まれた判定のやり直し（次に描くとき、保存した結果を使わずに判定する） */
    let recheck = false;
    /** 裏の判定が時間切れで終わったか（次に判定を始めるまで） */
    let timedOut = false;
    let earlyUsed = false;
    /** 裏の判定を最後に始めた時刻（ミリ秒）。GitHub 側の変化（PR のマージなど）に追いつくため、一定時間ごとに判定し直す */
    let lastCheckAt = box.clock.now().getTime();

    const wantCheckFor = (head: string, key: string) => head !== "" && key !== checkedKey;
    const targetsEmpty = (branch: string): boolean | null => targetsAllEmpty(box, branch);
    const envBranches = (): string[] => {
        const text = readOrNull(box, "sf-tools/config/branches.txt") ?? "";
        return text
            .split("\n")
            .map((l) => l.replace(/\r$/, "").trim())
            .filter((l) => l !== "" && !l.startsWith("#"));
    };

    /** 最後に描いた内容（comparable）。変わらないときは、タイマーによる描き直しを省く */
    let lastDrawn = "";
    /** 最後に描いた内容（色つき）。「更新中」が画面に残っているかを見る */
    let lastRaw = "";

    /**
     * 描いたメニューの一番上の行から、今のカーソルがある行までの行数（カーソルを戻して描き直すための印）。
     * -1 は、位置が分からない（まだ描いていない・項目を動かして出力が入った・画面に収まらなかった）→ 戻らずに下へ流す
     */
    let cursorRow = -1;
    /** メニューが端末で占める行数（折り返した分を含む）。画面に収まらない・折り返すかどうかが読めないときは -1 */
    const screenRows = (block: readonly string[]): number => {
        const screen = deps.screen;
        if (screen === undefined) return -1;
        const columns = screen.columns();
        const rows = screen.rows();
        if (columns <= 0 || rows <= 0 || displayWidth(prompt) + 2 >= columns) return -1;
        let total = 0;
        for (const line of block) {
            const width = displayWidth(line);
            const rest = width % columns;
            // 右端の近くで終わる行は、記号の幅の違い・全角の送りで、行数が変わりうる
            if (width + 2 >= columns && (rest <= 2 || rest >= columns - 2)) return -1;
            total += Math.max(1, Math.ceil(width / columns));
        }
        return total + 3 < rows ? total : -1;
    };

    /**
     * onlyIfChanged: 描く内容が前回と同じなら、何も出さない（判定は動かす）。
     * 戻り値: "none" 描かなかった / "flow" 下へ流した / "place" 前のメニューを消して、同じ場所に描いた（カーソルは、メニューの下）
     */
    const draw = async (onlyIfChanged = false): Promise<"none" | "flow" | "place"> => {
        const st = await box
            .run("git", ["status", "--porcelain=v2", "--branch", "--untracked-files=all"])
            .catch(() => null);
        const statusText = await fillUpstream(box, st !== null && st.code === 0 ? st.stdout : "");
        const git = parseGitStatus(statusText);
        const empty = targetsEmpty(git.branch);
        const key = `${git.head} ${empty}`;
        const nextStatusText = readOrNull(box, "sf-tools/logs/next-status.txt");
        // 開く前に始めた判定は、最初の描画で引き継ぐ（終わっていれば、結果のファイルをそのまま使う。動いていれば、終わりを待つ）
        if (deps.earlyCheck && !earlyUsed) {
            earlyUsed = true;
            checkedKey = key;
            if (!deps.earlyCheck.done()) {
                checking = true;
                const limit = deps.checkTimeout;
                Promise.race([
                    deps.earlyCheck.promise,
                    ...(limit
                        ? [
                              limit().then(() => {
                                  timedOut = true;
                              }),
                          ]
                        : []),
                ]).finally(() => {
                    checking = false;
                    checkDone = true;
                });
            }
        }
        const fresh = recheck && !checking && deps.startPrStatus !== null;
        if (fresh) checkedKey = "";
        recheck = false;
        const { lines, wantCheck } = statusLines(
            {
                git,
                org: targetOrg(readOrNull(box, ".sf/config.json")),
                apexlog: readOrNull(box, "logs/apex/.status"),
                nextStatus: nextStatusText, // 判定し直すあいだも、前回の結果を出す（「更新中」を添える）
                prev: parsePrevStatus(nextStatusText, git.branch, box.clock.now().getTime()),
                error:
                    parseNextError(nextStatusText, git.head) ||
                    (timedOut ? "時間切れ（判定が終わりませんでした）" : ""),
                targetsEmpty: empty,
                uncommitted: uncommittedTargets(statusText, git.branch),
                envBranches: envBranches(),
                checking: checking || (wantCheckFor(git.head, key) && deps.startPrStatus !== null), // これから始める分も「確かめています」
                refresh: fresh,
                version: deps.version,
            },
            paint,
        );
        // 使える結果がない → 裏で判定する（先端のコミットと対象の空・空でないの組ごとに 1 回。失敗しても繰り返さない）
        if (wantCheck && wantCheckFor(git.head, key) && deps.startPrStatus !== null) {
            checkedKey = key;
            checking = true;
            timedOut = false;
            lastCheckAt = box.clock.now().getTime();
            const limit = deps.checkTimeout;
            Promise.race([
                deps.startPrStatus(),
                ...(limit
                    ? [
                          limit().then(() => {
                              timedOut = true;
                          }),
                      ]
                    : []),
            ])
                .catch(() => undefined)
                .finally(() => {
                    checking = false;
                    checkDone = true;
                });
        }
        const block: string[] = ["", paint.dim(`  ${LINE}`), ...lines, paint.dim(`  ${LINE}`)];
        items.forEach((item, i) => {
            if (i > 0 && item.group !== items[i - 1]?.group) block.push(paint.dim("  ──────────"));
            block.push(
                `  ${paint.cyan(`[${i + 1}]`)} ${paint.bold(item.label.padEnd(11))} ${paint.dim(item.description)}`,
            );
        });
        block.push(paint.dim(`  ${LINE}`));
        const raw = block.join("\n");
        const same = comparable(raw);
        // 画面が変わらないのに、メニューを流さない。ただし、画面に「更新中」が残っているときは、消すために描き直す（残すと、終わったあとも更新中に見える）
        if (onlyIfChanged && same === lastDrawn && (raw === lastRaw || UPDATING.test(raw) || !UPDATING.test(lastRaw)))
            return "none";
        lastDrawn = same;
        lastRaw = raw;
        const height = screenRows(block);
        const fits = height >= 0;
        const screen = deps.screen;
        // 前のメニューが画面に残っていて、位置が分かるときは、その一番上まで戻って、下を消してから描く（同じメニューを流さない）
        const inPlace = fits && screen !== undefined && cursorRow >= 0 && cursorRow + 1 < screen.rows();
        if (inPlace) screen.raw(`${cursorRow > 0 ? `${ESC}[${cursorRow}A` : ""}\r${ESC}[J`);
        for (const l of block) err(l);
        cursorRow = height; // 描き終えたカーソルは、メニューの下の行（そこに入力の行が出る）
        return inPlace ? "place" : "flow";
    };
    for (;;) {
        await draw();
        let shown = apexlogState(readOrNull(box, "logs/apex/.status"));
        let pending = box.input.readKey(prompt);
        /** 待っている入力が、プロンプトを出したか（出していれば、文字でないキーを読み捨てるとき、改行が 1 つ入る） */
        let prompted = true;
        let chosen: LauncherItem | null = null;
        while (chosen === null && !recheck) {
            const got = await Promise.race([pending.then((key) => ({ key })), deps.tick().then(() => null)]);
            if (got === null) {
                // 待ち切れ: 準備中・取得中の状態が変わった・裏の判定が終わったら、描き直す（本数・期限の更新では描き直さない）
                const now = apexlogState(readOrNull(box, "logs/apex/.status"));
                const logChanged = (shown === "starting" || shown === "collecting") && now !== shown;
                // 一定時間たったら、判定をやり直す（ブラウザで PR をマージして戻ったときなど。Enter を待たずに、前回の結果を出したまま更新する）
                const stale =
                    !checking && deps.startPrStatus !== null && box.clock.now().getTime() - lastCheckAt >= RECHECK_MS;
                if (stale) {
                    recheck = true;
                    lastCheckAt = box.clock.now().getTime(); // 判定が始まらない場合（環境ブランチなど）に、毎回描き直さない
                }
                const notes = deps.background?.take() ?? [];
                if (notes.length > 0) {
                    // 裏の準備の警告。メニューの下に出し、その下にメニューを描き直す
                    err("");
                    for (const l of notes) err(l);
                    cursorRow = -1;
                    lastDrawn = "";
                    lastRaw = "";
                }
                if (logChanged || checkDone || stale || notes.length > 0) {
                    checkDone = false;
                    const printed = await draw(true); // 表示が変わらなければ、何も出さない（判定の更新中の点灯・消灯だけでは、描き直さない）
                    shown = now;
                    // 同じ場所に描いたときは、入力の行を、改行なしで出す（待っている入力の行と同じ形。カーソルが、その行の末尾に来る）
                    if (printed === "place") deps.screen?.raw(prompt);
                    else if (printed === "flow") err(prompt);
                    prompted = true;
                }
                continue;
            }
            const { key } = got;
            if (key === null) {
                err("");
                return 0;
            }
            if (key === "q" || key === "Q") {
                err(paint.dim("  終了します")); // このあとに後始末があるので、済んだ言い方にしない
                err("");
                return 0;
            }
            if (key === "" || key === "\r" || key === "\n") {
                if (cursorRow >= 0 && prompted) cursorRow++; // プロンプトを出した入力は、Enter で改行を 1 つ出す
                recheck = true;
                continue;
            }
            const n = /^[1-9]$/.test(key) ? Number(key) : 0;
            const item = n >= 1 && n <= items.length ? items[n - 1] : undefined;
            if (item) chosen = item;
            else if (/^[ -~]$/.test(key)) {
                if (cursorRow >= 0) cursorRow++; // 打った文字と改行が、入力の行に出る
                pending = box.input.readKey(prompt); // 範囲外の文字は、打った文字を出して、聞き直す
                prompted = true;
            } else {
                if (cursorRow >= 0 && prompted) cursorRow++; // プロンプトを出した入力は、文字でないキーでも、改行を 1 つ出す
                pending = box.input.readKey(""); // 矢印・端末からの通知・Ctrl+C など、文字でないものは、黙って読み捨てる（プロンプトを重ねない）
                prompted = false;
            }
        }
        if (chosen === null) continue; // Enter: 描き直す
        if (deps.confirmBeforeRun === true && chosen.confirm === true) {
            // 誤って押したときのため、動かす前に確かめる（打って Enter。聞いた行ごとに、メニューの下に 1 行増える）。
            // 何も打たない Enter は聞き直す（メニューの番号のあとに押した Enter で、答えにしない）
            let answer: string | null = "";
            while (answer === "") {
                answer = await box.input.readChoice(
                    `  「${chosen.label}」を実行しますか？ ${paint.dim(chosen.description)} [Y/N]: `,
                );
                if (cursorRow >= 0) cursorRow++;
            }
            if (answer !== "y" && answer !== "Y") {
                if (answer === null) {
                    err("");
                    return 0;
                }
                err(paint.dim("  実行しませんでした"));
                if (cursorRow >= 0) cursorRow++;
                continue; // メニューを描き直す
            }
        }
        // 項目の出力は、今のメニューを消した場所から始める（メニューが、出力の上と下に 2 つ並ばないように。メニューは、終わったあとに、出力の下へ 1 つだけ描く）
        const screen = deps.screen;
        if (screen !== undefined && cursorRow >= 0 && cursorRow + 2 < screen.rows()) {
            screen.raw(`${ESC}[${cursorRow + 1}A\r${ESC}[J`); // 打った番号と改行（+1）の分も戻る
        }
        cursorRow = -1; // 項目の出力が入るので、メニューの位置は分からなくなる（次のメニューは、出力の下に描く）
        err("");
        err(paint.green(`  ▶ sft ${chosen.name}`));
        err("");
        const background = deps.background;
        if (background !== undefined) {
            // 準備の途中（npm install など）に、項目を重ねて動かさない
            if (!background.done()) {
                err("[INFO] 手元の準備の終わりを待っています...");
                await background.wait();
            }
            for (const l of background.take()) err(l);
        }
        let rc: number;
        try {
            rc = await chosen.run();
        } catch (e) {
            err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            rc = 1;
        }
        recheck = true; // 項目を動かすと、状況が変わることがある（push・PR の作成など）。次に描くとき、前回の結果を出したまま判定し直す
        err("");
        err(
            rc === 0
                ? paint.boldGreen(`  ✓ ${chosen.label}: 終わりました（成功）`)
                : paint.boldRed(`  ✗ ${chosen.label}: 失敗、または中断しました（終了コード ${rc}）`),
        );
    }
}
