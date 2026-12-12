// src/io/run.ts の起動のテスト（本物の起動。doc/design/rebuild-design.md 7.2）。3 つの OS の CI で動かす。
// 偽物の実行ファイル（node 本体と、npm の形の起動ファイル）を置き、日本語・空白・記号の引数がそのまま届くことを確かめる
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { envValue } from "../../src/io/resolve.ts";
import { mergeEnv, run } from "../../src/io/run.ts";

const windows = process.platform === "win32";
const trickyArgs = [
    "a b",
    'q"uote',
    "&",
    "%PATH%",
    "^",
    "!x!",
    "日本語",
    "",
    "trail\\",
    "a|b",
    "<in>",
    "x y\\",
    "--flag=値 1",
];

const base = mkdtempSync(join(tmpdir(), "sft-run-"));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const folder = join(base, "道具 の #1");
mkdirSync(join(folder, "node_modules", "fake", "bin"), { recursive: true });
const script = "process.stdout.write(JSON.stringify({ args: process.argv.slice(2), flags: process.execArgv }));\n";

// npm で入れたコマンドの形を作る。Windows は .cmd と中の .js、ほかは実行できる .js
if (windows) {
    writeFileSync(join(folder, "node_modules", "fake", "bin", "run.js"), script);
    writeFileSync(
        join(folder, "fakesf.cmd"),
        '@ECHO off\r\nSET "_prog=node"\r\n"%_prog%" --no-deprecation "%dp0%\\node_modules\\fake\\bin\\run.js" %*\r\n',
    );
    writeFileSync(join(folder, "plain.cmd"), "@echo off\r\necho got %~1\r\n");
} else {
    writeFileSync(join(folder, "fakesf"), `#!/usr/bin/env node\n${script}`);
    chmodSync(join(folder, "fakesf"), 0o755);
}
const pathWith = { PATH: `${folder}${delimiter}${envValue(process.env, "PATH") ?? ""}` };

test("実行ファイルに、日本語・空白・記号の引数がそのまま届く", async () => {
    const r = await run(process.execPath, [
        "-e",
        "process.stdout.write(JSON.stringify(process.argv.slice(1)))",
        "--",
        ...trickyArgs,
    ]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), trickyArgs);
});

test("npm の形のコマンドを名前で呼べて、引数がそのまま届く", async () => {
    const r = await run("fakesf", trickyArgs, { env: pathWith, cwd: folder });
    assert.equal(r.code, 0, r.stderr);
    const got = JSON.parse(r.stdout) as { args: string[]; flags: string[] };
    assert.deepEqual(got.args, trickyArgs);
    if (windows) assert.deepEqual(got.flags, ["--no-deprecation"]);
});

test("本物の npm を起動できる", async () => {
    const r = await run("npm", ["--version"], { timeoutMs: 60_000 });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test("本物の git を起動できる", async () => {
    const r = await run("git", ["--version"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^git version /);
});

test("終了コードと、標準出力・標準エラーを分けて返す。0 でなくても例外にしない", async () => {
    const r = await run(process.execPath, [
        "-e",
        "process.stdout.write('外'); process.stderr.write('内'); process.exitCode = 3",
    ]);
    assert.equal(r.code, 3);
    assert.equal(r.stdout, "外");
    assert.equal(r.stderr, "内");
    assert.ok(r.output.includes("外") && r.output.includes("内"));
});

test("標準入力を渡せる。省くと閉じるので、入力を待って止まらない", async () => {
    const echo =
        "process.stdin.setEncoding('utf8'); let s=''; process.stdin.on('data', d => s+=d).on('end', () => process.stdout.write('['+s+']'))";
    assert.equal((await run(process.execPath, ["-e", echo], { input: "入力" })).stdout, "[入力]");
    assert.equal((await run(process.execPath, ["-e", echo], { timeoutMs: 20_000 })).stdout, "[]");
});

test("環境変数を重ねる。undefined は消す", async () => {
    const show = "process.stdout.write(process.env.SFT_T1 + '/' + process.env.SFT_T2)";
    process.env.SFT_T2 = "消える";
    try {
        const r = await run(process.execPath, ["-e", show], { env: { SFT_T1: "足す", SFT_T2: undefined } });
        assert.equal(r.stdout, "足す/undefined");
    } finally {
        delete process.env.SFT_T2;
    }
    assert.deepEqual(mergeEnv({ Path: "a" }, { PATH: "b" }, "win32"), { PATH: "b" });
});

const sleeper = "setTimeout(() => {}, 60000)";
/** 子の子が出力の口を持ったまま、親子とも長く動く */
const parent = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(sleeper)}], { stdio: 'inherit' }); ${sleeper}`;

test("時間切れは 124。子の子がいても戻る", async () => {
    const begin = Date.now();
    const r = await run(process.execPath, ["-e", parent], { timeoutMs: 1_000 });
    assert.equal(r.code, 124);
    assert.equal(r.timedOut, true);
    assert.ok(Date.now() - begin < 20_000);
});

test("中断は 130", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 500);
    const r = await run(process.execPath, ["-e", sleeper], { signal: stop.signal });
    assert.equal(r.code, 130);
    assert.equal(r.aborted, true);
    const early = await run(process.execPath, ["-e", sleeper], { signal: stop.signal });
    assert.equal(early.code, 130);
});

test("本体が終われば、子の子が出力の口を持っていても戻る", async () => {
    const quick = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: 'inherit', detached: true }); c.unref(); process.stdout.write('done')`;
    const begin = Date.now();
    const r = await run(process.execPath, ["-e", quick], { timeoutMs: 30_000 });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "done");
    assert.ok(Date.now() - begin < 7_000);
});

test("見つからないコマンドは例外", async () => {
    await assert.rejects(run("sft-no-such-command", []), /sft-no-such-command/);
});

test("Windows: 今いるフォルダの同じ名前の実行ファイルは、動かさない", { skip: !windows }, async () => {
    writeFileSync(join(folder, "sft-planted.cmd"), "@echo off\r\necho planted\r\n");
    await assert.rejects(run("sft-planted", [], { cwd: folder, allowCmdShell: true }), /見つかりません/);
});

test("Windows: npm の形でない .cmd は、許したときだけ動く。危ない引数は断る", { skip: !windows }, async () => {
    await assert.rejects(run("plain", ["x"], { env: pathWith }), /cmd\.exe を通さないと/);
    const ok = await run("plain", ["日本語 と 空白"], { env: pathWith, allowCmdShell: true });
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /^got /);
    for (const bad of ["a&whoami", "%PATH%", 'a"b']) {
        await assert.rejects(run("plain", [bad], { env: pathWith, allowCmdShell: true }), /渡せない値/);
    }
});
