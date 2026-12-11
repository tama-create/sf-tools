// promote-check の外の部品の本物（一時フォルダ・マニフェストの作成）。テストは、偽物を渡す（src/core/promote-check.ts）
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildManifest } from "../core/manifest-build.ts";
import { pairsAll } from "../core/promote.ts";
import type { PromoteDeps } from "../core/promote-check.ts";
import type { Toolbox } from "../core/toolbox.ts";
import { removeTree } from "./temp-dir.ts";

export function realPromoteDeps(box: Toolbox): PromoteDeps {
    let count = 0;
    let base: string | null = null;
    return {
        makeTempDir: () => mkdtempSync(join(tmpdir(), "sf-promote-check-")),
        removeDir: (path) => {
            removeTree(path);
            if (base) removeTree(base);
        },
        buildPairs: async (dir, branch) => {
            base ??= mkdtempSync(join(tmpdir(), "sf-promote-manifest-"));
            const out = join(base, `m-${count++}`);
            const built = await buildManifest(box, dir, `sf-tools/release/${branch}`, out);
            if (built.kind !== "ok") return null;
            const pairs = pairsAll(built.packageXml + (built.destructiveXml ?? ""));
            return pairs.length > 0 ? pairs : null;
        },
    };
}
