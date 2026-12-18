// sft log start・stop のテスト（src/core/log/log-start.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { fmtZ } from "../../../src/core/log/log-pull.ts";
import { isGone, runLogStart, runLogStop } from "../../../src/core/log/log-start.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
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
const deps = { lock: { take: async () => true, drop: () => {} } };
const answers = (...list: (Answer | "need")[]): Ask => {
    const queue = [...list];
    return async () => queue.shift() ?? "no";
};
const json = (o: unknown) => result({ stdout: JSON.stringify(o) });

type World = { debugLevels: number; flags: Record<string, unknown>[]; deleteFails?: string; logBytes?: number };

function setup(w: World) {
    return fakeToolbox((c: Call) => {
        const a = c.args;
        if (a[0] === "org") return result({ stdout: USER });
        const q = String(a[a.indexOf("--query") + 1] ?? "");
        if (q.includes("FROM Organization")) return result({ stdout: ORG_INFO });
        if (q.includes("FROM DebugLevel"))
            return json({
                status: 0,
                result: { totalSize: w.debugLevels, records: w.debugLevels === 1 ? [{ Id: "7dl000000000001" }] : [] },
            });
        if (q.includes("FROM TraceFlag")) return json({ status: 0, result: { records: w.flags } });
        if (q.includes("COUNT(Id)")) return json({ status: 0, result: { records: [{ n: 3, s: w.logBytes ?? 2048 }] } });
        if (a[1] === "create")
            return json({
                status: 0,
                result: { id: a.includes("DebugLevel") ? "7dl000000000009" : "7tf000000000009" },
            });
        if (a[1] === "delete" && w.deleteFails)
            return result({ code: 1, stdout: JSON.stringify({ name: w.deleteFails }) });
        return json({ status: 0, result: {} });
    });
}

const flag = (id: string, start: number | null, exp: number, level = "SFDC_DevConsole") => ({
    Id: id,
    LogType: "USER_DEBUG",
    StartDate: start === null ? null : fmtZ(start),
    ExpirationDate: fmtZ(exp),
    DebugLevel: { DeveloperName: level },
});

test("start: 注意と確認のあと、DebugLevel と TraceFlag を作り、.state・.status を書く", async () => {
    const t = setup({ debugLevels: 0, flags: [] });
    assert.equal(await runLogStart(["-o", "dev"], t.box, deps, answers("yes")), 0);
    const create = t.calls.filter((c) => c.args[1] === "create");
    assert.equal(create.length, 2);
    assert.match(create[0]?.args.join(" ") ?? "", /DeveloperName=sf_tools_log_standard .*ApexCode=FINE /);
    assert.match(
        create[1]?.args.join(" ") ?? "",
        /TracedEntityId=005000000000001 LogType=USER_DEBUG DebugLevelId=7dl000000000009 /,
    );
    assert.match(create[1]?.args.join(" ") ?? "", new RegExp(`ExpirationDate=${fmtZ(NOW + 2 * 3600_000)}`));
    const state = t.files.get("logs/apex/.state") ?? "";
    assert.match(state, /^TRACE_FLAG_ID=7tf000000000009$/m);
    assert.match(state, /^LAST_READ_LINE=0$/m);
    assert.match(t.files.get("logs/apex/.status") ?? "", /^STATE=collecting$/m);
    assert.match(t.err.join("\n"), /ダミーデータの組織で使ってください/);
    assert.match(t.err.join("\n"), /組織のログ: 3 本・0MB/);
});

test("start: 自分の TraceFlag は延ばす。ほかの設定は確認して縮めてから作る。2 つ以上・中断・AI の確認待ち", async () => {
    let t = setup({
        debugLevels: 1,
        flags: [flag("7tf000000000001", NOW - 3600_000, NOW - 60_000, "sf_tools_log_standard")],
    });
    t.files.set(
        "logs/apex/.state",
        "ORG=dev\nUSER_ID=005000000000001\nTRACE_FLAG_ID=7tf000000000001\nLAST_FETCH=2026-12-01T00:00:00Z\n",
    );
    assert.equal(
        await runLogStart(["-o", "dev", "-y", "--hours", "3", "--level", "detail"], t.box, deps, answers()),
        0,
    );
    const upd = t.calls.filter((c) => c.args[1] === "update").map((c) => c.args.join(" "));
    assert.match(upd[0] ?? "", /DebugLevel .*ApexCode=FINEST/);
    assert.match(upd[1] ?? "", new RegExp(`--record-id 7tf000000000001 .*ExpirationDate=${fmtZ(NOW + 3 * 3600_000)}`));
    assert.equal(
        t.calls.some((c) => c.args[1] === "create"),
        false,
    );

    t = setup({ debugLevels: 1, flags: [flag("7tf000000000002", NOW - 60_000, NOW + 3600_000)] });
    assert.equal(await runLogStart(["-o", "dev"], t.box, deps, answers("yes", "yes")), 0);
    const shrink = t.calls.find((c) => c.args[1] === "update" && c.args.includes("7tf000000000002"));
    assert.ok(shrink?.args.includes(`ExpirationDate=${fmtZ(NOW + 120_000)}`));
    const created = t.calls.find((c) => c.args[1] === "create" && c.args.includes("TraceFlag"));
    assert.match(created?.args.join(" ") ?? "", new RegExp(`StartDate=${fmtZ(NOW + 121_000)}`));

    t = setup({
        debugLevels: 1,
        flags: [flag("7tf000000000002", null, NOW + 60_000), flag("7tf000000000003", null, NOW + 60_000)],
    });
    assert.equal(await runLogStart(["-o", "dev", "-y"], t.box, deps, answers()), 1);
    assert.match(t.err.join("\n"), /2 つあります/);
    t = setup({ debugLevels: 2, flags: [] });
    assert.equal(await runLogStart(["-o", "dev", "-y"], t.box, deps, answers()), 1);
    assert.match(t.err.join("\n"), /1 つに決まりません（2 件）/);
    t = setup({ debugLevels: 0, flags: [] });
    assert.equal(await runLogStart(["-o", "dev"], t.box, deps, answers("no")), 1);
    assert.equal(await runLogStart(["-o", "dev"], t.box, deps, answers("need")), 20);
    assert.equal(await runLogStart(["-o", "main"], t.box, deps, answers("yes")), 1);
    assert.equal(await runLogStart(["--hours", "24"], t.box, deps, answers("yes")), 1);
});

test("stop: TraceFlag を消し、stopped にする。すでにない・消せない", async () => {
    let t = setup({ debugLevels: 0, flags: [] });
    t.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    t.files.set("logs/apex/.claim", "RUNTIME=node\n");
    t.files.set("logs/apex/.owners", "x\n");
    assert.equal(await runLogStop([], t.box, deps), 0);
    assert.ok(
        t.calls.some((c) =>
            c.args
                .join(" ")
                .includes(
                    "delete record --use-tooling-api --sobject TraceFlag --record-id 7tf000000000001 --target-org dev",
                ),
        ),
    );
    assert.match(t.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=$/m);
    assert.match(t.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
    assert.equal(t.files.has("logs/apex/.claim") || t.files.has("logs/apex/.owners"), false);

    t = setup({ debugLevels: 0, flags: [], deleteFails: "ENTITY_IS_DELETED" });
    t.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    assert.equal(await runLogStop([], t.box, deps), 0);
    assert.match(t.err.join("\n"), /すでにありません/);

    t = setup({ debugLevels: 0, flags: [], deleteFails: "NetErr" });
    t.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    assert.equal(await runLogStop([], t.box, deps), 1);
    assert.match(t.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=7tf000000000001$/m);
    assert.equal(isGone("INVALID_CROSS_REFERENCE_KEY"), true);
});

test("stop: 取得役に停止を頼み、止まってから TraceFlag を消す。止まらなければ消さない", async () => {
    const run = async (stops: boolean) => {
        const t = setup({ debugLevels: 0, flags: [] });
        t.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
        // 実際の形（起動の時刻と、新しい生きている合図つき）
        const sec = Math.floor(NOW / 1000);
        t.files.set(
            "logs/apex/.collector",
            `PID=123\nSTARTED=${sec - 100}\nORG=dev\nRUNTIME=node\nHEARTBEAT=${sec - 30}\n`,
        );
        t.files.set("logs/apex/.owners", `999:${sec}:node\n`);
        let asked = false;
        let owners = false;
        const code = await runLogStop([], t.box, {
            ...deps,
            pidAlive: () => {
                const req = t.files.has("logs/apex/requests/stop");
                asked ||= req;
                // 停止の依頼の時点で、持ち主の一覧には、後始末の印（CLOSING）だけがある
                if (req) owners ||= !/^CLOSING=\S+\n$/.test(t.files.get("logs/apex/.owners") ?? "");
                return !(stops && req);
            },
        });
        assert.equal(owners, false);
        assert.equal(t.files.has("logs/apex/.owners"), false); // 終わったら消す
        return { code, asked, deleted: t.calls.some((c) => c.args[1] === "delete"), err: t.err.join("\n") };
    };
    const ok = await run(true);
    assert.deepEqual([ok.code, ok.asked, ok.deleted], [0, true, true]);
    const ng = await run(false);
    assert.deepEqual([ng.code, ng.deleted], [1, false]);
    assert.match(ng.err, /TraceFlag は残しました/);
});

test("ほかの後始末が実行中なら、stop も手動の start も何もしない", async () => {
    const t = setup({ debugLevels: 0, flags: [] });
    const other = `CLOSING=999:${Math.floor(NOW / 1000)}:node\n`;
    t.files.set("logs/apex/.owners", other);
    t.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    const busy = { ...deps, pidAlive: () => true, pid: 1 };
    assert.equal(await runLogStop([], t.box, busy), 1);
    assert.equal(await runLogStart(["-o", "dev", "-y"], t.box, busy, answers()), 1);
    assert.equal(t.files.get("logs/apex/.owners"), other);
    assert.equal(
        t.calls.some((c) => c.args[1] === "delete" || (c.args[1] === "create" && c.args.includes("TraceFlag"))),
        false,
    );
});

test("start: 作っているあいだに sft log stop されたら、作った TraceFlag を消して中止する", async () => {
    const t = setup({ debugLevels: 0, flags: [] });
    const run = t.box.run;
    t.box.run = async (command, args, options) => {
        const r = await run(command, args, options);
        if (args[1] === "create" && args.includes("TraceFlag")) t.files.set("logs/apex/.state", "STOP_SEQ=1\n");
        return r;
    };
    assert.equal(await runLogStart(["-o", "dev", "-y"], t.box, deps, answers()), 1);
    assert.ok(t.calls.some((c) => c.args[1] === "delete" && c.args.includes("7tf000000000009")));
    assert.match(t.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=$/m);
    assert.match(t.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
});

test("stop: 後始末のあいだに新しい TraceFlag が記録されたら、その記録を消さない。ロックが取れなければ知らせる", async () => {
    const t = setup({ debugLevels: 0, flags: [] });
    t.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    const run = t.box.run;
    t.box.run = async (command, args, options) => {
        if (args[1] === "delete") t.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000002\n");
        return run(command, args, options);
    };
    assert.equal(await runLogStop([], t.box, deps), 0);
    assert.match(t.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=7tf000000000002$/m);
    assert.doesNotMatch(t.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);

    const u = setup({ debugLevels: 0, flags: [] });
    u.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    let takes = 0;
    const lock = { take: async () => takes++ === 0, drop: () => {} };
    await runLogStop([], u.box, { ...deps, lock });
    assert.match(u.err.join("\n"), /\.state を書けませんでした/);
    assert.match(u.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=7tf000000000001$/m);
});

test("手動 start の中止: 記録を消したあとに別の start が記録していたら、表示を stopped にしない", async () => {
    const t = setup({ debugLevels: 0, flags: [] });
    const run = t.box.run;
    let deleted = false;
    t.box.run = async (command, args, options) => {
        const r = await run(command, args, options);
        if (args[1] === "create" && args.includes("TraceFlag")) t.files.set("logs/apex/.state", "STOP_SEQ=1\n");
        if (args[1] === "delete") deleted = true;
        return r;
    };
    const lock = {
        take: async () => {
            const state = t.files.get("logs/apex/.state") ?? "";
            if (deleted && /^TRACE_FLAG_ID=$/m.test(state))
                t.files.set("logs/apex/.state", "TRACE_FLAG_ID=7tf000000000002\n");
            return true;
        },
        drop: () => {},
    };
    assert.equal(await runLogStart(["-o", "dev", "-y"], t.box, { ...deps, lock }, answers()), 1);
    assert.doesNotMatch(t.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
});

test("stop: 名乗りを消すロックが取れなければ知らせる", async () => {
    const t = setup({ debugLevels: 0, flags: [] });
    t.files.set("logs/apex/.state", "ORG=dev\nTRACE_FLAG_ID=7tf000000000001\n");
    t.files.set("logs/apex/.claim", "RUNTIME=node\n");
    const run = t.box.run;
    let deleted = false;
    t.box.run = async (command, args, options) => {
        if (args[1] === "delete") deleted = true;
        return run(command, args, options);
    };
    const lock = { take: async () => !deleted, drop: () => {} };
    await runLogStop([], t.box, { ...deps, lock });
    assert.match(t.err.join("\n"), /名乗り（\.claim）を残しました/);
});

test("手動 start の中止: 消すあいだに別の start が記録したら、その記録を消さない", async () => {
    const t = setup({ debugLevels: 0, flags: [] });
    const run = t.box.run;
    t.box.run = async (command, args, options) => {
        const r = await run(command, args, options);
        if (args[1] === "create" && args.includes("TraceFlag")) t.files.set("logs/apex/.state", "STOP_SEQ=1\n");
        if (args[1] === "delete") t.files.set("logs/apex/.state", "TRACE_FLAG_ID=7tf000000000002\n");
        return r;
    };
    assert.equal(await runLogStart(["-o", "dev", "-y"], t.box, deps, answers()), 1);
    assert.match(t.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=7tf000000000002$/m);
});
