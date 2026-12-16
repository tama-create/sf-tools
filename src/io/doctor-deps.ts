/**
 * sft doctor の外の部品の本物（雛形の場所・更新時刻・node の場所・実行権限・OS・印のファイル）。テストは、偽物を渡す（src/core/project/doctor.ts）
 *
 * @packageDocumentation
 */
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DoctorDeps } from "../core/project/doctor.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { realHookInstallDeps } from "./hook-install-deps.ts";
import { linkSharedTools, realSharedToolsPaths } from "./shared-tools.ts";

/** sft doctor の外の部品の本物を作る */
export function realDoctorDeps(box: Toolbox): DoctorDeps {
    return {
        ...realHookInstallDeps(),
        // GitHub Actions では、つながない（使い捨ての環境で、今までどおり npm install）
        linkTools: async () =>
            box.env("GITHUB_ACTIONS") !== "true" && linkSharedTools(box, realSharedToolsPaths(), "."),
        releaseTemplateDir:
            box.env("SF_TOOLS_RELEASE_TEMPLATE_DIR") ||
            fileURLToPath(new URL("../../config/install/release", import.meta.url)),
        mtime: (path) => {
            try {
                return statSync(path).mtimeMs;
            } catch {
                return 0;
            }
        },
        platform: process.platform,
        sfBrokenMark: box.env("SF_TOOLS_SF_BROKEN_MARK") || join(homedir(), ".sf-tools-sf-broken"),
        javaCheckStamp: box.env("SF_TOOLS_JAVA_CHECK_STAMP") || join(homedir(), ".sf-tools-java-check"),
        isExecutable: (path) => {
            try {
                accessSync(path, constants.X_OK);
                return true;
            } catch {
                return false;
            }
        },
    };
}
