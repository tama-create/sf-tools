/**
 * openssl が PATH になくても、Git for Windows に含まれるものを使う（src/io/resolve.ts）
 *
 * @packageDocumentation
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { resolveCommand } from "../../src/io/resolve.ts";

test(
    "openssl は、PATH になければ Git の中から探す。PATH にあれば、そちら",
    { skip: process.platform !== "win32" },
    async () => {
        const tmp = mkdtempSync(join(tmpdir(), "sft-openssl-"));
        const put = (...parts: string[]) => {
            const file = join(tmp, ...parts);
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, "");
            return file;
        };
        const context = (...path: string[]) => ({
            platform: "win32" as const,
            env: { PATH: path.join(";") },
            cwd: tmp,
            allowCmdShell: false,
            nodeOutput: async () => "",
        });
        try {
            put("Git", "cmd", "git.exe");
            put("Git", "mingw64", "bin", "git.exe");
            const bundled = put("Git", "usr", "bin", "openssl.exe");
            for (const dir of [join(tmp, "Git", "cmd"), join(tmp, "Git", "mingw64", "bin")]) {
                const found = await resolveCommand("openssl", context(dir));
                // mingw64\bin には openssl がない（この作り）ので、usr\bin のものになる
                assert.equal(found.file.toLowerCase(), bundled.toLowerCase());
            }
            const own = put("own", "openssl.exe");
            const first = await resolveCommand("openssl", context(join(tmp, "own"), join(tmp, "Git", "cmd")));
            assert.equal(first.file.toLowerCase(), own.toLowerCase());
            await assert.rejects(resolveCommand("openssl", context(join(tmp, "none"))), /コマンドが見つかりません/);
        } finally {
            rmSync(tmp, { recursive: true, force: true });
        }
    },
);
