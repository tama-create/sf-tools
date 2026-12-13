// src/io/run.ts の守りのテスト（本物の起動）。守りを外すと失敗するように書く（2026-12-01 のレビュー R6・R10・R14・R16）
import assert from "node:assert/strict";
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { envValue } from "../../src/io/resolve.ts";
import { run } from "../../src/io/run.ts";

const windows = process.platform === "win32";
const base = mkdtempSync(join(tmpdir(), "sft-guard-"));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const folder = (name: string) => {
    const path = join(base, name);
    mkdirSync(path, { recursive: true });
    return path;
};

const alive = (pid: number) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

/**
 * 子の子を起こして番号をファイルに書き、長く動く。子の子は TERM を無視する。
 * 切り離して起こす（Windows の Node は、切り離さない子を、親が終わると一緒に終わらせるので、守りを確かめられない）
 */
const parentOf = (pidFile: string) => {
    const grandchild = "process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000)";
    return `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit', detached: true });
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setTimeout(() => {}, 60000)`;
};

async function assertGone(pidFile: string) {
    const pid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(pid > 0);
    for (let i = 0; i < 80 && alive(pid); i += 1) await sleep(100);
    const left = alive(pid);
    if (left) process.kill(pid, "SIGKILL");
    assert.equal(left, false, "子の子が残っている");
}

test("時間切れで、TERM を無視する子の子も止まる", async () => {
    const pidFile = join(base, "timeout.pid");
    // 負荷が高いと、親が子の子を起こして番号を書くまでに、時間がかかる。時間切れが先に来ないよう、余裕を持つ
    const r = await run(process.execPath, ["-e", parentOf(pidFile)], { timeoutMs: 5_000 });
    assert.equal(r.code, 124);
    await assertGone(pidFile);
});

test("中断で、TERM を無視する子の子も止まる", async () => {
    const pidFile = join(base, "abort.pid");
    const stop = new AbortController();
    // 子の子の番号が書かれてから中断する（書かれる前に止めると、確かめる相手がいない）。負荷が高くても、20 秒までは待つ
    void (async () => {
        // 番号が書き終わるまで（ファイルができても、中身が空のあいだは）待つ
        const written = () => {
            try {
                return existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "";
            } catch {
                return false; // 読めない間は、まだ書き終わっていないものとして待つ
            }
        };
        for (let i = 0; i < 200 && !written(); i += 1) await sleep(100);
        stop.abort();
    })();
    const r = await run(process.execPath, ["-e", parentOf(pidFile)], { signal: stop.signal });
    assert.equal(r.code, 130);
    await assertGone(pidFile);
});

test("まとめた出力は行の単位でつなぐ（標準エラーが、標準出力の行の途中に入らない）", async () => {
    const code = `process.stdout.write('前半-'); setTimeout(() => { process.stderr.write('割り込み\\n'); setTimeout(() => process.stdout.write('後半\\n終わり'), 200) }, 200)`;
    const r = await run(process.execPath, ["-e", code]);
    assert.equal(r.output, "割り込み\n前半-後半\n終わり");
    assert.equal(r.stdout, "前半-後半\n終わり");
});

test("Windows: PATH に相対の項目があっても、今のフォルダの実行ファイルは動かさない", { skip: !windows }, async () => {
    const here = folder("植え込み");
    copyFileSync(process.execPath, join(here, "sft-planted.exe"));
    const env = { PATH: [".", "", "sub\\.."].join(delimiter) };
    // 相対の項目は、今のフォルダから探すことになるので、このプロセスも仕込んだ場所にいる状態で確かめる
    const before = process.cwd();
    process.chdir(here);
    try {
        await assert.rejects(run("sft-planted", ["--version"], { cwd: here, env }), /見つかりません/);
    } finally {
        process.chdir(before);
    }
});

test(
    "Windows: ComSpec が違う値でも、Windows の中の cmd.exe を使う。末尾が \\ の引数は断る",
    {
        skip: !windows,
    },
    async () => {
        const here = folder("cmd の確認");
        writeFileSync(join(here, "plain.cmd"), "@echo off\r\necho got %~1\r\n");
        const env = {
            PATH: `${here}${delimiter}${envValue(process.env, "PATH") ?? ""}`,
            ComSpec: join(here, "no-cmd.exe"),
        };
        const ok = await run("plain", ["x"], { env, allowCmdShell: true });
        assert.equal(ok.code, 0, ok.stderr);
        assert.match(ok.stdout, /^got x/);
        for (const bad of ["C:\\", "folder\\"]) {
            await assert.rejects(run("plain", [bad, "--new-window"], { env, allowCmdShell: true }), /渡せない値/);
        }
    },
);

test(
    "Windows: cmd.exe を通すとき、.cmd の中で名前だけで呼ぶものも、今のフォルダから動かさない",
    {
        skip: !windows,
    },
    async () => {
        const tools = folder("呼ぶ側");
        const here = folder("呼ばれる所");
        writeFileSync(join(tools, "caller.cmd"), "@echo off\r\nsft-bare\r\n");
        writeFileSync(join(here, "sft-bare.cmd"), "@echo off\r\necho planted\r\n");
        // この守りの変数が元から入っている環境でも確かめられるように、消してから動かす
        const env = {
            PATH: `${tools}${delimiter}${envValue(process.env, "PATH") ?? ""}`,
            NoDefaultCurrentDirectoryInExePath: undefined,
        };
        const r = await run("caller", [], { cwd: here, env, allowCmdShell: true });
        assert.ok(!r.output.includes("planted"), r.output);
        assert.notEqual(r.code, 0);
    },
);

test(
    "Windows: npm は、npm-prefix が教える場所の npm を優先し、なければ自分の隣を使う",
    {
        skip: !windows,
    },
    async () => {
        const own = folder("npm-own");
        const prefix = folder("npm-prefix 先");
        const bin = (top: string) => {
            const path = join(top, "node_modules", "npm", "bin");
            mkdirSync(path, { recursive: true });
            return path;
        };
        writeFileSync(join(own, "npm.cmd"), "@echo off\r\n");
        writeFileSync(join(bin(own), "npm-prefix.js"), `process.stdout.write(${JSON.stringify(`${prefix}\n`)})\n`);
        writeFileSync(join(bin(own), "npm-cli.js"), "process.stdout.write('own')\n");
        writeFileSync(join(bin(prefix), "npm-cli.js"), "process.stdout.write('from-prefix')\n");
        const env = { PATH: own };
        assert.equal((await run("npm", [], { env })).stdout, "from-prefix");
        unlinkSync(join(bin(prefix), "npm-cli.js"));
        assert.equal((await run("npm", [], { env })).stdout, "own");
    },
);
