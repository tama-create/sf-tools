// src/core/shared/mcp.ts（道具の定義・引数の検査・JSON-RPC）と、src/io/mcp-server.ts・src/commands/mcp.ts のテスト（設計: doc/design/mcp-design.md）。
// 最後の 1 件は、本物の起動（先に npm run build が要る）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
    type McpDeps,
    McpServer,
    type PendingRecord,
    PROTOCOL_VERSIONS,
    RESULT_LIMIT,
    TOOLS,
} from "../../src/core/shared/mcp.ts";
import { makePending, PENDING_FILE } from "../../src/io/mcp-server.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

/** 応答の行（テストで読む項目だけ。実際には、ないものもある） */
type Rpc = {
    id: number;
    error: { code: number; message: string };
    result: {
        protocolVersion: string;
        serverInfo: { name: string; version: string };
        capabilities: { tools: unknown };
        tools: { name: string }[];
        isError: boolean;
        content: [{ text: string }];
    };
};

type Call = Parameters<McpDeps["call"]>;
const okResult = { code: 0, stdout: "出力", stderr: "", timedOut: false };

function server(over: Partial<McpDeps> = {}) {
    const calls: Call[0][] = [];
    const s = new McpServer({
        version: "9.9.9",
        inProject: true,
        call: async (plan) => {
            calls.push(plan);
            return okResult;
        },
        ...over,
    });
    const send = async (msg: unknown) => {
        const out = await s.handleLine(typeof msg === "string" ? msg : JSON.stringify(msg));
        // 通知（返すものがない）のときは、null が返る（型は、読む側の都合で Rpc にしてある）
        return (out === null ? null : JSON.parse(out)) as Rpc;
    };
    return { s, send, calls };
}
const call = (id: number, name: string, args?: unknown) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
});

test("initialize: 対応する版を返す・知らない版には最新を返す。initialized と ping と未知の通知の扱い", async () => {
    const { send } = server();
    const a = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
    assert.equal(a.result.protocolVersion, "2024-11-05");
    assert.equal(a.result.serverInfo.version, "9.9.9");
    assert.ok(a.result.capabilities.tools);
    const b = await send({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    assert.equal(b.result.protocolVersion, PROTOCOL_VERSIONS[0]);
    assert.equal(await send({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
    assert.deepEqual((await send({ jsonrpc: "2.0", id: 3, method: "ping" })).result, {});
    assert.equal(await send({ jsonrpc: "2.0", method: "notifications/whatever" }), null);
});

test("不正な行: JSON でない -32700・形が違う -32600・知らないメソッド -32601", async () => {
    const { send } = server();
    assert.equal((await send("壊れた")).error.code, -32700);
    assert.equal((await send("[]")).error.code, -32600);
    assert.equal((await send({ jsonrpc: "2.0", id: 1 })).error.code, -32600);
    assert.equal((await send({ jsonrpc: "2.0", id: 2, method: "resources/list" })).error.code, -32601);
});

test("tools/list: 設計の 7 つの道具。答えを渡す引数はない。引数は決めたものだけ（additionalProperties: false）", async () => {
    const { send } = server();
    const names = (
        (await send({ jsonrpc: "2.0", id: 1, method: "tools/list" })).result.tools as { name: string }[]
    ).map((t) => t.name);
    assert.deepEqual(names, [
        "sft_status",
        "sft_check",
        "sft_dryrun",
        "sft_pr_status",
        "sft_log_pull",
        "sft_deploy",
        "sft_push",
    ]);
    for (const t of TOOLS) {
        assert.equal(t.inputSchema.additionalProperties, false, t.name);
        assert.ok(!JSON.stringify(t.inputSchema).match(/answer/i), `${t.name} に、答えを渡す引数がある`);
    }
});

test("tools/call: 引数から、動かす計画を作る（子に渡す引数・時間の上限・ブラウザを開かない）", async () => {
    const { send, calls } = server();
    await send(call(1, "sft_status"));
    await send(call(2, "sft_dryrun"));
    await send(call(3, "sft_deploy", {}));
    await send(call(4, "sft_log_pull", { max: 10 }));
    await send(call(5, "sft_push", { message: "  修正しました  " }));
    assert.deepEqual(
        calls.map((c) => [c.sub, ...c.argv]),
        [["status", "--json"], ["dryrun", "-n"], ["deploy", "-n"], ["log", "pull", "--max", "10"], ["push"]],
    );
    assert.equal(calls[4]?.pendingMessage, "修正しました");
    // 子には -m を渡さない（渡すと push は質問なしで、取り込み・コミット・プッシュまで進む）。AI 操作では、メッセージなしで確認待ち（20）になる
    assert.ok(!calls[4]?.argv.includes("-m"));
    assert.ok((calls[1]?.timeoutMs ?? 0) >= 30 * 60_000);
});

test("tools/call: 引数の検査（知らない引数・型・範囲・制御文字・長さ・知らない道具）は、実行せずに -32602", async () => {
    const { send, calls } = server();
    const bad: [string, unknown][] = [
        ["sft_check", { x: 1 }],
        ["sft_deploy", { answers: ["deploy.force=y"] }],
        ["sft_push", {}],
        ["sft_push", { message: "" }],
        ["sft_push", { message: "a\nb" }],
        ["sft_push", { message: "a".repeat(201) }],
        ["sft_push", { message: 1 }],
        ["sft_push", { message: "x", extra: 1 }],
        ["sft_log_pull", { max: 0 }],
        ["sft_log_pull", { max: 201 }],
        ["sft_log_pull", { max: "5" }],
        ["sft_log_pull", { max: 1.5 }],
        ["nothing", {}],
    ];
    for (const [name, args] of bad)
        assert.equal((await send(call(1, name, args))).error.code, -32602, `${name} ${JSON.stringify(args)}`);
    assert.equal((await send(call(1, "sft_check", []))).error.code, -32602);
    assert.deepEqual(calls, [], "検査に通らないものは、子を動かさない");
});

test("結果: 成功は isError なし。0 以外は isError。20 は確認待ちの案内。秘密は伏せる。長い出力は切る", async () => {
    let next = okResult as Awaited<ReturnType<McpDeps["call"]>>;
    const { send } = server({ call: async () => next });
    const text = async () => (await send(call(1, "sft_check"))).result;
    assert.equal((await text()).isError, false);
    assert.match((await text()).content[0].text, /出力\n（終了コード 0）/);
    next = { code: 1, stdout: "", stderr: "失敗した", timedOut: false };
    assert.equal((await text()).isError, true);
    next = { code: 20, stdout: "[確認待ち] deploy.force: 続けますか？", stderr: "", timedOut: false };
    const q = await text();
    assert.equal(q.isError, true);
    assert.match(q.content[0].text, /【確認待ち】.*AI は答えを渡せません/s);
    assert.match(q.content[0].text, /deploy\.force/);
    next = { code: 0, stdout: `token=gho_${"a".repeat(36)}`, stderr: "", timedOut: false };
    assert.ok(!(await text()).content[0].text.includes("aaaaaaaa"));
    next = { code: 0, stdout: "あ".repeat(RESULT_LIMIT + 50), stderr: "", timedOut: false };
    const long = (await text()).content[0].text as string;
    assert.match(long, /50 文字を省きました/);
    assert.ok(long.length < RESULT_LIMIT + 200);
    next = { code: 124, stdout: "", stderr: "", timedOut: true };
    assert.match((await text()).content[0].text, /時間の上限/);
});

test("プロジェクトの外・実行中・例外: 道具を動かさず（または、理由つきで）isError。実行中は 1 つだけ", async () => {
    const out = server({ inProject: false });
    assert.match((await out.send(call(1, "sft_check"))).result.content[0].text, /force-\* のフォルダの中/);
    assert.deepEqual(out.calls, []);

    let release: (() => void) | undefined;
    const slow = server({
        call: () =>
            new Promise((resolve) => {
                release = () => resolve(okResult);
            }),
    });
    const first = slow.send(call(1, "sft_check"));
    const second = await slow.send(call(2, "sft_check"));
    assert.match(second.result.content[0].text, /実行中です/);
    assert.equal(second.result.isError, true);
    release?.();
    assert.equal((await first).result.isError, false);

    const boom = server({
        call: async () => {
            throw new Error(`起動できない gho_${"b".repeat(36)}`);
        },
    });
    const r = (await boom.send(call(1, "sft_check"))).result;
    assert.equal(r.isError, true);
    assert.ok(!r.content[0].text.includes("bbbbbbbb"));
});

test("取り消し: notifications/cancelled で、動いている道具の signal が中断される", async () => {
    let seen: AbortSignal | undefined;
    let release: (() => void) | undefined;
    const { send } = server({
        call: (_plan, signal) =>
            new Promise((resolve) => {
                seen = signal;
                release = () => resolve({ code: 130, stdout: "", stderr: "", timedOut: false });
            }),
    });
    const running = send(call(7, "sft_check"));
    await send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } });
    assert.equal(seen?.aborted, true);
    release?.();
    assert.equal((await running).result.isError, true);
});

const root = fileURLToPath(new URL("../../", import.meta.url));
const base = mkdtempSync(join(tmpdir(), "sft-mcp-"));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

test("本物の起動（先に npm run build が要る）: 標準入出力で、initialize → tools/list → tools/call（sft_status）が往復する。標準出力は JSON の行だけ", async () => {
    const project = join(base, "force-mcp-test");
    mkdirSync(project);
    const lines = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        call(3, "sft_status"),
        call(4, "sft_push", { message: "x\ny" }),
    ];
    const out = await new Promise<string>((resolve, reject) => {
        const child = execFile(
            process.execPath,
            [join(root, "bin", "sft.js"), "mcp"],
            { cwd: project, env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot } },
            (err, stdout) => (err ? reject(err) : resolve(stdout)),
        );
        child.stdin?.end(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    });
    const rows = out
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Rpc);
    const byId = (id: number) => rows.find((r) => r.id === id) as Rpc;
    assert.equal(rows.length, 4);
    assert.equal(byId(1).result.serverInfo.name, "sft");
    assert.equal(byId(2).result.tools.length, 7);
    const status = byId(3).result;
    assert.equal(status.isError, false);
    assert.match(status.content[0].text, /"v":1/);
    assert.equal(byId(4).error.code, -32602);
});

const NOW = new Date("2026-12-11T10:00:00.000Z");
const asking = (name: string) => ({
    code: 20,
    stdout: `[確認待ち] ${name}: 続けますか？`,
    stderr: "",
    timedOut: false,
});

/** 依頼の記録の呼び出しを集める */
function withPending(result: Awaited<ReturnType<McpDeps["call"]>>) {
    const log: string[] = [];
    const saved: PendingRecord[] = [];
    const s = server({
        call: async () => result,
        now: () => NOW,
        pending: {
            save: (r) => {
                log.push("save");
                saved.push(r);
            },
            clear: () => log.push("clear"),
        },
    });
    return { ...s, log, saved };
}

test("確認待ちの依頼: sft_deploy が 20 で止まったら記録する（質問の名前・時刻。メッセージなし）。呼ぶ前に、前の依頼を消す", async () => {
    const t = withPending(asking("deploy.force"));
    await t.send(call(1, "sft_deploy"));
    assert.deepEqual(t.log, ["clear", "save"]);
    assert.deepEqual(t.saved, [
        { v: 1, tool: "sft_deploy", sub: "deploy", question: "deploy.force", at: NOW.toISOString() },
    ]);
});

test("確認待ちの依頼: sft_push は、メッセージ（前後の空白を除き、秘密は伏せる）を記録する", async () => {
    const t = withPending(asking("push.message"));
    await t.send(call(1, "sft_push", { message: `  修正 gho_${"a".repeat(36)}  ` }));
    assert.equal(t.saved.length, 1);
    assert.equal(t.saved[0]?.sub, "push");
    assert.ok(t.saved[0]?.message?.startsWith("修正 gho_"));
    assert.ok(!t.saved[0]?.message?.includes("aaaaaaaa"));
    assert.equal(t.saved[0]?.question, "push.message");
});

test("確認待ちの依頼: 20 以外（成功・失敗・時間切れ）と、読むだけの道具は、依頼を残さない（A の道具は、記録に触れない）", async () => {
    for (const result of [
        okResult,
        { code: 1, stdout: "", stderr: "x", timedOut: false },
        { code: 20, stdout: "", stderr: "", timedOut: true },
    ]) {
        const t = withPending(result);
        await t.send(call(1, "sft_deploy"));
        assert.deepEqual(t.log, ["clear", "clear"]);
        assert.deepEqual(t.saved, []);
    }
    const a = withPending(asking("x.y"));
    await a.send(call(1, "sft_check"));
    await a.send(call(2, "sft_status"));
    assert.deepEqual(a.log, []);
    a.s.close();
    assert.deepEqual(a.log, ["clear"]);
});

test("確認待ちの依頼: 記録に失敗しても、道具の結果（確認待ち）は変わらない。AI への返答に、通知の案内がある", async () => {
    const s = server({
        call: async () => asking("deploy.force"),
        pending: {
            save: () => {
                throw new Error("書けない");
            },
            clear: () => {
                throw new Error("消せない");
            },
        },
    });
    const r = (await s.send(call(1, "sft_deploy"))).result;
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /【確認待ち】/);
    assert.match(r.content[0].text, /人に通知が出ます/);
});

test("依頼の置き場: sf-tools/logs/mcp-pending.json に 1 件書き、消せる（makePending）", () => {
    const t = fakeToolbox();
    const p = makePending(t.box);
    p.save({ v: 1, tool: "sft_deploy", sub: "deploy", question: "deploy.force", at: NOW.toISOString() });
    assert.equal(JSON.parse(t.files.get(PENDING_FILE) ?? "{}").sub, "deploy");
    p.clear();
    assert.equal(t.files.has(PENDING_FILE), false);
    assert.equal(PENDING_FILE, "sf-tools/logs/mcp-pending.json");
});

test("id のない tools/call は、通知の形なので、道具を動かさず、返答もしない", async () => {
    const t = server();
    const { id: _id, ...notification } = call(1, "sft_status");
    assert.equal(await t.send(notification), null);
    assert.equal(t.calls.length, 0);
    // id があれば、これまでどおり動く
    assert.ok((await t.send(call(2, "sft_status"))).result);
    assert.equal(t.calls.length, 1);
});

test("依頼の置き場: 消すのは、自分が書いた記録だけ（同じ force-* の、ほかの sft mcp の依頼を消さない）", () => {
    const t = fakeToolbox();
    const mine = makePending(t.box, "自分");
    const other = makePending(t.box, "ほか");
    const record = {
        v: 1 as const,
        tool: "sft_deploy",
        sub: "deploy",
        question: "deploy.force",
        at: NOW.toISOString(),
    };
    // ほかが書いた記録は、自分の clear で消えない
    other.save(record);
    mine.clear();
    assert.equal(t.files.has(PENDING_FILE), true);
    assert.equal(JSON.parse(t.files.get(PENDING_FILE) ?? "{}").owner, "ほか");
    // 自分が書き直したら、自分の clear で消える
    mine.save(record);
    other.clear();
    assert.equal(t.files.has(PENDING_FILE), true);
    mine.clear();
    assert.equal(t.files.has(PENDING_FILE), false);
    // 印のない古い記録・読めない記録は、消さない（拡張機能が、期限で無視する）
    t.files.set(PENDING_FILE, JSON.stringify(record));
    mine.clear();
    assert.equal(t.files.has(PENDING_FILE), true);
    t.files.set(PENDING_FILE, "壊れた");
    mine.clear();
    assert.equal(t.files.has(PENDING_FILE), true);
});
