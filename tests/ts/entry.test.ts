// 起動のテスト: 組み立てた結果を、入口（bin/sft.js）から本物の Node で動かす。先に npm run build が要る
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readVersion } from "../../src/io/package-version.ts";

const entry = fileURLToPath(new URL("../../bin/sft.js", import.meta.url));
const exec = promisify(execFile);

test("入口から --version を動かすと、版が出る", async () => {
    // SF_TOOLS_AI: 版の一覧を取るための通信をしないように
    const { stdout } = await exec(process.execPath, [entry, "--version"], {
        env: { ...process.env, SF_TOOLS_AI: "1" },
    });
    assert.equal(stdout.trim(), readVersion());
});

test("入口は、終了コードを返す（知らないサブコマンドは 1）", async () => {
    await assert.rejects(exec(process.execPath, [entry, "nosuch"]), { code: 1 });
});
