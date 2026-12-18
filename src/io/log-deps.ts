/**
 * sft log の外の部品の本物（lib/apexlog.js の場所・印のフォルダのロック・一時フォルダ・プロセスの生死）。テストは、偽物を渡す
 *
 * @packageDocumentation
 */
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CollectorDeps } from "../core/log/log-collector.ts";
import { type LogPullDeps, RUNTIME_SELF } from "../core/log/log-pull.ts";
import type { SessionDeps } from "../core/log/log-session.ts";
import type { LogSummarizeDeps } from "../core/log/log-summarize.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { removeTree } from "./temp-dir.ts";
import { upgradeRunning } from "./update-cli-deps.ts";

/** 別の環境のロックは、10 分で古いとみなす */
const FOREIGN_LOCK_AGE = 600;

/** 要約が使う部品の本物（lib/apexlog.js の場所。環境変数 SF_APEXLOG_JS で差し替えられる） */
export function realLogSummarizeDeps(box: Toolbox): LogSummarizeDeps {
    return { apexlogJs: box.env("SF_APEXLOG_JS") || fileURLToPath(new URL("../../lib/apexlog.js", import.meta.url)) };
}

/** そのプロセスが生きているか */
export function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM";
    }
}

/** ロックの印（「PID 環境 時刻」）から、古いロックか。同じ環境（と環境のない古い形）は持ち主の生死、別の環境は時刻で決める */
export function lockIsStale(line: string, nowSec: number, alive: (pid: number) => boolean = pidAlive): boolean {
    const [pid = "", rt = "", at = ""] = line.trim().split(/\s+/);
    if (!/^[0-9]+$/.test(pid)) return false;
    if (rt === "" || rt === RUNTIME_SELF) return !alive(Number(pid));
    if (!/^[0-9]+$/.test(at)) return false;
    return Number(at) <= nowSec && nowSec - Number(at) > FOREIGN_LOCK_AGE;
}

/** 回収の印の持ち主が、まだ回収しているか（PID が生きていて 10 分以内。中身が書かれる前は、1 分まで） */
function guardHeld(guard: string): boolean {
    try {
        const pid = readFileSync(guard, "utf8").trim();
        const age = Date.now() - statSync(guard).mtimeMs;
        // 回収は一瞬で終わる。古い印は、PID を別のプロセスが使い回しているとみなす
        return /^[0-9]+$/.test(pid) ? age <= 600_000 && pidAlive(Number(pid)) : age <= 60_000;
    } catch {
        return true; // いま消えた: 次の回で、やり直す
    }
}

/**
 * 残ったロックを回収する。回収の印（<dir>.reclaim.<古い印>.<番号>）を作れた 1 つだけが、中身を確かめ直して消す。
 * 印の持ち主が途中で終わっていれば、次の番号の印を作る（他人の印を消して取り合わない）。
 * ロックのフォルダがある間は、ほかは取り直せないので、生きたロックを消すことはない。進められなかったら false
 */
function reclaim(dir: string, line: string): boolean {
    const base = `${dir}.reclaim.${line.trim().replace(/[^A-Za-z0-9]+/g, "-")}`;
    let n = 0;
    for (; ; n++) {
        try {
            writeFileSync(`${base}.${n}`, String(process.pid), { flag: "wx" });
            break;
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EEXIST" || guardHeld(`${base}.${n}`)) return false;
        }
    }
    try {
        let now = "";
        try {
            now = readFileSync(join(dir, "pid"), "utf8");
        } catch {
            now = "";
        }
        if (now === line) rmSync(dir, { recursive: true, force: true });
        return true;
    } catch {
        return false;
    } finally {
        for (let i = 0; i <= n; i++) rmSync(`${base}.${i}`, { force: true });
    }
}

/** 印のフォルダのロック */
export function folderLock(): LogPullDeps["lock"] {
    /** 自分が取ったロックの pid ファイルの内容（同じ内容のときだけ外す） */
    const mine = new Map<string, string>();
    return {
        take: async (dir, tries) => {
            for (let i = 0; ;) {
                try {
                    mkdirSync(dirname(dir), { recursive: true }); // 新しいプロジェクトでは、logs/apex がまだない
                    mkdirSync(dir); // 作れたら自分のもの（すでにあれば失敗する）
                    try {
                        const tmp = join(dir, `pid.tmp.${process.pid}`);
                        const line = `${process.pid} ${RUNTIME_SELF} ${Math.floor(Date.now() / 1000)}\n`;
                        writeFileSync(tmp, line);
                        renameSync(tmp, join(dir, "pid"));
                        mine.set(dir, line);
                    } catch {
                        rmSync(dir, { recursive: true, force: true }); // pid のないロックを残さない（残ると、以後ずっと取れない）
                        return false;
                    }
                    return true;
                } catch (e) {
                    if ((e as NodeJS.ErrnoException).code !== "EEXIST") return false;
                }
                let line = "";
                try {
                    line = readFileSync(join(dir, "pid"), "utf8");
                } catch {
                    line = "";
                }
                if (lockIsStale(line, Math.floor(Date.now() / 1000))) {
                    if (reclaim(dir, line)) continue;
                }
                i++;
                if (i >= tries) return false;
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        },
        drop: (dir) => {
            // 古いとみなされて回収され、別のプロセスが取り直したロックは、消さない（pid のファイルがない = 別のプロセスが取っている途中も、消さない）
            let line = "";
            try {
                line = readFileSync(join(dir, "pid"), "utf8");
            } catch {
                line = "";
            }
            const own = mine.get(dir);
            if (own === undefined ? !line.startsWith(`${process.pid} ${RUNTIME_SELF} `) : line !== own) return;
            mine.delete(dir);
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

/** pull が使う部品の本物（印のフォルダのロック・一時フォルダ・フォルダの削除など） */
export function realLogPullDeps(box: Toolbox): LogPullDeps {
    return {
        ...realLogSummarizeDeps(box),
        lock: folderLock(),
        makeTempDir: () => mkdtempSync(join(tmpdir(), "sft-log-")),
        removeDir: removeTree,
        pidAlive,
    };
}

/** 取得役（同じプロセスの中で動く）の部品 */
export function realCollectorDeps(box: Toolbox): CollectorDeps {
    return { ...realLogPullDeps(box), pid: process.pid, pidAlive, upgradeRunning: () => upgradeRunning(box) };
}

/** 自動の取り始め（sft の起動）の部品。待つあいだに中断されたら、すぐ戻る */
export function realSessionDeps(box: Toolbox): SessionDeps {
    return {
        ...realCollectorDeps(box),
        interactive: process.stdin.isTTY === true,
        wait: (ms, signal) =>
            new Promise<void>((resolve) => {
                if (signal.aborted) return resolve();
                const t = setTimeout(done, ms);
                function done() {
                    clearTimeout(t);
                    signal.removeEventListener("abort", done);
                    resolve();
                }
                signal.addEventListener("abort", done);
            }),
    };
}
