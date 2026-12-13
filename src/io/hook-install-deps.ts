/**
 * sft hook install の外の部品の本物（今の node の場所・実行権限）。テストは、偽物を渡す（src/core/project/hook-install.ts）。
 * node の場所は、Homebrew の版つきの場所（`<接頭辞>/Cellar/node/<版>/bin/node`）なら、版を含まない同じ実体の場所（`<接頭辞>/bin/node`）に直して記録する
 * （Node を更新すると、版つきの場所は消えるので、PATH に node がない GUI の Git で、フックが止まるため）。
 *
 * @packageDocumentation
 */
import { chmodSync, existsSync, realpathSync } from "node:fs";
import type { HookInstallDeps } from "../core/project/hook-install.ts";

/** Homebrew の版つきの node の場所（接頭辞を取り出す） */
const CELLAR_NODE = /^(.*)\/Cellar\/[^/]+\/[^/]+\/bin\/node$/;

/**
 * 記録する node の場所を決める。Homebrew の版つきの場所なら、版を含まない同じ実体の場所があれば、そちらを返す。
 * それ以外（nvm など、版を外せないもの）は、そのまま返す。sameFile は、2 つの場所が同じ実体か（テストは偽物を渡す）
 */
export function stableNodePath(execPath: string, sameFile: (a: string, b: string) => boolean): string {
    const m = CELLAR_NODE.exec(execPath.replace(/\\/g, "/"));
    if (m === null) return execPath;
    const stable = `${m[1]}/bin/node`;
    return sameFile(stable, execPath) ? stable : execPath;
}

/** 2 つの場所が、同じ実体を指すか（どちらかがなければ false） */
function sameRealFile(a: string, b: string): boolean {
    try {
        return existsSync(a) && existsSync(b) && realpathSync(a) === realpathSync(b);
    } catch {
        return false;
    }
}

/** フックを入れるための外の部品の本物を作る（今の node の場所など） */
export function realHookInstallDeps(): HookInstallDeps {
    return {
        nodePath: stableNodePath(process.execPath, sameRealFile),
        makeExecutable: (path) => {
            if (process.platform !== "win32") chmodSync(path, 0o755);
        },
    };
}
