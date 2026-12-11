import assert from "node:assert/strict";
import { test } from "node:test";
import { collectorLine, parseTraceFlags, runLogStatus } from "../../../src/core/log/log-status.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

const UID = "005000000000001AAA";
const TFID = "7tf000000000001AAA";

test("parseTraceFlags: 有効・期限切れ・これから", () => {
    const now = Date.parse("2026-12-04T12:00:00Z");
    const rec = (id: string, s: string | null, e: string) => ({
        Id: id,
        LogType: "USER_DEBUG",
        StartDate: s,
        ExpirationDate: e,
        DebugLevel: { DeveloperName: "L" },
    });
    const json = JSON.stringify({
        result: {
            records: [
                rec("7tf000000000001AAA", "2026-12-04T10:00:00.000+0000", "2026-12-04T14:00:00.000+0000"),
                rec("7tf000000000002AAA", null, "2026-12-04T11:00:00.000+0000"),
                rec("7tf000000000003AAA", "2026-12-04T13:00:00.000+0000", "2026-12-04T15:00:00.000+0000"),
            ],
        },
    });
    assert.deepEqual(
        parseTraceFlags(json, now)?.map((r) => r.state),
        ["active", "expired", "future"],
    );
    assert.equal(parseTraceFlags("x", now), null);
    assert.equal(parseTraceFlags(JSON.stringify({ result: { records: [{ Id: "bad" }] } }), now), null);
});

test("status: 手元の記録と組織の応答を表示する", async () => {
    const t = fakeToolbox(
        (c) => {
            const a = c.args.join(" ");
            if (a.startsWith("org display user"))
                return result({ stdout: JSON.stringify({ result: { id: UID, orgId: UID } }) });
            if (a.includes("FROM TraceFlag"))
                return result({
                    stdout: JSON.stringify({
                        result: {
                            records: [
                                {
                                    Id: TFID,
                                    LogType: "USER_DEBUG",
                                    StartDate: null,
                                    ExpirationDate: "2099-01-01T00:00:00.000+0000",
                                    DebugLevel: { DeveloperName: "sf_tools_log_standard" },
                                },
                            ],
                        },
                    }),
                });
            if (a.includes("FROM ApexLog"))
                return result({ stdout: JSON.stringify({ result: { records: [{ n: 3, s: 2048 }] } }) });
            return result();
        },
        [],
        { SF_TARGET_ORG: "dev" },
    );
    t.files.set("logs/apex/.state", `ORG=dev\nTRACE_FLAG_ID=${TFID}\n`);
    t.files.set("logs/apex/.index", "a\nb\n");
    t.files.set("logs/apex/.owners", "1:2:abc\nCLOSING=1\n");
    assert.equal(await runLogStatus([], t.box), 0);
    const text = t.out.join("\n");
    assert.match(text, /取得の記録 TRACE_FLAG_ID/);
    assert.match(text, /持ち主（起動中の sft）: 1/);
    assert.match(text, /手元のログ: 2 本/);
    assert.match(text, /\(?sft log が作ったもの/);
    assert.match(text, /組織にある自分のログ: 3 本・2KB/);
});

test("status: 組織に問い合わせできなくても止めない", async () => {
    const t = fakeToolbox(
        (c) =>
            c.args.join(" ").startsWith("org display user")
                ? result({ stdout: JSON.stringify({ result: { id: UID, orgId: UID } }) })
                : result({ code: 1, stdout: JSON.stringify({ name: "NoAuth" }) }),
        [],
        { SF_TARGET_ORG: "dev" },
    );
    assert.equal(await runLogStatus([], t.box), 0);
    assert.match(t.out.join("\n"), /組織に問い合わせできませんでした（NoAuth）/);
});

test("collectorLine: 別の環境・この環境の生死・形の誤りで、言い切らない", () => {
    const NOW = 1_000_000;
    const alive = (pid: number) => pid === 42;
    const col = (kv: Record<string, string>) =>
        Object.entries(kv)
            .map(([k, v]) => `${k}=${v}\n`)
            .join("");
    const line = (c: string, cl: string) => collectorLine(c, cl, NOW, alive, 180);
    assert.equal(line("", ""), "  取得役: 動いていません");
    assert.equal(
        line(
            col({ PID: "42", STARTED: String(NOW - 60), ORG: "dev", RUNTIME: "node", HEARTBEAT: String(NOW - 5) }),
            "",
        ),
        "  取得役: 動作中（PID 42・組織 dev・間隔 180 秒）",
    );
    assert.equal(
        line(col({ PID: "7", STARTED: String(NOW - 60), ORG: "dev", RUNTIME: "node" }), ""),
        "  取得役: 動いていません",
    );
    assert.match(
        line("", col({ RUNTIME: "gitbash", AT: String(NOW - 30) })),
        /起動待ち（環境 gitbash・名乗りは 30 秒前）/,
    );
    assert.match(
        line(col({ PID: "7", STARTED: String(NOW - 60), ORG: "uat", RUNTIME: "wsl", HEARTBEAT: String(NOW - 10) }), ""),
        /別の環境（wsl）で動作中（最後の合図は 10 秒前・組織 uat）/,
    );
    assert.match(line(col({ PID: "7", STARTED: String(NOW - 60) }), ""), /古い形の取得役の記録/);
    assert.match(line(col({ PID: "x", STARTED: String(NOW - 60), RUNTIME: "node" }), ""), /形が正しくありません/);
    assert.match(line("", col({ RUNTIME: "node", AT: String(NOW - 3) })), /起動待ち（この環境・名乗りは 3 秒前）/);
    // 12 時間より古い取得役の記録は、止まったものとみなす
    assert.equal(
        line(col({ PID: "7", STARTED: String(NOW - 50_000), RUNTIME: "wsl", HEARTBEAT: String(NOW) }), ""),
        "  取得役: 動いていません",
    );
});
