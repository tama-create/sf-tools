// tests/e2e/run-core.ts のテスト（確認の記録・sft の実行・拒否の確認・待ち）
import assert from "node:assert/strict";
import { delimiter } from "node:path";
import { test } from "node:test";
import type { RunOptions, RunResult } from "../../src/core/shared/toolbox.ts";
import {
    Checker,
    type ExecCtx,
    execSft,
    formatElapsed,
    insideTestWork,
    runOk,
    runRefused,
    waitUntil,
} from "../e2e/run-core.ts";
import { result } from "./fake-toolbox.ts";

const ENV = { E2E_HOME_ROOT: "/c/home", E2E_OWNER: "my-org", E2E_PAT_TOKEN: "ghp_secretvalue", PATH: "/usr/bin" };
const DIR = "/c/home/my-org/e2e-20261207-101500";

function ctxWith(
    respond: (
        command: string,
        args: readonly string[],
        options: RunOptions | undefined,
    ) => RunResult | Promise<RunResult>,
    over: Partial<ExecCtx> = {},
) {
    const files = new Map<string, string>();
    const logs: string[] = [];
    const calls: { command: string; args: readonly string[]; options: RunOptions | undefined }[] = [];
    let t = 0;
    const ctx: ExecCtx = {
        run: async (command, args, options) => {
            calls.push({ command, args, options });
            const r = await respond(command, args, options);
            if (r.output !== "") options?.onChunk?.(r.output, "stdout");
            return r;
        },
        env: ENV,
        log: (l, s) => logs.push(`${l} ${s}`),
        sleep: async (ms) => {
            t += ms;
        },
        now: () => t,
        guardOk: true,
        sft: ["node", "/x/sft.js"],
        shimDir: "/shim",
        platform: "linux",
        tmp: "/tmp/e2e-run.abc123",
        isDir: () => true,
        writeFile: (p, s) => {
            files.set(p, s);
        },
        appendFile: (p, s) => {
            files.set(p, (files.get(p) ?? "") + s);
        },
        readFile: (p) => files.get(p) ?? null,
        ...over,
    };
    return { ctx, files, logs, calls };
}

test("確認の記録: 成功・失敗を数える。例外は FAIL（戻り値 false）で、止まらない", async () => {
    const logs: string[] = [];
    const c = new Checker((l, s) => logs.push(`${l} ${s}`));
    assert.equal(await c.chk("a", () => true), true);
    assert.equal(await c.chk("b", async () => false), false);
    assert.equal(
        await c.chk("c", () => {
            throw new Error("boom");
        }),
        false,
    );
    assert.deepEqual([c.pass, c.fail], [1, 2]);
    assert.ok(logs.includes("SUCCESS   [PASS] a"));
    assert.ok(logs.includes("ERROR   [FAIL] b"));
    assert.ok(logs.some((l) => l.includes("例外: boom")));
});

test("経過時間の表示", () => {
    assert.equal(formatElapsed(0), "0 分 0 秒");
    assert.equal(formatElapsed(125_000), "2 分 5 秒");
    assert.equal(formatElapsed(-5), "0 分 0 秒");
});

test("実行できるフォルダ: テスト用の作業フォルダ（e2e-日時）の中だけ。バックスラッシュ・末尾のスラッシュも同じ", () => {
    assert.equal(insideTestWork(ENV, DIR), true);
    assert.equal(insideTestWork(ENV, `${DIR}/admin/force-e2e`), true);
    assert.equal(insideTestWork(ENV, "C:\\x".replace("C:\\x", "/c/home\\my-org\\e2e-20261207-101500\\admin")), true);
    assert.equal(insideTestWork(ENV, "/c/home/my-org/other"), false);
    assert.equal(insideTestWork(ENV, "/c/home/my-org/e2e-bad"), false);
    assert.equal(insideTestWork(ENV, "/c/home/other-org/e2e-20261207-101500"), false);
    assert.equal(insideTestWork(ENV, "/c/home/my-org"), false);
    assert.equal(insideTestWork({}, DIR), false);
});

test("sft の実行: フォルダ・入力・PATH（差し替えが先頭）・SF_LAUNCHER_ACTIVE で呼び、出力をファイルに残して、終了コードを返す", async () => {
    const t = ctxWith(() => result({ stdout: "hello\n", code: 0 }));
    const code = await execSft(t.ctx, "sft-job", DIR, ["job", "--name", "x"], { input: "Y\n" });
    assert.equal(code, 0);
    const call = t.calls[0];
    assert.equal(call?.command, "node");
    assert.deepEqual(call?.args, ["/x/sft.js", "job", "--name", "x"]);
    assert.equal(call?.options?.cwd, DIR);
    assert.equal(call?.options?.input, "Y\n");
    assert.equal(call?.options?.env?.PATH, `/shim${delimiter}/usr/bin`);
    assert.equal(call?.options?.env?.SF_LAUNCHER_ACTIVE, "1");
    assert.equal(call?.options?.timeoutMs, 1_200_000);
    assert.equal(t.files.get("/tmp/e2e-run.abc123/sft-job.out"), "hello\n");
});

test("sft の実行: ガードを通っていない・作業フォルダの外は、例外（実行しない）。フォルダがなければ 125", async () => {
    const a = ctxWith(() => result(), { guardOk: false });
    await assert.rejects(execSft(a.ctx, "x", DIR, []), /ガードを通っていない/);
    assert.equal(a.calls.length, 0);
    const b = ctxWith(() => result());
    await assert.rejects(execSft(b.ctx, "x", "/c/home/my-org/other", []), /作業フォルダの外/);
    assert.equal(b.calls.length, 0);
    const c = ctxWith(() => result(), { isDir: () => false });
    assert.equal(await execSft(c.ctx, "x", DIR, []), 125);
    assert.equal(c.calls.length, 0);
});

test("sft の実行: 長くかかるときは、一定の間隔で、経過時間を表示する", async () => {
    let release: (r: RunResult) => void = () => {};
    const pending = new Promise<RunResult>((r) => {
        release = r;
    });
    let beats = 0;
    const t = ctxWith(() => pending, {
        env: { ...ENV, E2E_HEARTBEAT_SEC: "10" },
    });
    const sleepOrig = t.ctx.sleep;
    t.ctx.sleep = async (ms) => {
        await sleepOrig(ms);
        if (++beats === 3) release(result({ code: 0 }));
        await Promise.resolve();
    };
    assert.equal(await execSft(t.ctx, "sft-slow", DIR, []), 0);
    const hb = t.logs.filter((l) => l.includes("実行中: sft-slow"));
    assert.equal(hb.length, 2);
    assert.match(hb[0] ?? "", /経過 10 秒/);
    assert.match(hb[1] ?? "", /経過 20 秒/);
});

test("成功の確認: 失敗したら、出力の末尾を、鍵一式の値を伏せて表示する。時間切れは、そのように表示する", async () => {
    const ok = ctxWith(() => result({ code: 0 }));
    assert.equal(await runOk(ok.ctx, "a", DIR, ["x"]), true);
    const ng = ctxWith(() => result({ code: 1, stdout: "line1\ntoken ghp_secretvalue\n" }));
    assert.equal(await runOk(ng.ctx, "b", DIR, ["x"]), false);
    const shown = ng.logs.join("\n");
    assert.match(shown, /b: 終了コード 1/);
    assert.match(shown, /token \*\*\*/);
    assert.ok(!shown.includes("ghp_secretvalue"));
    const to = ctxWith(() => result({ code: 124 }));
    await runOk(to.ctx, "c", DIR, ["x"]);
    assert.match(to.logs.join("\n"), /時間切れ/);
});

test("拒否の確認: 0 以外なら true。成功してしまう・125〜127（実行の失敗）は false", async () => {
    assert.equal(await runRefused(ctxWith(() => result({ code: 1 })).ctx, "a", DIR, []), true);
    assert.equal(await runRefused(ctxWith(() => result({ code: 20 })).ctx, "a", DIR, []), true);
    const okRun = ctxWith(() => result({ code: 0 }));
    assert.equal(await runRefused(okRun.ctx, "a", DIR, []), false);
    assert.match(okRun.logs.join("\n"), /拒否されるはずが、成功しました/);
    assert.equal(await runRefused(ctxWith(() => result({ code: 127 })).ctx, "a", DIR, []), false);
    assert.equal(await runRefused(ctxWith(() => result(), { isDir: () => false }).ctx, "a", DIR, []), false);
});

test("待ち: 条件が満たされたら true。上限までに満たされなければ false", async () => {
    let n = 0;
    const slept: number[] = [];
    const sleep = async (ms: number) => {
        slept.push(ms);
    };
    assert.equal(await waitUntil({ sleep }, () => ++n >= 3, 60_000, 5_000), true);
    assert.deepEqual(slept, [5_000, 5_000]);
    assert.equal(await waitUntil({ sleep }, () => false, 10_000, 5_000), false);
});

test("終了シグナル: 受けたら、後始末をしてから 130 で終わる。2 回目は無視・後始末が失敗しても終わる・外すと受けない", async () => {
    const { onTermination } = await import("../e2e/run-core.ts");
    const handlers = new Map<string, () => void>();
    const source = {
        on: (s: string, f: () => void) => void handlers.set(s, f),
        off: (s: string) => void handlers.delete(s),
    };
    const logs: string[] = [];
    const exits: number[] = [];
    let cleaned = 0;
    const stop = onTermination(
        async () => {
            cleaned++;
        },
        (l, t) => logs.push(`${l} ${t}`),
        source as never,
        (c) => exits.push(c),
    );
    assert.deepEqual([...handlers.keys()].sort(), ["SIGHUP", "SIGINT", "SIGTERM"]);
    handlers.get("SIGINT")?.();
    handlers.get("SIGTERM")?.(); // 後始末の途中の 2 回目は、無視する
    await new Promise((r) => setImmediate(r));
    assert.equal(cleaned, 1);
    assert.deepEqual(exits, [130]);
    assert.ok(logs.some((l) => l.includes("SIGINT")));
    stop();
    assert.equal(handlers.size, 0, "外すと、受けない");
    // 後始末が例外でも、必ず終わる
    const exits2: number[] = [];
    const h2 = new Map<string, () => void>();
    onTermination(
        async () => {
            throw new Error("boom");
        },
        () => {},
        { on: (s: string, f: () => void) => void h2.set(s, f), off: () => {} } as never,
        (c) => exits2.push(c),
    );
    h2.get("SIGHUP")?.();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(exits2, [130]);
});

test("画面に流す出力: 改行までを、行ごとに伏せて出す（値が、チャンクの境目で分かれても漏れない）。改行のない残りは、終わりに出す", async () => {
    const { maskText } = await import("../e2e/run-core.ts");
    assert.equal(maskText("a ghp_secretvalue b\r\nc\n", ENV), "a *** b\r\nc\n");
    const written: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    (process.stderr as { write: unknown }).write = (t: string) => {
        written.push(String(t));
        return true;
    };
    try {
        const { ctx } = ctxWith(() => result(), {});
        // チャンクを、値の途中で分けて流す
        ctx.run = async (_c, _a, options) => {
            options?.onChunk?.("token=ghp_sec", "stdout");
            options?.onChunk?.("retvalue\nrest", "stdout");
            return result();
        };
        await execSft(ctx, "x", DIR, ["version"], { tee: true });
    } finally {
        (process.stderr as { write: unknown }).write = orig;
    }
    assert.equal(written.join(""), "token=***\nrest");
});

test("終了シグナルのあと: 新しい確認は始めない（省略として失敗に数える）。外すと、また動く", async () => {
    const { onTermination } = await import("../e2e/run-core.ts");
    const handlers = new Map<string, () => void>();
    const source = {
        on: (s: string, f: () => void) => void handlers.set(s, f),
        off: (s: string) => void handlers.delete(s),
    };
    const stop = onTermination(
        async () => {},
        () => {},
        source as never,
        () => {},
    );
    const chk = new Checker(() => {});
    let ran = 0;
    handlers.get("SIGINT")?.();
    assert.equal(await chk.chk("x", () => ++ran > 0), false);
    assert.equal(ran, 0, "中断中は、確認の中身を動かさない");
    assert.equal(chk.fail, 1);
    await new Promise((r) => setImmediate(r));
    stop();
    assert.equal(await chk.chk("y", () => ++ran > 0), true);
});
