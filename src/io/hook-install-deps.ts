/**
 * sft hook install の外の部品の本物（今の node の場所・実行権限）。テストは、偽物を渡す（src/core/project/hook-install.ts）
 *
 * @packageDocumentation
 */
import { chmodSync } from "node:fs";
import type { HookInstallDeps } from "../core/project/hook-install.ts";

/** フックを入れるための外の部品の本物を作る（今の node の場所など） */
export function realHookInstallDeps(): HookInstallDeps {
    return {
        nodePath: process.execPath,
        makeExecutable: (path) => {
            if (process.platform !== "win32") chmodSync(path, 0o755);
        },
    };
}
