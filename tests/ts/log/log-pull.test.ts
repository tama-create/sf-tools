// sft log pull のテスト（src/core/log/log-pull.ts・src/io/log-deps.ts のロックの判定）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    fmtZ,
    type LogPullDeps,
    localParts,
    opSlug,
    otherHandler,
    parseLogList,
    parseTime,
    runLogPull,
} from "../../../src/core/log/log-pull.ts";
import { lockIsStale } from "../../../src/io/log-deps.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const ME = "005000000000001";
const OTHER = "005000000000002";
const ORG_INFO = JSON.stringify({
    status: 0,
    result: {
        records: [{ Id: "00D000000000001", Name: "Dev", IsSandbox: true, OrganizationType: "Developer Edition" }],
    },
});
const USER = JSON.stringify({ status: 0, result: { id: ME, orgId: "00D000000000001" } });
// テストの時計は 2026-12-01 09:05:07（PC の時刻）
const rec = (id: string, user: string, start: string, op = "/apex/Page") => ({
    Id: id,
    LogUserId: user,
    StartTime: start,
    Operation: op,
    Status: "Success",
    LogLength: 10,
    DurationMilliseconds: 5,
});

type World = { pages: Record<string, unknown>[][]; late: Record<string, unknown>[]; failList?: boolean };

function setup(w: World) {
    const t = fakeToolbox((c: Call) => {
        const a = c.args;
        if (c.command === "node") return result({ stdout: "# 要約の見出し\n本文\n" });
        if (a[0] === "org" && a[1] === "display") return result({ stdout: USER });
        if (a[0] === "data") {
            const q = String(a[a.indexOf("--query") + 1]);
            if (q.includes("FROM Organization")) return result({ stdout: ORG_INFO });
            if (w.failList) return result({ code: 1, stdout: '{"name":"NetErr"}' });
            const records = q.includes("LogUserId =") ? w.late : (w.pages.shift() ?? []);
            return result({ stdout: JSON.stringify({ status: 0, result: { records } }) });
        }
        if (a[0] === "apex") {
            const dir = String(a[a.indexOf("-d") + 1]);
            if (a[3] === "-i") t.files.set(`${dir}/${a[4]}.log`, `body ${a[4]}`);
            else for (const id of nextBodies) t.files.set(`${dir}/${id}.log`, `body ${id}`);
            return result();
        }
        return result();
    });
    let nextBodies: string[] = [];
    let n = 0;
    const locks: string[] = [];
    const deps: LogPullDeps = {
        apexlogJs: "apexlog.js",
        lock: {
            take: async (p) => {
                locks.push(p);
                return true;
            },
            drop: () => {},
        },
        makeTempDir: () => `tmp${++n}`,
        removeDir: (p) => {
            for (const k of [...t.files.keys()]) if (k.startsWith(`${p}/`)) t.files.delete(k);
        },
    };
    return { ...t, deps, locks, setBodies: (ids: string[]) => (nextBodies = ids) };
}

test("日時・一覧の検査・ファイル名の飾り", () => {
    assert.equal(fmtZ(parseTime("2026-12-01T00:00:01.000+0000") ?? 0), "2026-12-01T00:00:01Z");
    assert.equal(fmtZ(parseTime("2026-12-01T09:00:00+09:00") ?? 0), "2026-12-01T00:00:00Z");
    assert.equal(parseTime("2026-02-30T00:00:00Z"), null);
    assert.deepEqual(localParts(new Date(2026, 0, 2, 3, 4, 5).getTime()), { date: "20260102", time: "030405" });
    assert.equal(opSlug("/apex/My Page|x"), "apex_My_Page_x");
    const list = parseLogList(
        `更新のお知らせ\n${JSON.stringify({ status: 0, result: { records: [rec("07L000000000001", ME, "2026-12-01T00:00:00.000+0000", "a\tb|c")] } })}`,
        ME,
    );
    assert.deepEqual(list, [
        {
            id: "07L000000000001",
            mine: true,
            start: "2026-12-01T00:00:00Z",
            len: 10,
            dur: 5,
            op: "a b｜c",
            status: "Success",
        },
    ]);
    assert.equal(parseLogList('{"status":1}', ME), null);
    assert.equal(parseLogList(JSON.stringify({ status: 0, result: { records: [{ Id: "x" }] } }), ME), null);
});

test("自分のログだけを -n でまとめて取り、目録・しおりを書いて要約する", async () => {
    const now = fmtZ(new Date(2026, 11, 1, 9, 5, 7).getTime());
    const s1 = fmtZ(Date.parse(now) - 600_000);
    const s2 = fmtZ(Date.parse(now) - 300_000);
    const s = setup({
        pages: [[rec("07L000000000001", OTHER, s1), rec("07L000000000002", ME, s1), rec("07L000000000003", ME, s2)]],
        late: [],
    });
    s.setBodies(["07L000000000002", "07L000000000003"]);
    assert.equal(await runLogPull(["-o", "dev"], s.box, s.deps), 0);
    const index = s.files.get("logs/apex/.index") ?? "";
    assert.equal(index.split("\n").filter(Boolean).length, 2);
    assert.doesNotMatch(index, /07L000000000001/);
    const state = s.files.get("logs/apex/.state") ?? "";
    assert.match(state, /^LAST_FETCH_ID=07L000000000003$/m);
    assert.match(state, /^LAST_READ_LINE=2$/m);
    assert.match(state, /^ORG=dev$/m);
    assert.ok(s.calls.some((c) => c.args.join(" ").startsWith("apex get log -n 2")));
    assert.equal(s.files.get("logs/apex/latest.md"), "# 要約の見出し\n本文\n");
    assert.deepEqual(s.out, ["要約の見出し", "logs/apex/latest.md"]);
    assert.ok(s.locks.includes("logs/apex/.fetch.lock") && s.locks.includes("logs/apex/.read.lock"));
    assert.equal(
        [...s.files.keys()].some((k) => k.startsWith("tmp")),
        false,
    ); // 一時フォルダは残さない
    const node = s.calls.find((c) => c.command === "node");
    assert.ok(node?.args.includes("取得役: 動いていません（この pull が、組織から直接取りました）"));
    assert.match((s.files.get("sf-tools/logs/sf-log.log") ?? "").toString(), /ApexLog の一覧: 3 本（自分のログ 2 本）/);
});

test("自分のログのあとに他の人のログがあれば -i で 1 本ずつ。遅れて現れたログを拾い直す", async () => {
    const now = Date.parse(fmtZ(new Date(2026, 11, 1, 9, 5, 7).getTime()));
    const s1 = fmtZ(now - 600_000);
    const s = setup({
        pages: [[rec("07L000000000002", ME, s1), rec("07L000000000004", OTHER, s1)]],
        late: [rec("07L000000000009", ME, fmtZ(now - 900_000), "Late")],
    });
    assert.equal(await runLogPull(["-o", "dev"], s.box, s.deps), 0);
    const index = s.files.get("logs/apex/.index") ?? "";
    assert.match(index, /07L000000000002/);
    assert.match(index, /07L000000000009/);
    assert.match(index, /_07L000000000009_Late\.log\t/);
    assert.equal(s.calls.filter((c) => c.args.includes("-i")).length, 2);
    assert.equal(
        s.calls.some((c) => c.args.includes("-n")),
        false,
    );
});

test("止める: 予約名・本番・一覧の失敗・別の環境", async () => {
    let s = setup({ pages: [], late: [] });
    assert.equal(await runLogPull(["-o", "prod"], s.box, s.deps), 1);
    assert.match(s.err.join("\n"), /共有環境（予約名）/);
    s = setup({ pages: [], late: [], failList: true });
    assert.equal(await runLogPull(["-o", "dev"], s.box, s.deps), 1);
    assert.match(s.err.join("\n"), /ログを取得できませんでした/);
    s = setup({ pages: [], late: [] });
    s.files.set("logs/apex/.claim", `RUNTIME=wsl\nAT=${Math.floor(Date.now() / 1000)}\n`);
    assert.equal(await runLogPull(["-o", "dev"], s.box, s.deps), 1);
    assert.match(s.err.join("\n"), /別の環境（wsl）/);
    assert.equal(await runLogPull(["--max", "0"], s.box, s.deps), 1);
});

test("別の取得役の判定と、ロックの古さ", () => {
    const t = fakeToolbox();
    const now = Math.floor(new Date(2026, 11, 1, 9, 5, 7).getTime() / 1000);
    assert.equal(otherHandler(t.box), null);
    t.files.set("logs/apex/.collector", `PID=1\nSTARTED=${now - 100}\nHEARTBEAT=${now - 60}\nRUNTIME=gitbash\n`);
    assert.match(otherHandler(t.box) ?? "", /取得役（gitbash）/);
    // 同じ環境の取得役は、生きている合図が新しくても拒まない（pull は頼み、stop は止める）
    t.files.set("logs/apex/.collector", `PID=1\nSTARTED=${now - 100}\nHEARTBEAT=${now - 30}\nRUNTIME=node\n`);
    assert.equal(otherHandler(t.box), null);
    t.files.set("logs/apex/.collector", `PID=1\nSTARTED=${now - 100}\nHEARTBEAT=${now - 4000}\n`);
    // 環境の記録のない古い取得役は、合図が古くても「環境不明が扱っている」（設計 5.6。起動から 12 時間まで）
    assert.match(otherHandler(t.box) ?? "", /取得役（別の環境）/);
    t.files.set("logs/apex/.collector", `PID=1\nSTARTED=${now - 100}\nHEARTBEAT=${now - 4000}\nRUNTIME=gitbash\n`);
    assert.equal(otherHandler(t.box), null);
    t.files.set("logs/apex/.claim", `RUNTIME=node\nAT=${now}\n`);
    assert.equal(otherHandler(t.box), null);
    assert.equal(
        lockIsStale(`12 node ${now}`, now, () => false),
        true,
    );
    assert.equal(
        lockIsStale(`12 node ${now}`, now, () => true),
        false,
    );
    assert.equal(lockIsStale(`12 gitbash ${now - 100}`, now), false);
    assert.equal(lockIsStale(`12 gitbash ${now - 700}`, now), true);
    assert.equal(lockIsStale("壊れ", now), false);
});
