// tests/e2e/session.ts のテスト（外のコマンド・ファイルは偽物。認証 URL の取得・エイリアスの保存と復元・管理用ログイン）
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunResult } from "../../src/core/shared/toolbox.ts";
import {
    aliasDump,
    aliasRestore,
    aliasSnapshot,
    getSfdxAuthUrl,
    type SessionCtx,
    sfAdminLogin,
} from "../e2e/session.ts";

const URL_OK = "force://PlatformCLI::5Aep861abcdef@example.my.salesforce.com";
const res = (code: number, stdout: string, output = stdout): RunResult => ({
    code,
    stdout,
    stderr: "",
    output,
    timedOut: false,
    aborted: false,
});
const ok = (stdout: string): RunResult => res(0, stdout);
const aliasJson = (m: Record<string, string>): string =>
    JSON.stringify({ status: 0, result: Object.entries(m).map(([alias, value]) => ({ alias, value })) });

type Call = { cmd: string; args: readonly string[] };

function world(
    handler: (call: Call, n: number) => RunResult,
    env: Record<string, string> = {},
    files: Record<string, string> = {},
) {
    const calls: Call[] = [];
    const fs = new Map<string, string>(Object.entries(files));
    const logs: string[] = [];
    const sleeps: number[] = [];
    const everWritten: string[] = [];
    const ctx: SessionCtx = {
        run: async (cmd, args) => {
            const c = { cmd, args };
            calls.push(c);
            return handler(c, calls.length - 1);
        },
        env,
        sleep: async (ms) => void sleeps.push(ms),
        log: (level, text) => void logs.push(`${level}: ${text}`),
        readFile: (p) => fs.get(p) ?? null,
        writeFile: (p, t) => {
            fs.set(p, t);
            everWritten.push(p);
        },
        removeFile: (p) => void fs.delete(p),
        exists: (p) => fs.has(p),
        makeTempFile: () => "T/e2e-sfdx-url.aB3dE9",
    };
    return { ctx, calls, fs, logs, sleeps, everWritten };
}

const aliasCalls = (calls: Call[], verb: string) => calls.filter((c) => c.args[0] === "alias" && c.args[1] === verb);

test("認証 URL: 新しい sf は show-sfdx-auth-url から。形式が違えば、display --verbose にさがり、それも違えば null", async () => {
    const a = world(() => ok(JSON.stringify({ result: { sfdxAuthUrl: URL_OK } })));
    assert.equal(await getSfdxAuthUrl(a.ctx, "prod"), URL_OK);
    assert.deepEqual(a.calls[0]?.args, [
        "org",
        "auth",
        "show-sfdx-auth-url",
        "--target-org",
        "prod",
        "--no-prompt",
        "--json",
    ]);
    assert.equal(a.calls.length, 1);

    // 新しい sf は、値の代わりに文章を返す → 形式の確認で除外し、古い方法へ
    const b = world((_c, n) =>
        ok(
            JSON.stringify({
                result: { sfdxAuthUrl: n === 0 ? "[REDACTED] Use 'sf org auth show-sfdx-auth-url' to view" : URL_OK },
            }),
        ),
    );
    assert.equal(await getSfdxAuthUrl(b.ctx, "prod"), URL_OK);
    assert.deepEqual(b.calls[1]?.args, ["org", "display", "--target-org", "prod", "--verbose", "--json"]);

    assert.equal(await getSfdxAuthUrl(world(() => ok(JSON.stringify({ result: {} }))).ctx, "prod"), null);
    assert.equal(await getSfdxAuthUrl(world(() => ok("JSON ではない")).ctx, "prod"), null);
    assert.equal(await getSfdxAuthUrl(world(() => res(1, "")).ctx, "prod"), null);
});

test("エイリアスの一覧: 失敗・JSON でない出力は null（0 件の空の一覧とは区別する）", async () => {
    assert.deepEqual(await aliasDump(world(() => ok(aliasJson({ prod: "a@b", develop: "c@d" }))).ctx), [
        { alias: "prod", value: "a@b" },
        { alias: "develop", value: "c@d" },
    ]);
    assert.deepEqual(await aliasDump(world(() => ok(aliasJson({}))).ctx), []);
    assert.equal(
        await aliasDump(world(() => ok(JSON.stringify({ result: { a: 1 } }))).ctx),
        null,
        "配列でない結果は、空の一覧にしない",
    );
    assert.equal(await aliasDump(world(() => res(1, aliasJson({ prod: "x" }))).ctx), null);
    assert.equal(await aliasDump(world(() => ok("壊れた出力")).ctx), null);
});

test("エイリアスの保存: 失敗したら false で、保存も目印も作らない。成功は 0 件でも作る", async () => {
    const bad = world(() => res(1, ""));
    assert.equal(await aliasSnapshot(bad.ctx, "S/aliases.txt"), false);
    assert.equal(bad.fs.has("S/aliases.txt.ok"), false);
    assert.equal(bad.fs.has("S/aliases.txt"), false);

    const good = world(() => ok(aliasJson({ prod: "real@example.com" })));
    assert.equal(await aliasSnapshot(good.ctx, "S/aliases.txt"), true);
    assert.equal(good.fs.get("S/aliases.txt"), "prod=real@example.com\n");
    assert.equal(good.fs.has("S/aliases.txt.ok"), true);

    const zero = world(() => ok(aliasJson({})));
    assert.equal(await aliasSnapshot(zero.ctx, "S/a.txt"), true);
    assert.equal(zero.fs.has("S/a.txt.ok"), true);
});

test("エイリアスの復元: 目印がなければ何もしない（本物の prod を守る）。一覧の取得に失敗したときも、何も外さない", async () => {
    const noMark = world(() => ok(aliasJson({ prod: "real@example.com" })), {}, { "S/a.txt": "" });
    assert.equal(await aliasRestore(noMark.ctx, "S/a.txt"), false);
    assert.equal(noMark.calls.length, 0);
    assert.ok(noMark.logs.some((l) => l.startsWith("WARNING")));

    const listFail = world(() => res(1, ""), {}, { "S/a.txt": "", "S/a.txt.ok": "" });
    assert.equal(await aliasRestore(listFail.ctx, "S/a.txt"), false);
    assert.equal(aliasCalls(listFail.calls, "unset").length, 0);
});

test("エイリアスの復元: 増えたものは外し、変わった・消えたものは付け直し、同じものは触らない", async () => {
    const w = world(
        () => ok(aliasJson({ keep: "k@x", changed: "NEW", extra: "e@x", "sf-tools-e2e-admin": "t@x" })),
        {},
        { "S/a.txt": "keep=k@x\nchanged=OLD=with=equals\nlost=l@x\n", "S/a.txt.ok": "" },
    );
    assert.equal(await aliasRestore(w.ctx, "S/a.txt"), true);
    assert.deepEqual(
        aliasCalls(w.calls, "unset").map((c) => c.args[2]),
        ["extra", "sf-tools-e2e-admin"],
    );
    assert.deepEqual(
        aliasCalls(w.calls, "set").map((c) => c.args[2]),
        ["changed=OLD=with=equals", "lost=l@x"],
    );
});

test("エイリアスの復元: 外す・付け直すのコマンドが失敗しても、続ける", async () => {
    let n = 0;
    const w = world(
        (c) => {
            if (c.args[1] === "list") return ok(aliasJson({ extra: "e@x", other: "o@x" }));
            n++;
            return res(1, "");
        },
        {},
        { "S/a.txt": "lost=l@x\n", "S/a.txt.ok": "" },
    );
    assert.equal(await aliasRestore(w.ctx, "S/a.txt"), true);
    assert.equal(n, 3);
});

test("管理用ログイン: 段階ごとの認証 URL とエイリアスで、ファイル経由でログインし、一時ファイルを必ず消す", async () => {
    const w = world(() => ok(""), {
        E2E_SFDX_AUTH_URL: URL_OK,
        E2E_SFDX_AUTH_URL_DEV: URL_OK.replace("PlatformCLI", "DevCli"),
        E2E_TIER: "main",
    });
    await sfAdminLogin(w.ctx);
    assert.deepEqual(w.calls[0]?.args, [
        "org",
        "login",
        "sfdx-url",
        "--sfdx-url-file",
        "T/e2e-sfdx-url.aB3dE9",
        "--alias",
        "sf-tools-e2e-admin",
    ]);
    assert.equal(
        w.calls.some((c) => c.args.join(" ").includes("force://")),
        false,
        "認証 URL を、引数に出さない",
    );
    assert.equal(w.fs.size, 0, "一時ファイルを残さない");

    const dev = world(() => ok(""), {
        E2E_SFDX_AUTH_URL: URL_OK,
        E2E_SFDX_AUTH_URL_DEV: URL_OK.replace("PlatformCLI", "DevCli"),
    });
    await sfAdminLogin(dev.ctx, "develop");
    assert.equal(dev.calls[0]?.args.at(-1), "sf-tools-e2e-admin-dev");
});

test("管理用ログイン: E2E_TIER を読む。その段階の組織が鍵一式になければ、sf を動かさずに例外（一時ファイルは作らない）", async () => {
    const w = world(() => ok(""), { E2E_SFDX_AUTH_URL: URL_OK, E2E_TIER: "staging" });
    await assert.rejects(sfAdminLogin(w.ctx), /段階 staging.*鍵一式にありません/);
    assert.equal(w.calls.length, 0);
    assert.equal(w.everWritten.length, 0);
    await assert.rejects(sfAdminLogin(world(() => ok(""), { E2E_SFDX_AUTH_URL: URL_OK }).ctx, "prod"), /段階が不正/);
});

test("管理用ログイン: 失敗は 1 回だけ待ってやり直す。出力は伏せ字を通し、それでも失敗なら例外・一時ファイルは消す", async () => {
    const leak = `error: bad token ${URL_OK}`;
    let n = 0;
    const w = world(() => (++n === 1 ? res(1, "", leak) : ok("")), {
        E2E_SFDX_AUTH_URL: URL_OK,
        E2E_ADMIN_RETRY_WAIT: "3",
    });
    await sfAdminLogin(w.ctx);
    assert.equal(w.calls.length, 2);
    assert.deepEqual(w.sleeps, [3000]);
    const shown = w.logs.join("\n");
    assert.ok(shown.includes("1/2"));
    assert.ok(!shown.includes("5Aep861abcdef"), "リフレッシュトークンを表示しない");
    assert.equal(w.fs.size, 0);

    const down = world(() => res(1, "", "line1\n\nline2\nline3\nline4\nline5\nline6\nline7\nline8"), {
        E2E_SFDX_AUTH_URL: URL_OK,
        E2E_ADMIN_RETRY_WAIT: "0",
    });
    await assert.rejects(sfAdminLogin(down.ctx), /管理用ログインに失敗/);
    assert.equal(down.calls.length, 2);
    assert.equal(down.fs.size, 0, "失敗でも、一時ファイルを消す");
    assert.equal(down.logs.filter((l) => l.includes("line7")).length, 0, "表示は 6 行まで");
});
