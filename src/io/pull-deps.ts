/**
 * sft pull の外の部品の本物（一時フォルダ・中身の印・バイト単位の写し）。テストは、偽物を渡す（src/core/daily/pull.ts）
 *
 * 中身の印は、テキストの改行コード（CRLF / LF）と、末尾の改行の有無の違いを無視する（組織から取得したファイルは、末尾に改行がないことがある）。バイナリ（NUL を含む）は、そのまま比べる
 *
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { PullDeps } from "../core/daily/pull.ts";
import { createAsk } from "../core/shared/ai-answers.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { askYesNo } from "../ui/confirm.ts";
import { loadCapabilityTable } from "./capability-file.ts";
import { assertNoLink } from "./no-link.ts";
import { realTempDeps } from "./temp-dir.ts";

/** 中身の印（改行コードと末尾の改行の違いを無視。バイナリはそのまま） */
export function digest(data: Buffer): string {
    const text = data.includes(0)
        ? data
        : Buffer.from(data.toString("latin1").replace(/\r\n/g, "\n").replace(/\n+$/, ""), "latin1");
    return createHash("sha1").update(text).digest("hex");
}

function gitBlob(ref: string, path: string): Promise<string | null> {
    return new Promise((resolve) => {
        execFile(
            "git",
            ["cat-file", "blob", `${ref}:${path}`],
            {
                encoding: "buffer",
                maxBuffer: 1 << 28,
                windowsHide: true,
                env: { ...process.env, SF_TOOLS_ANSWERS: undefined }, // AI 操作の答えは、子に渡さない
            },
            (error, stdout) => resolve(error ? null : digest(stdout)),
        );
    });
}

/** sft pull の外の部品の本物を作る */
export function realPullDeps(box: Toolbox): PullDeps {
    const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));
    return {
        ...realTempDeps("sf-pull-"),
        metasyncJs: box.env("SF_METASYNC_JS") || here("../../lib/metasync.js"),
        configDir: here("../../config"),
        digestFile: (path) => (existsSync(path) && statSync(path).isFile() ? digest(readFileSync(path)) : null),
        digestBlob: gitBlob,
        copyFile: (from, to) => {
            assertNoLink(to); // フォルダを作る前に調べる（リンクの先にフォルダを作らない）
            mkdirSync(dirname(to), { recursive: true });
            copyFileSync(from, to);
        },
        ask: createAsk(box, "pull", (q) => askYesNo(box.input, q)),
        capability: () => loadCapabilityTable(box.env),
    };
}
