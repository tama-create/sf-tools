// 取得役のテスト（src/core/log/log-collector.ts）と、sft log pull の取得役への依頼（src/core/log/log-pull.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    type CollectorDeps,
    checkFlag,
    claimCollector,
    collectorStep,
    REQ_DIR,
    releaseCollector,
    runCollector,
} from "../../../src/core/log/log-collector.ts";
import { fmtZ, runLogPull } from "../../../src/core/log/log-pull.ts";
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
const TF = "7tf000000000001";

type World = { flags: Record<string, unknown>[]; failList?: boolean };

const flag = (id: string, start: number, exp: number, level = "sf_tools_log_standard") => ({
    Id: id,
    LogType: "USER_DEBUG",
    StartDate: fmtZ(start),
    ExpirationDate: fmtZ(exp),
    DebugLevel: { DeveloperName: level },
});

function setup(w: World, alive: (pid: number) => boolean = () => false) {
    const t = fakeToolbox((c: Call) => {
        const a = c.args;
        if (c.command === "node") return result({ stdout: "# 要約\n" });
        if (a[0] === "org") return result({ stdout: USER });
        const q = String(a[a.indexOf("--query") + 1] ?? "");
        if (q.includes("FROM Organization")) return result({ stdout: ORG_INFO });
        if (q.includes("FROM TraceFlag"))
            return result({ stdout: JSON.stringify({ status: 0, result: { records: w.flags } }) });
        if (q.includes("FROM ApexLog")) {
            if (w.failList) return result({ code: 1, stdout: '{"name":"NetErr"}' });
            return result({ stdout: JSON.stringify({ status: 0, result: { records: [] } }) });
        }
        return result({ stdout: '{"status":0,"result":{}}' });
    });
    t.files.set("logs/apex/.state", `ORG=dev\nUSER_ID=${ME}\nTRACE_FLAG_ID=${TF}\nLAST_FETCH=${fmtZ(NOW - 60_000)}\n`);
    t.files.set("logs/apex/.status", `STATE=collecting\nEXPIRES=${fmtZ(NOW + 1800_000)}\n`);
    const deps: CollectorDeps = {
        apexlogJs: "apexlog.js",
        lock: { take: async () => true, drop: () => {} },
        makeTempDir: () => "tmp",
        removeDir: () => {},
        pid: 42,
        pidAlive: alive,
    };
    return { ...t, deps };
}

test("名乗り: 印と名乗りを書く。.state がない・生きている node の取得役・別の環境の取得役なら動かない", async () => {
    let s = setup({ flags: [] });
    const c = await claimCollector(s.box, s.deps);
    assert.equal(typeof c, "object");
    assert.match(s.files.get("logs/apex/.collector") ?? "", /^PID=42$/m);
    assert.match(s.files.get("logs/apex/.collector") ?? "", /^RUNTIME=node$/m);
    assert.match(s.files.get("logs/apex/.claim") ?? "", /^RUNTIME=node$/m);

    s = setup({ flags: [] }, (pid) => pid === 7);
    s.files.set("logs/apex/.collector", `PID=7\nRUNTIME=node\nORG=dev\nHEARTBEAT=${SEC}\n`);
    assert.match(String(await claimCollector(s.box, s.deps)), /すでに動いています（PID 7/);

    s = setup({ flags: [] });
    s.files.set("logs/apex/.collector", `PID=7\nRUNTIME=gitbash\nSTARTED=${SEC - 4000}\nHEARTBEAT=${SEC - 10}\n`);
    assert.match(String(await claimCollector(s.box, s.deps)), /別の環境（gitbash）/);
    s.files.set("logs/apex/.collector", `PID=7\nRUNTIME=gitbash\nSTARTED=${SEC - 4000}\nHEARTBEAT=${SEC - 4000}\n`);
    assert.equal(typeof (await claimCollector(s.box, s.deps)), "object"); // 古い印は無視する

    s = setup({ flags: [] });
    s.files.set("logs/apex/.claim", `RUNTIME=wsl\nAT=${SEC}\n`);
    assert.match(String(await claimCollector(s.box, s.deps)), /別の環境（wsl）/);
    s.files.delete("logs/apex/.claim");
    s.files.set("logs/apex/.state", "ORG=dev\n");
    assert.match(String(await claimCollector(s.box, s.deps)), /組織・ユーザーがありません/);
});

test("1 回分: 依頼に ok で応え、次の間隔まで取らない。残りが 60 分未満なら延ばす。失敗は error で、間隔を倍に", async () => {
    let s = setup({ flags: [flag(TF, NOW - 60_000, NOW + 1800_000)] });
    const c = await claimCollector(s.box, s.deps);
    if (typeof c === "string") throw new Error(c);
    s.files.set(`${REQ_DIR}/pull.1_2_3`, `AT=${SEC}\n`);
    s.files.set(`${REQ_DIR}/pull.bad`, `AT=${SEC}\n`);
    await collectorStep(c);
    assert.equal(c.quit, "");
    assert.match(s.files.get(`${REQ_DIR}/done.1_2_3`) ?? "", /^RESULT=ok$/m);
    assert.equal(s.files.has(`${REQ_DIR}/pull.1_2_3`) || s.files.has(`${REQ_DIR}/pull.bad`), false);
    assert.match(s.files.get("logs/apex/.status") ?? "", /^LAST_FETCH=09:05$/m);
    const ext = s.calls.find((x) => x.args[1] === "update");
    assert.match(ext?.args.join(" ") ?? "", new RegExp(`--record-id ${TF} .*ExpirationDate=${fmtZ(NOW + 7200_000)}`));
    assert.equal(c.next, SEC + 180);
    const before = s.calls.length;
    await collectorStep(c);
    assert.equal(s.calls.length, before); // 間隔が来るまで、sf を呼ばない

    s = setup({ flags: [flag(TF, NOW - 60_000, NOW + 7000_000)], failList: true });
    s.files.set("logs/apex/.status", `STATE=collecting\nEXPIRES=${fmtZ(NOW + 7000_000)}\n`);
    const d = await claimCollector(s.box, s.deps);
    if (typeof d === "string") throw new Error(d);
    s.files.set(`${REQ_DIR}/pull.1_2_4`, `AT=${SEC}\n`);
    await collectorStep(d);
    assert.match(s.files.get(`${REQ_DIR}/done.1_2_4`) ?? "", /^RESULT=error$/m);
    assert.equal(d.backoff, 360);
    assert.match(s.files.get("logs/apex/.status") ?? "", /取得に失敗しました（360 秒後/);
    s.files.set(`${REQ_DIR}/done.old`, `AT=${SEC - 400}\n`);
    await collectorStep(d);
    assert.equal(s.files.has(`${REQ_DIR}/done.old`), false); // 5 分より古い応答は消す
});

test("TraceFlag の確認: 引き継がれたら止まる。なくなったら WARNING。停止の依頼で止まり、印を消す", async () => {
    let s = setup({
        flags: [flag(TF, NOW - 7200_000, NOW - 60_000), flag("7tf000000000002", NOW - 60_000, NOW + 3600_000)],
    });
    let c = await claimCollector(s.box, s.deps);
    if (typeof c === "string") throw new Error(c);
    assert.equal(await checkFlag(c), "yielded");
    assert.match(c.quit, /引き継がれた/);
    assert.match(s.files.get("logs/apex/.state") ?? "", /^TRACE_FLAG_ID=$/m);
    assert.match(s.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);

    s = setup({ flags: [flag("7tf000000000003", NOW - 60_000, NOW + 3600_000, "SFDC_DevConsole")] });
    c = await claimCollector(s.box, s.deps);
    if (typeof c === "string") throw new Error(c);
    assert.equal(await checkFlag(c), "gone");
    assert.match(s.files.get("logs/apex/.status") ?? "", /^WARNING=自分の TraceFlag が消えた/m);

    s = setup({ flags: [flag(TF, NOW - 60_000, NOW + 7000_000)] });
    c = await claimCollector(s.box, s.deps);
    if (typeof c === "string") throw new Error(c);
    let waits = 0;
    await runCollector(c, new AbortController().signal, async () => {
        waits++;
        s.files.set(`${REQ_DIR}/stop`, "");
    });
    assert.equal(waits, 1);
    assert.match(c.quit, /停止の依頼/);
    assert.equal(s.files.has("logs/apex/.collector") || s.files.has("logs/apex/.claim"), false);
    assert.match(s.files.get("sf-tools/logs/sf-log.log") ?? "", /取得役: 停止の依頼で止まります/);
});

test("pull: 生きている取得役（node）には依頼して、応答を待つ。別の組織なら止める・応答がなければ手元の分で要約", async () => {
    let s = setup({ flags: [] }, (pid) => pid === 7);
    s.files.set("logs/apex/.collector", `PID=7\nRUNTIME=node\nORG=dev\nHEARTBEAT=${SEC}\nSTARTED=${SEC}\n`);
    s.files.set("logs/apex/.status", "LAST_FETCH=09:04\nLATE_WARNING=遅れの知らせ\n");
    s.box.clock.sleep = async () => {
        for (const k of [...s.files.keys()])
            if (k.startsWith(`${REQ_DIR}/pull.`)) {
                s.files.set(k.replace("/pull.", "/done."), "RESULT=ok\n");
                s.files.delete(k);
            }
    };
    assert.equal(await runLogPull(["-o", "dev"], s.box, s.deps), 0);
    assert.equal(
        s.calls.some((c) => String(c.args[c.args.indexOf("--query") + 1]).includes("FROM ApexLog")),
        false,
    ); // 自分では取らない
    const node = s.calls.find((c) => c.command === "node");
    assert.ok(node?.args.includes("取得役: 動作中（最後の取得 09:04）"));
    assert.ok(node?.args.includes("遅れの知らせ"));
    assert.equal([...s.files.keys()].filter((k) => k.startsWith(`${REQ_DIR}/`)).length, 0);

    s = setup({ flags: [] }, (pid) => pid === 7);
    s.files.set("logs/apex/.collector", "PID=7\nRUNTIME=node\nORG=other\n");
    assert.equal(await runLogPull(["-o", "dev"], s.box, s.deps), 1);
    assert.match(s.err.join("\n"), /別の組織（other）で動いています/);

    let n = 0;
    s = setup({ flags: [] }, (pid) => pid === 7 && n++ < 3);
    s.files.set("logs/apex/.collector", "PID=7\nRUNTIME=node\nORG=dev\n");
    assert.equal(await runLogPull(["-o", "dev"], s.box, s.deps), 0);
    assert.match(s.err.join("\n"), /90 秒で終わりませんでした/);
    assert.equal([...s.files.keys()].filter((k) => k.startsWith(`${REQ_DIR}/`)).length, 0);
});

test("sf の更新が動いているあいだは、取らずに次に回す（依頼にも、まだ応えない）", async () => {
    const s = setup({ flags: [flag(TF, NOW - 60_000, NOW + 7000_000)] });
    s.files.set("logs/apex/.status", `STATE=collecting\nEXPIRES=${fmtZ(NOW + 7000_000)}\n`);
    let upgrading = true;
    const c = await claimCollector(s.box, { ...s.deps, upgradeRunning: () => upgrading });
    if (typeof c === "string") throw new Error(c);
    s.files.set(`${REQ_DIR}/pull.1_2_5`, `AT=${SEC}\n`);
    await collectorStep(c);
    assert.equal(s.files.has(`${REQ_DIR}/pull.1_2_5`), true);
    assert.equal(
        s.calls.some((x) => String(x.args[x.args.indexOf("--query") + 1] ?? "").includes("FROM ApexLog")),
        false,
    );
    upgrading = false;
    await collectorStep(c);
    assert.match(s.files.get(`${REQ_DIR}/done.1_2_5`) ?? "", /^RESULT=ok$/m);
});

test("取得役が止まるとき: 別の生きている起動の名乗りは残す。12 時間で止まれば、「取得中」のままにしない", async () => {
    const s = setup({ flags: [] }, (pid) => pid === 77);
    const c = await claimCollector(s.box, s.deps);
    if (typeof c === "string") throw new Error(c);
    s.files.set("logs/apex/.claim", `RUNTIME=node\nOWNER=77:${SEC}:node\nAT=${SEC}\n`);
    c.started = SEC - 43200; // 12 時間たったことにする
    await runCollector(c, new AbortController().signal, async () => {});
    assert.equal(s.files.has("logs/apex/.claim"), true);
    assert.equal(s.files.has("logs/apex/.collector"), false);
    assert.match(s.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
    assert.match(s.files.get("logs/apex/.status") ?? "", /12 時間/);
});

test("名乗り: 起動から 12 時間を過ぎた別の環境の記録は、扱っていないものとして取得役になる", async () => {
    const s = setup({ flags: [] });
    s.files.set("logs/apex/.collector", `PID=7\nRUNTIME=gitbash\nSTARTED=${SEC - 43200}\nHEARTBEAT=${SEC}\n`);
    assert.equal(typeof (await claimCollector(s.box, s.deps)), "object");
});

test("取得役が止まるとき: ロックが取れなければ、印と名乗りを残して知らせる", async () => {
    const s = setup({ flags: [] });
    const c = await claimCollector(s.box, s.deps);
    if (typeof c === "string") throw new Error(c);
    s.deps.lock = { take: async () => false, drop: () => {} };
    await releaseCollector(c);
    assert.equal(s.files.has("logs/apex/.collector"), true);
    assert.match([...s.files.values()].join("\n"), /印と名乗りを残しました/);
});
