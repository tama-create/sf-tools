// sft log の外の部品の本物（lib/apexlog.js の場所・印のフォルダのロック・一時フォルダ・プロセスの生死）。テストは、偽物を渡す
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CollectorDeps } from "../core/log-collector.ts";
import { type LogPullDeps, RUNTIME_SELF } from "../core/log-pull.ts";
import type { SessionDeps } from "../core/log-session.ts";
import type { LogSummarizeDeps } from "../core/log-summarize.ts";
import type { Toolbox } from "../core/toolbox.ts";
import { upgradeRunning } from "./update-cli-deps.ts";

/** 別の環境のロックは、10 分で古いとみなす（シェル版の FOREIGN_LOCK_AGE と同じ） */
const FOREIGN_LOCK_AGE = 600;

export function realLogSummarizeDeps(box: Toolbox): LogSummarizeDeps {
  return { apexlogJs: box.env("SF_APEXLOG_JS") || fileURLToPath(new URL("../../lib/apexlog.js", import.meta.url)) };
}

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

/** 印のフォルダのロック（シェル版の lock_take・lock_drop と同じ形） */
export function folderLock(): LogPullDeps["lock"] {
  return {
    take: async (dir, tries) => {
      for (let i = 0; ; ) {
        try {
          mkdirSync(dir); // 作れたら自分のもの（すでにあれば失敗する）
          const tmp = join(dir, `pid.tmp.${process.pid}`);
          writeFileSync(tmp, `${process.pid} ${RUNTIME_SELF} ${Math.floor(Date.now() / 1000)}\n`);
          renameSync(tmp, join(dir, "pid"));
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
          rmSync(dir, { recursive: true, force: true });
          continue;
        }
        i++;
        if (i >= tries) return false;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    },
    drop: (dir) => rmSync(dir, { recursive: true, force: true }),
  };
}

export function realLogPullDeps(box: Toolbox): LogPullDeps {
  return {
    ...realLogSummarizeDeps(box),
    lock: folderLock(),
    makeTempDir: () => mkdtempSync(join(tmpdir(), "sft-log-")),
    removeDir: (path) => rmSync(path, { recursive: true, force: true }),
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
