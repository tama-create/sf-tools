// sft の起動からの自動のデバッグログのテスト（src/core/log/log-session.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { fmtZ } from "../../../src/core/log/log-pull.ts";
import { beginLog, type SessionDeps } from "../../../src/core/log/log-session.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const ME = "005000000000001";
const ORG_INFO = JSON.stringify({
    status: 0,
    result: {
        records: [{ Id: "00D000000000001", Name: "Dev", IsSandbox: true, OrganizationType: "Developer Edition" }],
    },
});
const USER = JSON.stringify({ status: 0, result: { id: ME, orgId: "00D000000000001" } });
const NOW = new Date(2026, 11, 1, 9, 5, 7).getTime();
const SEC = Math.floor(NOW / 1000);
const json = (o: unknown) => result({ stdout: JSON.stringify(o) });

type World = { flags?: Record<string, unknown>[]; dlFails?: boolean };

const flag = (id: string, level: string) => ({
    Id: id,
    LogType: "USER_DEBUG",
    StartDate: fmtZ(NOW - 60_000),
    ExpirationDate: fmtZ(NOW + 3600_000),
    DebugLevel: { DeveloperName: level },
});

function setup(
    w: World = {},
    keys: string[] = [],
    opts: { interactive?: boolean; env?: Record<string, string>; alive?: number[] } = {},
) {
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args;
            if (a[0] === "org") return result({ stdout: USER });
            const q = String(a[a.indexOf("--query") + 1] ?? "");
            if (q.includes("FROM Organization")) return result({ stdout: ORG_INFO });
            if (q.includes("FROM DebugLevel"))
                return w.dlFails
                    ? result({ code: 1, stdout: '{"name":"NetErr"}' })
                    : json({ status: 0, result: { totalSize: 0, records: [] } });
            if (q.includes("FROM TraceFlag")) return json({ status: 0, result: { records: w.flags ?? [] } });
            if (q.includes("FROM ApexLog")) return json({ status: 0, result: { records: [] } });
            if (a[1] === "delete" && a.includes("TraceFlag"))
                w.flags = (w.flags ?? []).filter((f) => !a.includes(String(f.Id)));
            if (a[1] === "create" && a.includes("TraceFlag"))
                w.flags = [...(w.flags ?? []), flag("7tf000000000009", "sf_tools_log_standard")];
            if (a[1] === "create")
                return json({
                    status: 0,
                    result: { id: a.includes("DebugLevel") ? "7dl000000000009" : "7tf000000000009" },
                });
            return json({ status: 0, result: {} });
        },
        keys,
        opts.env ?? {},
    );
    const waits: number[] = [];
    const deps: SessionDeps = {
        apexlogJs: "apexlog.js",
        lock: { take: async () => true, drop: () => {} },
        makeTempDir: () => "tmp",
        removeDir: () => {},
        pid: 42,
        pidAlive: (pid) => (opts.alive ?? []).includes(pid),
        interactive: opts.interactive ?? true,
        wait: (ms, signal) => {
            waits.push(ms);
            return new Promise((resolve) =>
                signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve()),
            );
        },
    };
    return { ...t, deps, waits };
}

/** 裏が、待ちに入るまで進める */
async function settle(waits: number[], n = 1) {
    for (let i = 0; i < 2000 && waits.length < n; i++) await new Promise((r) => setImmediate(r));
}

test("答えを聞いて保存し、裏で取り始めて取得役になる。閉じたら TraceFlag を消して stopped", async () => {
    const s = setup({}, ["x", "y"]);
    const session = await beginLog(s.box, s.deps, "dev");
    assert.ok(session);
    assert.match(s.files.get("logs/apex/.consent") ?? "", /^AUTO=on$/m);
    assert.match(s.files.get("logs/apex/.owners") ?? "", new RegExp(`^42:${SEC}:node$`, "m"));
    assert.match(s.files.get("logs/apex/.claim") ?? "", /^RUNTIME=node$/m);
    await settle(s.waits);
    assert.deepEqual(s.waits, [5000]); // 取得役の次の回を待っている
    assert.match(s.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=7tf000000000009$/m);
    assert.match(s.files.get("logs/apex/.collector") ?? "", /^PID=42$/m);
    assert.match(s.files.get("logs/apex/.consent") ?? "", /^ORG_ID=00D000000000001$/m);
    assert.doesNotMatch(s.err.join("\n"), /TraceFlag/); // 裏の表示は、画面に出さない
    assert.match(s.files.get("sf-tools/logs/sf-log.log") ?? "", /自動の取り始め: デバッグログを取り始めました/);
    const leaving = session.leave();
    assert.match(s.err.at(-1) ?? "", /後始末をしています/); // 待ちに入る前に知らせる
    await leaving;
    assert.ok(
        s.calls.some((c) =>
            c.args
                .join(" ")
                .includes("delete record --use-tooling-api --sobject TraceFlag --record-id 7tf000000000009"),
        ),
    );
    assert.match(s.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
    assert.equal(
        ["logs/apex/.owners", "logs/apex/.claim", "logs/apex/.collector"].some((f) => s.files.has(f)),
        false,
    );
});

test("取らない: 予約名・Actions・答えが off・端末でない・別の環境", async () => {
    let s = setup();
    assert.equal(await beginLog(s.box, s.deps, "prod"), null);
    s = setup({}, [], { env: { GITHUB_ACTIONS: "true" } });
    assert.equal(await beginLog(s.box, s.deps, "dev"), null);
    s = setup({}, ["n"]);
    assert.equal(await beginLog(s.box, s.deps, "dev"), null);
    assert.match(s.files.get("logs/apex/.consent") ?? "", /^AUTO=off$/m);
    assert.equal(await beginLog(s.box, s.deps, "dev"), null); // 保存した答えで、聞かずに取らない
    assert.equal(s.prompts.length, 1);
    s = setup({}, [], { interactive: false });
    assert.equal(await beginLog(s.box, s.deps, "dev"), null);
    assert.equal(s.files.has("logs/apex/.consent"), false);
    s = setup({}, ["y"]);
    s.files.set("logs/apex/.claim", `RUNTIME=wsl\nAT=${SEC}\n`);
    assert.equal(await beginLog(s.box, s.deps, "dev"), null);
    assert.match(s.err.join("\n"), /別の環境（wsl）/);
});

test("自動の規則: SF-TOOLS の TraceFlag は引き継ぐ。それ以外は触らず skipped。失敗は 1 回やり直して error", async () => {
    let s = setup({ flags: [flag("7tf000000000002", "sf_tools_log_standard")] }, ["y"]);
    let session = await beginLog(s.box, s.deps, "dev");
    await settle(s.waits);
    assert.ok(
        s.calls.some((c) => c.args.join(" ").includes("delete record --sobject TraceFlag --record-id 7tf000000000002")),
    );
    assert.match(s.files.get("logs/apex/.status") ?? "", /^TAKEOVER=1$/m);
    await session?.leave();

    s = setup({ flags: [flag("7tf000000000003", "SFDC_DevConsole")] }, ["y"]);
    session = await beginLog(s.box, s.deps, "dev");
    // 裏の準備が判断するまで待つ（先に閉じると、何もせずに終わる）
    for (let i = 0; i < 2000 && !(s.files.get("sf-tools/logs/sf-log.log") ?? "").includes("取りません"); i++)
        await new Promise((r) => setImmediate(r));
    await session?.leave();
    assert.match(s.files.get("sf-tools/logs/sf-log.log") ?? "", /取りません（SF-TOOLS 以外のログ設定があるため/);
    assert.equal(
        s.calls.some((c) => c.args[1] === "create" && c.args.includes("TraceFlag")),
        false,
    );

    s = setup({ dlFails: true }, ["y"]);
    session = await beginLog(s.box, s.deps, "dev");
    await settle(s.waits);
    assert.deepEqual(s.waits, [30_000]);
    assert.match(s.files.get("logs/apex/.status") ?? "", /^WARNING=準備に失敗しました（DebugLevel を検索できません/m);
    await session?.leave();
    assert.equal(
        s.calls.filter((c) => String(c.args[c.args.indexOf("--query") + 1]).includes("FROM DebugLevel")).length,
        1,
    ); // 閉じたら、やり直さない
});

test("閉じる: ほかの sft が生きていれば止めない。同じエイリアスの別の組織なら答えを消す", async () => {
    let s = setup({}, ["y"], { alive: [7] });
    s.files.set("logs/apex/.owners", "7:1:node\n9:1:node\n");
    const session = await beginLog(s.box, s.deps, "dev");
    await settle(s.waits);
    await session?.leave();
    assert.equal(
        s.calls.some((c) => c.args[1] === "delete" && c.args.includes("7tf000000000009")),
        false,
    );
    assert.equal(s.files.get("logs/apex/.owners"), "7:1:node\n"); // 死んだ印（9）は外す
    assert.match(s.err.join("\n"), /ほかの sft が起動中（残り 1 件）/);

    s = setup({}, []);
    s.files.set("logs/apex/.consent", "AUTO=on\nORG=dev\nORG_ID=00D000000000099\nVERSION=1\n");
    const t = await beginLog(s.box, s.deps, "dev");
    await t?.leave();
    assert.match(s.files.get("logs/apex/.consent") ?? "", /^AUTO=$/m);
    assert.match(s.files.get("sf-tools/logs/sf-log.log") ?? "", /別の組織に入り直したため/);
});

test("sf の更新が動いていれば、終わるまで待つ（.status に書く）。待つあいだに閉じたら、準備をしない", async () => {
    const s = setup({}, ["y"]);
    const session = await beginLog(s.box, { ...s.deps, upgradeRunning: () => true }, "dev");
    assert.ok(session);
    await settle(s.waits);
    assert.deepEqual(s.waits, [5000]);
    assert.match(s.files.get("logs/apex/.status") ?? "", /^WARNING=sf の更新が終わるのを待っています$/m);
    assert.match(s.files.get("sf-tools/logs/sf-log.log") ?? "", /sf の更新が終わるのを待ちます/);
    await session.leave();
    assert.equal(
        s.calls.some((c) => c.args.join(" ").includes("--sobject TraceFlag")),
        false,
    );
});

const expired = (id: string, level: string) => ({
    ...flag(id, level),
    StartDate: fmtZ(NOW - 7200_000),
    ExpirationDate: fmtZ(NOW - 3600_000),
});

test("掃除: 閉じるとき、組織に残った期限切れの sft の TraceFlag も消す。有効なもの・sft 以外のものは触らない", async () => {
    const s = setup(
        {
            flags: [
                expired("7tf000000000021", "sf_tools_log_standard"),
                expired("7tf000000000022", "sf_tools_log_detail"),
                expired("7tf000000000023", "SFDC_DevConsole"),
            ],
        },
        ["y"],
    );
    const session = await beginLog(s.box, s.deps, "dev");
    await settle(s.waits);
    await session?.leave();
    const deleted = s.calls
        .filter((c) => c.args[1] === "delete" && c.args.includes("TraceFlag"))
        .map((c) => c.args[c.args.indexOf("--record-id") + 1]);
    assert.ok(deleted.includes("7tf000000000021"));
    assert.ok(deleted.includes("7tf000000000022"));
    assert.ok(!deleted.includes("7tf000000000023")); // sft 以外のログ設定は、期限が切れていても触らない
    assert.match(s.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
});

test("掃除: 別の取得役の有効な TraceFlag は、消さない（引き継ぎ以外で）", async () => {
    // 有効な TraceFlag が SF-TOOLS のものなら、自動の取り始めが引き継ぐ（既存の規則）。ここでは、期限切れだけが対象であることを確かめる
    const s = setup({ flags: [expired("7tf000000000031", "sf_tools_log_standard")] }, ["y"]);
    const session = await beginLog(s.box, s.deps, "dev");
    await settle(s.waits);
    const active = s.calls.filter((c) => c.args[1] === "delete" && c.args.includes("7tf000000000009"));
    assert.equal(active.length, 0); // 動いているあいだに、自分の有効な TraceFlag を消さない
    await session?.leave();
});

test("sf の更新を待つあいだに sft log stop（持ち主の一覧が後始末中）になったら、TraceFlag を作らない", async () => {
    const s = setup({ flags: [] }, ["y"]);
    let upgrading = true;
    s.deps.upgradeRunning = () => upgrading;
    s.deps.wait = async () => {
        s.files.set("logs/apex/.owners", "CLOSING=1:1:node\n");
        upgrading = false;
    };
    const session = await beginLog(s.box, s.deps, "dev");
    for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
    await session?.leave();
    assert.equal(
        s.calls.some((c) => c.args.includes("TraceFlag") && c.args[1] === "create"),
        false,
    );
});

test("TraceFlag を作っているあいだに sft log stop されたら、作ったものを消す", async () => {
    const s = setup({ flags: [] }, ["y"]);
    const run = s.box.run;
    s.box.run = async (command, args, options) => {
        const r = await run(command, args, options);
        if (args[1] === "create" && args.includes("TraceFlag")) s.files.set("logs/apex/.owners", "CLOSING=1:1:node\n");
        return r;
    };
    const session = await beginLog(s.box, s.deps, "dev");
    const deleted = () => s.calls.some((c) => c.args[1] === "delete" && c.args.includes("7tf000000000009"));
    for (let i = 0; i < 2000 && !deleted(); i++) await new Promise((r) => setImmediate(r));
    await session?.leave();
    assert.equal(deleted(), true);
});

test("終了の後始末の印は、起動の時刻ではなく、今の時刻で作る", async () => {
    const s = setup({ flags: [] }, ["y"]);
    const run = s.box.run;
    let closing = "";
    s.box.run = async (command, args, options) => {
        if (args[1] === "delete" && args.includes("TraceFlag")) closing = s.files.get("logs/apex/.owners") ?? "";
        return run(command, args, options);
    };
    const session = await beginLog(s.box, s.deps, "dev");
    const created = () => /^STATE=collecting$/m.test(s.files.get("logs/apex/.status") ?? "");
    for (let i = 0; i < 2000 && !created(); i++) await new Promise((r) => setImmediate(r));
    s.box.clock.now = () => new Date(NOW + 3600_000);
    await session?.leave();
    assert.match(closing, new RegExp(`^CLOSING=42:${SEC + 3600}:node$`, "m"));
});

test("終了の後始末のあいだに新しい TraceFlag が記録されたら、その記録を消さない", async () => {
    const s = setup({ flags: [] }, ["y"]);
    const run = s.box.run;
    s.box.run = async (command, args, options) => {
        if (args[1] === "delete" && args.includes("TraceFlag"))
            s.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000002\n");
        return run(command, args, options);
    };
    const session = await beginLog(s.box, s.deps, "dev");
    const created = () => /^STATE=collecting$/m.test(s.files.get("logs/apex/.status") ?? "");
    for (let i = 0; i < 2000 && !created(); i++) await new Promise((r) => setImmediate(r));
    await session?.leave();
    assert.match(s.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=7tf000000000002$/m);
    assert.doesNotMatch(s.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
});

test("取得役が立たなかったとき: 終了の後始末のあいだに新しい記録ができたら、名乗りと取得役の印を消さない", async () => {
    const s = setup({ flags: [], dlFails: true }, ["y"]);
    s.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    const run = s.box.run;
    s.box.run = async (command, args, options) => {
        if (args[1] === "delete" && args.includes("TraceFlag")) {
            s.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000002\n");
            s.files.set("logs/apex/.collector", "PID=7\nRUNTIME=node\n");
        }
        return run(command, args, options);
    };
    const session = await beginLog(s.box, s.deps, "dev");
    for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
    await session?.leave();
    assert.equal(s.files.has("logs/apex/.claim"), true);
    assert.equal(s.files.has("logs/apex/.collector"), true);
});

test("裏の準備の取り消し: ほかの持ち主がいれば、TraceFlag を消さない", async () => {
    const s = setup({ flags: [] }, ["y"], { alive: [999] });
    const run = s.box.run;
    s.box.run = async (command, args, options) => {
        const r = await run(command, args, options);
        if (args[1] === "create" && args.includes("TraceFlag")) s.files.set("logs/apex/.owners", `999:${SEC}:node\n`);
        return r;
    };
    const session = await beginLog(s.box, s.deps, "dev");
    for (let i = 0; i < 2000; i++) await new Promise((r) => setImmediate(r));
    await session?.leave();
    assert.equal(
        s.calls.some((c) => c.args[1] === "delete" && c.args.includes("7tf000000000009")),
        false,
    );
});

test("自動で取らない答えでも、手動の start が取得中（記録がある）なら、表示を上書きしない", async () => {
    const s = setup({ flags: [] }, ["n"]);
    s.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    s.files.set("logs/apex/.status", "STATE=collecting\n");
    assert.equal(await beginLog(s.box, s.deps, "dev"), null);
    assert.match(s.files.get("logs/apex/.status") ?? "", /^STATE=collecting$/m);
});

/** 裏が落ち着くまで進める */
const settleAll = async () => {
    for (let i = 0; i < 2000; i++) await new Promise((r) => setImmediate(r));
};
const written = (files: Map<string, string>) => [...files.values()].join("\n");

test("裏の準備の取り消し: 消すあいだに別の記録ができたら残す。最後のロックが取れなければ知らせる", async () => {
    for (const lockFails of [false, true]) {
        const s = setup({ flags: [] }, ["y"]);
        let deleted = false;
        if (lockFails) s.deps.lock = { take: async () => !deleted, drop: () => {} };
        const run = s.box.run;
        s.box.run = async (command, args, options) => {
            const r = await run(command, args, options);
            if (args[1] === "create" && args.includes("TraceFlag")) s.files.set("logs/apex/.owners", "");
            if (args[1] === "delete" && args.includes("TraceFlag")) {
                deleted = true;
                s.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000002\n");
            }
            return r;
        };
        const session = await beginLog(s.box, s.deps, "dev");
        await settleAll();
        await session?.leave();
        assert.equal(deleted, true);
        assert.match(s.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=7tf000000000002$/m);
        if (lockFails) assert.match(written(s.files), /後始末の印を残しました/);
    }
});

test("終了の後始末: 取得役の印を消すロックが取れなければ知らせる", async () => {
    const s = setup({ flags: [], dlFails: true }, ["y"]);
    s.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    let deleted = false;
    s.deps.lock = { take: async () => !deleted, drop: () => {} };
    const run = s.box.run;
    s.box.run = async (command, args, options) => {
        if (args[1] === "delete" && args.includes("TraceFlag")) deleted = true;
        return run(command, args, options);
    };
    const session = await beginLog(s.box, s.deps, "dev");
    await settleAll();
    await session?.leave();
    assert.match(written(s.files), /取得役の印を残しました/);
});

test("裏の準備の取り消し: 記録を消したあとに別の start が記録したら、表示を stopped にしない", async () => {
    const s = setup({ flags: [] }, ["y"]);
    let deleted = false;
    s.deps.lock = {
        take: async () => {
            if (deleted && /^TRACE_FLAG_ID=$/m.test(s.files.get("logs/apex/.state") ?? ""))
                s.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000002\n");
            return true;
        },
        drop: () => {},
    };
    const run = s.box.run;
    s.box.run = async (command, args, options) => {
        const r = await run(command, args, options);
        if (args[1] === "create" && args.includes("TraceFlag")) s.files.set("logs/apex/.owners", "");
        if (args[1] === "delete" && args.includes("TraceFlag")) deleted = true;
        return r;
    };
    const session = await beginLog(s.box, s.deps, "dev");
    await settleAll();
    await session?.leave();
    assert.equal(deleted, true);
    assert.doesNotMatch(s.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
});
