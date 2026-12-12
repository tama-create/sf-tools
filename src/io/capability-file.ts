/**
 * 可否の表（config/metadata-capability.txt）を読む。場所は、環境変数 SF_CHECK_CAPABILITY_FILE か、パッケージの config/。
 * 表のファイルがなければ null（可否の確認をしない。シェル版の sf-check.sh と同じ）
 *
 * @packageDocumentation
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type CapabilityRow, parseCapabilityTable } from "../core/daily/metadata-types.ts";

/** 可否の表を読む。ファイルがなければ null（可否の確認をしない） */
export function loadCapabilityTable(
    env: (name: string) => string | undefined,
): ReadonlyMap<string, CapabilityRow> | null {
    const path =
        env("SF_CHECK_CAPABILITY_FILE") ||
        fileURLToPath(new URL("../../config/metadata-capability.txt", import.meta.url));
    if (!existsSync(path)) return null;
    return parseCapabilityTable(readFileSync(path, "utf8"));
}
