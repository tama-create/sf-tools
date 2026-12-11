// src/cli.ts の振り分けと終了コードのテスト（.ts をそのまま読み込む）
import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "../../src/cli.ts";
import { commands } from "../../src/commands/index.ts";
import { EXIT } from "../../src/core/shared/exit-codes.ts";
import { readVersion } from "../../src/io/package-version.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

async function run(...argv: string[]) {
    const { box, out, err } = fakeToolbox();
    const code = await main(argv, box);
    return { code, out: out.join("\n"), err: err.join("\n") };
}

test("引数なし・--help・-h は、使い方を出して 0", async () => {
    for (const argv of [[], ["--help"], ["-h"]]) {
        const r = await run(...argv);
        assert.equal(r.code, EXIT.ok);
        assert.match(r.out, /使い方: sft <サブコマンド>/);
        for (const c of commands) assert.ok(r.out.includes(c.name), `使い方に ${c.name} がある`);
        assert.equal(r.err, "");
    }
});

test("--version・-v・version は、版だけを出す", async () => {
    for (const argv of [["--version"], ["-v"], ["version"]]) {
        const r = await run(...argv);
        assert.equal(r.code, EXIT.ok);
        assert.equal(r.out, readVersion());
    }
});

test("サブコマンドの --help は、そのコマンドの説明を出す", async () => {
    const r = await run("version", "--help");
    assert.equal(r.code, EXIT.ok);
    assert.match(r.out, /使い方: sft version/);
});

test("知らないサブコマンドと、知らない引数は、1 で止まる", async () => {
    for (const argv of [["nosuch"], ["version", "--nosuch"]]) {
        const r = await run(...argv);
        assert.equal(r.code, EXIT.failure);
        assert.match(r.err, /^\[ERROR\] /);
        assert.equal(r.out, "");
    }
});

test("サブコマンドの表: 名前は重ならない", () => {
    const names = commands.map((c) => c.name);
    assert.equal(new Set(names).size, names.length);
});
