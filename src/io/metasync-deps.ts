/**
 * sft metasync の外の部品の本物（一時フォルダ・lib/metasync.js と config/ の場所・今日の日付）。テストは、偽物を渡す（src/core/daily/metasync.ts）
 *
 * @packageDocumentation
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MetasyncDeps } from "../core/daily/metasync.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { askYesNo } from "../ui/confirm.ts";
import { removeTree } from "./temp-dir.ts";

/** sft metasync の外の部品の本物を作る */
export function realMetasyncDeps(box: Toolbox): MetasyncDeps {
    const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));
    return {
        makeTempDir: () => mkdtempSync(join(process.env.TMPDIR || tmpdir(), "sf-metasync-")),
        removeDir: removeTree,
        confirm: (q) => askYesNo(box.input, q),
        metasyncJs: box.env("SF_METASYNC_JS") || here("../../lib/metasync.js"),
        configDir: box.env("SF_METASYNC_CONFIG_DIR") || here("../../config"),
        today: () => {
            const d = box.clock.now();
            const p = (n: number): string => String(n).padStart(2, "0");
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
        },
    };
}
