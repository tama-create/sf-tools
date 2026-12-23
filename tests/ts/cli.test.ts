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

test("使い方は、開発者・管理者専用・自動の 3 つに分けて並べる。管理者専用のコマンドの --help にも、そう書く", async () => {
    const fake = fakeToolbox();
    assert.equal(await main(["--help"], fake.box), 0);
    const text = fake.out.join("\n");
    const at = [
        "開発者が使うコマンド",
        "\n  push ",
        "管理者専用のコマンド",
        "\n  project ",
        "自動で動くコマンド",
        "\n  release ",
        "共通:",
    ];
    const found = at.map((s) => text.indexOf(s));
    assert.ok(
        found.every((i) => i >= 0),
        JSON.stringify(found),
    );
    assert.deepEqual(
        found,
        [...found].sort((a, b) => a - b),
    );
    for (const [name, marked] of [
        ["project", true],
        ["push", false],
    ] as const) {
        const one = fakeToolbox();
        await main([name, "--help"], one.box);
        assert.equal(one.out.join("\n").includes("【管理者専用】"), marked, name);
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
