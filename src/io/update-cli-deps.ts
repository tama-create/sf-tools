/**
 * sft update-cli の外の部品の本物（sf の更新のロック・書き込みの確かめ）。ロックの場所と形は、シェル版（sf-update-cli.sh・sf-log.sh）と同じ:
 *   ~/.sf-tools-upgrade.lock（SF_TOOLS_UPGRADE_LOCK で差し替え可）に PID=<数字> の 1 行。ないときだけ作る（O_EXCL）。
 *   持ち主が動いている = PID が生きていて、ロックが 2 時間より新しい。動いていなければ、途中で切れたものとして消し、もう一度だけ作る
 *
 * @packageDocumentation
 */
import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Toolbox } from "../core/shared/toolbox.ts";
import type { UpdateCliDeps } from "../core/shared/update-cli.ts";

const STALE_MS = 2 * 60 * 60 * 1000;

function holderAlive(path: string): string | null {
    let pid: string | undefined;
    try {
        pid = /^PID=([0-9]+)$/m.exec(readFileSync(path, "utf8"))?.[1];
        if (pid === undefined || pid === String(process.pid)) return null;
        if (Date.now() - statSync(path).mtimeMs >= STALE_MS) return null;
        process.kill(Number(pid), 0);
        return pid;
    } catch (e) {
        // EPERM は、別のユーザーの生きたプロセス（ロックを奪わない）
        return (e as NodeJS.ErrnoException).code === "EPERM" && pid !== undefined ? pid : null;
    }
}

function readLock(path: string): string {
    try {
        return readFileSync(path, "utf8");
    } catch {
        return "";
    }
}

function tryCreate(path: string): boolean {
    try {
        const fd = openSync(path, "wx");
        writeSync(fd, `PID=${process.pid}\n`);
        closeSync(fd);
        return true;
    } catch {
        return false;
    }
}

/** sf の更新のロックの場所（sf-update-cli.sh と同じ） */
export const upgradeLockPath = (box: Toolbox): string =>
    box.env("SF_TOOLS_UPGRADE_LOCK") || join(homedir(), ".sf-tools-upgrade.lock");

/** ほかのプロセスが、sf を更新しているか（ロックの PID が生きていて、古くない） */
export function upgradeRunning(box: Toolbox): boolean {
    return holderAlive(upgradeLockPath(box)) !== null;
}

/** sft update-cli の外の部品の本物を作る（sf の更新のロックなど） */
export function realUpdateCliDeps(box: Toolbox): UpdateCliDeps {
    const lock = upgradeLockPath(box);
    return {
        acquireLock: () => {
            if (tryCreate(lock)) return { kind: "ok" };
            const pid = holderAlive(lock);
            if (pid !== null) return { kind: "busy", pid };
            // 古いロックの回収。判断してから消すまでの間に、別のプロセスが回収して取り直していたら、その新しいロックは消さない
            const before = readLock(lock);
            if (readLock(lock) === before) rmSync(lock, { force: true });
            if (tryCreate(lock)) return { kind: "ok" };
            const again = holderAlive(lock);
            return again !== null ? { kind: "busy", pid: again } : { kind: "unwritable" };
        },
        releaseLock: () => {
            try {
                if (/^PID=([0-9]+)$/m.exec(readFileSync(lock, "utf8"))?.[1] === String(process.pid))
                    rmSync(lock, { force: true });
            } catch {
                // 自分のロックでなければ・読めなければ、触らない
            }
        },
        dirWritable: (path) => {
            const t = join(path, `.sf-tools-write-test-${process.pid}`);
            if (!tryCreate(t)) return false;
            rmSync(t, { force: true });
            return true;
        },
        sfBrokenMark: box.env("SF_TOOLS_SF_BROKEN_MARK") || join(homedir(), ".sf-tools-sf-broken"),
        platform: process.platform,
    };
}
