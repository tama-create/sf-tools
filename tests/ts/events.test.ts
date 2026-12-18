// --events（doc/design/events-protocol.md）のテスト: 行の組み立て・答えの読み取り（src/core/shared/events.ts）・箱（src/io/events-box.ts）・
// 入口（src/launch.ts）の拒否の条件と、結果の行
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { choicesOf, encodeEvent, logEvents, parseAnswerLine, questionEvent } from "../../src/core/shared/events.ts";
import { type EventsIo, EventsProtocolError, eventsToolbox } from "../../src/io/events-box.ts";
import { eventsRefusal, launch } from "../../src/launch.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

// 固定した版のないフォルダ（自分で動く）
const empty = mkdtempSync(join(tmpdir(), "sft-events-"));
after(() => rmSync(empty, { recursive: true, force: true }));

/** 偽の出入り口: 入力は順に返す（なくなったら null） */
function fakeIo(inputs: string[] = []) {
    const written: string[] = [];
    const io: EventsIo = { write: (l) => written.push(l), readLine: async () => inputs.shift() ?? null };
    return { io, written, events: () => written.map((l) => JSON.parse(l) as Record<string, unknown>) };
}

test("log: [レベル] の印を読む・印がなければ INFO・空の行と罫線は出さない・色の制御と秘密を除く", () => {
    const lines = logEvents(
        `[WARNING] 注意\n\n─────\n印なし\n\u001b[31m[ERROR] 赤\u001b[0m\n[INFO] token=gho_${"a".repeat(36)}`,
    );
    assert.deepEqual(
        lines.map((l) => (l.type === "log" ? [l.level, l.text] : null)),
        [
            ["WARNING", "注意"],
            ["INFO", "印なし"],
            ["ERROR", "赤"],
            ["INFO", "token=gho_***masked***"],
        ],
    );
    assert.equal(JSON.parse(encodeEvent(lines[0] as never)).v, 1);
});

test("question: Y/N/q の問いは choices を持つ。line・secret は持たない。問いの文の秘密は伏せる", () => {
    assert.deepEqual(choicesOf("  続けますか？ [Y/N/q]: "), ["y", "n", "q"]);
    assert.deepEqual(choicesOf("名前: "), []);
    const q = questionEvent(1, "key", "続けますか？ [Y/N/q]: ");
    assert.equal(q.type === "question" && q.choices.length, 3);
    const s = questionEvent(2, "secret", `Token（gho_${"b".repeat(36)}）: `);
    assert.ok(s.type === "question" && s.choices.length === 0 && !s.prompt.includes("bbbbbbbb"));
});

test("answer の読み取り: answer・cancel・形の違い（JSON でない・id がない・type が違う）", () => {
    assert.deepEqual(parseAnswerLine('{"type":"answer","id":3,"value":"y"}'), {
        ok: true,
        answer: { type: "answer", id: 3, value: "y" },
    });
    assert.deepEqual(parseAnswerLine('{"type":"cancel","id":3}'), { ok: true, answer: { type: "cancel", id: 3 } });
    for (const bad of [
        "x",
        '{"type":"answer","value":"y"}',
        '{"type":"answer","id":1.5,"value":"y"}',
        '{"type":"zzz","id":1}',
        '{"type":"answer","id":1}',
    ])
        assert.equal(parseAnswerLine(bad).ok, false, bad);
});

test("箱: 出力は log の行になる。入力は question を出して、答えの行を待つ（id は 1 から）", async () => {
    const t = fakeToolbox();
    const f = fakeIo([
        '{"type":"answer","id":1,"value":"Y"}',
        '{"type":"answer","id":2,"value":"  名前 "}',
        '{"type":"answer","id":3,"value":"s3cret"}',
    ]);
    const box = eventsToolbox(t.box, f.io);
    box.output.err("[INFO] 開始");
    box.output.out("結果");
    assert.equal(await box.input.readKey("よいですか？ [Y/N/q]: "), "Y");
    assert.equal(await box.input.readLine("名前: "), "名前");
    assert.equal(await box.input.readSecret("Token: "), "s3cret");
    const ev = f.events();
    assert.deepEqual(
        ev.map((e) => e.type),
        ["log", "log", "question", "question", "question"],
    );
    assert.deepEqual(
        ev.filter((e) => e.type === "question").map((e) => [e.id, e.kind]),
        [
            [1, "key"],
            [2, "line"],
            [3, "secret"],
        ],
    );
    assert.ok(!f.written.join("\n").includes("s3cret"), "答えの値は出さない");
    assert.deepEqual(t.out, [], "もとの箱の画面には、出さない");
});

test("箱: cancel は Ctrl+C の 1 文字。入力の終わりは null。id が違う・形が違う答えは、エラー（捨てない）", async () => {
    const mk = (inputs: string[]) => eventsToolbox(fakeToolbox().box, fakeIo(inputs).io);
    assert.equal(await mk(['{"type":"cancel","id":1}']).input.readKey("x [Y/N/q]: "), "\u0003");
    assert.equal(await mk([]).input.readKey("x [Y/N/q]: "), null);
    await assert.rejects(mk(['{"type":"answer","id":9,"value":"y"}']).input.readKey("x"), EventsProtocolError);
    await assert.rejects(mk(["壊れた"]).input.readLine("x"), EventsProtocolError);
});

test("拒否の条件: Actions・AI 操作・サブコマンドなし・管理者向け・知らないコマンド。メニューの毎日のコマンドと読み取りだけは通る", () => {
    const ok = {} as NodeJS.ProcessEnv;
    for (const sub of ["check", "dryrun", "deploy", "push", "switch-org", "menu", "status", "version"])
        assert.equal(eventsRefusal([sub, "--events"], ok), null, sub);
    for (const sub of ["project", "admin", "metasync", "ci", "hook", "job", "nothing"])
        assert.match(eventsRefusal([sub, "--events"], ok) ?? "", /端末で動かしてください/, sub);
    assert.match(eventsRefusal(["check", "--events"], { GITHUB_ACTIONS: "true" }) ?? "", /GitHub Actions/);
    assert.match(eventsRefusal(["check", "--events"], { SF_TOOLS_AI: "1" }) ?? "", /AI 操作/);
    assert.match(eventsRefusal(["check", "--ai", "--events"], ok) ?? "", /AI 操作/);
    assert.match(eventsRefusal(["--events"], ok) ?? "", /サブコマンドと一緒/);
});

test("入口: --events で、サブコマンドの出力が log の行になり、最後に result が 1 回出る。拒否のときも result（1）", async () => {
    const f = fakeIo();
    const code = await launch({
        argv: ["version", "--events"],
        selfEntry: "x",
        cwd: empty,
        env: {},
        box: fakeToolbox().box,
        events: f.io,
    });
    assert.equal(code, 0);
    const ev = f.events();
    assert.equal(ev[0]?.type, "log");
    assert.deepEqual(ev.at(-1), { v: 1, type: "result", code: 0 });
    assert.equal(ev.filter((e) => e.type === "result").length, 1);

    const g = fakeIo();
    const refused = await launch({
        argv: ["project", "--events"],
        selfEntry: "x",
        cwd: empty,
        env: {},
        box: fakeToolbox().box,
        events: g.io,
    });
    assert.equal(refused, 1);
    assert.deepEqual(
        g.events().map((e) => e.type),
        ["log", "result"],
    );
    assert.equal((g.events()[0] as { level: string }).level, "ERROR");
});

test("入口: --events がなければ、行は出ない（今までどおり）", async () => {
    const f = fakeIo();
    const t = fakeToolbox();
    const code = await launch({
        argv: ["version"],
        selfEntry: "x",
        cwd: empty,
        env: {},
        box: t.box,
        events: f.io,
    });
    assert.equal(code, 0);
    assert.deepEqual(f.written, []);
    assert.ok(t.out.length > 0);
});

test("本物の起動（先に npm run build が要る）: 標準出力は、1 行に 1 つの JSON だけ。最後が result", async () => {
    const { execFile } = await import("node:child_process");
    const entry = fileURLToPath(new URL("../../bin/sft.js", import.meta.url));
    const out = await new Promise<string>((resolve, reject) => {
        execFile(
            process.execPath,
            [entry, "version", "--events"],
            { cwd: empty, env: { PATH: process.env.PATH ?? "" } },
            (err, stdout) => (err ? reject(err) : resolve(stdout)),
        );
    });
    const rows = out.trim().split("\n");
    for (const r of rows) assert.equal(JSON.parse(r).v, 1, r);
    assert.deepEqual(JSON.parse(rows.at(-1) as string), { v: 1, type: "result", code: 0 });
    assert.equal(JSON.parse(rows[0] as string).type, "log");
});

test("log: 何行にもわたる秘密鍵は、終わりの行まで 1 行も出さない（鍵の本体の行は、記号を含まないので、1 行ずつの伏せ字では残る）", () => {
    const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7".repeat(2);
    const lines = logEvents(
        `[INFO] 鍵:\n-----BEGIN PRIVATE KEY-----\n${body}\n${body}\n-----END PRIVATE KEY-----\n[INFO] 次`,
    );
    const texts = lines.map((l) => (l.type === "log" ? l.text : ""));
    assert.ok(!texts.join("\n").includes("MIIEvQ"), "鍵の本体は出さない");
    assert.ok(
        texts.some((t) => t.includes("***masked***")),
        "始めの行は、伏せ字にして出す",
    );
    assert.equal(texts.at(-1), "次", "終わりの行のあとは、普通に出す");
});

test("箱: 秘密鍵が何回かの出力にまたがっても、終わりの行まで出さない", () => {
    const t = fakeToolbox();
    const f = fakeIo();
    const box = eventsToolbox(t.box, f.io);
    const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7";
    box.output.err("-----BEGIN RSA PRIVATE KEY-----");
    box.output.err(body);
    box.output.out(body);
    box.output.err("-----END RSA PRIVATE KEY-----");
    box.output.err("あと");
    const texts = f.events().map((e) => String(e.text));
    assert.ok(!texts.join("\n").includes("MIIEvQ"), "鍵の本体は出さない");
    assert.equal(texts.at(-1), "あと");
});

test("question: 問い文の改行は残す（選択肢の一覧を行ごとに読めるように）。ほかの制御文字は除く", () => {
    const q = questionEvent(1, "line", "題\n1. [x] A  d\u0007\n2. [ ] B  e");
    assert.ok(q.type === "question" && q.prompt === "題\n1. [x] A  d\n2. [ ] B  e");
    const wire = encodeEvent(q);
    assert.ok(!wire.includes("\n"), "1 行の JSON のまま");
});
