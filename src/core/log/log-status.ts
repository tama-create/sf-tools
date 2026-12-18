/**
 * sft log status: デバッグログの状態を表示する（読み取りのみ）。
 * 取得役の行（5.6）: 別の環境が扱っているか・記録が読めるかで、言い切らない（自分の環境は node）
 *
 * @packageDocumentation
 */

import { getTargetOrg } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { collectInterval } from "./log-collector.ts";
import { RUNTIME_SELF } from "./log-pull.ts";
import { ID_RE, kvGet, parseIndex } from "./log-select.ts";

const APEX_DIR = "logs/apex";

type TraceFlagRow = {
    id: string;
    type: string;
    start: string;
    expires: string;
    state: "active" | "expired" | "future";
    level: string;
};

function toMs(s: unknown): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})$/.exec(String(s));
    if (!m) return null;
    let ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
    const tz = m[7] as string;
    if (tz !== "Z") {
        const t = tz.replace(":", "");
        ms -= (t.startsWith("-") ? -1 : 1) * (Number(t.slice(1, 3)) * 60 + Number(t.slice(3, 5))) * 60000;
    }
    return Number.isNaN(ms) ? null : ms;
}

function fmtZ(ms: number): string {
    return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** sf data query --json の応答から、TraceFlag を有効・期限切れ・これから始まるものに分ける（lib/apexlog.js の tflist と同じ）。形が正しくなければ null */
export function parseTraceFlags(json: string, nowMs: number): TraceFlagRow[] | null {
    let data: { result?: { records?: unknown } };
    try {
        data = JSON.parse(json);
    } catch {
        return null;
    }
    const recs = data.result?.records;
    if (!Array.isArray(recs)) return null;
    const out: TraceFlagRow[] = [];
    for (const r of recs as Record<string, unknown>[]) {
        if (!r || typeof r.Id !== "string" || !ID_RE.test(r.Id)) return null;
        if (typeof r.LogType !== "string" || !/^[A-Z_]+$/.test(r.LogType)) return null;
        const exp = toMs(r.ExpirationDate);
        if (exp === null) return null;
        let start: number | null = null;
        if (r.StartDate !== null && r.StartDate !== undefined) {
            start = toMs(r.StartDate);
            if (start === null) return null;
        }
        const level = (r.DebugLevel as { DeveloperName?: unknown } | null | undefined)?.DeveloperName;
        out.push({
            id: r.Id,
            type: r.LogType,
            start: start === null ? "-" : fmtZ(start),
            expires: fmtZ(exp),
            state: start !== null && start > nowMs ? "future" : exp <= nowMs ? "expired" : "active",
            level: typeof level === "string" && level !== "" ? level : "-",
        });
    }
    return out;
}

function sfErrName(json: string): string {
    try {
        const n = (JSON.parse(json) as { name?: unknown }).name;
        return typeof n === "string" && n !== "" ? n : "不明";
    } catch {
        return "不明";
    }
}

/** 自分のユーザー ID と組織 ID（sf org display user）。読めなければ、sf の応答の name（理由）を返す */
export async function readOrgUser(box: Toolbox, org: string): Promise<{ userId: string; orgId: string } | string> {
    const u = await box.run("sf", ["org", "display", "user", "--target-org", org, "--json"]).catch(() => null);
    let res: { id?: unknown; orgId?: unknown } = {};
    try {
        res = (JSON.parse(u?.stdout ?? "") as { result?: { id?: unknown; orgId?: unknown } }).result ?? {};
    } catch {
        res = {};
    }
    const userId = String(res.id ?? "");
    const orgId = String(res.orgId ?? "");
    if (u === null || u.code !== 0) return sfErrName(u?.stdout ?? "");
    if (!ID_RE.test(userId)) return "ユーザー ID の形が正しくありません";
    if (!ID_RE.test(orgId)) return "組織 ID の形が正しくありません";
    return { userId, orgId };
}

const MIX_STALE = 1800;
const MAX_RUN = 43200;
const agoText = (sec: number | null) => (sec === null ? "時刻が分からない" : `${sec} 秒前`);

/** 別の環境が、このプロジェクトのログを扱っているか。扱っていれば、環境の名前と出どころ */
export function otherRuntime(
    collector: string,
    claim: string,
    nowSec: number,
): { rt: string; src: "claim" | "collector" } | null {
    const recent = (at: string) => !/^[0-9]+$/.test(at) || Number(at) > nowSec || nowSec - Number(at) <= MIX_STALE;
    // 1. 名乗り（.claim）が別の環境で、30 分以内（読めない・未来の時刻を含む）
    const clRt = kvGet(claim, "RUNTIME");
    if (claim !== "" && clRt !== RUNTIME_SELF && recent(kvGet(claim, "AT"))) return { rt: clRt, src: "claim" };
    // 2〜3. 取得役の記録がない・起動の時刻が読めない・12 時間より古い → 扱っていない
    if (collector === "") return null;
    const started = kvGet(collector, "STARTED");
    if (!/^[0-9]+$/.test(started) || (Number(started) <= nowSec && nowSec - Number(started) >= MAX_RUN)) return null;
    // 4. 環境の記録のない古い取得役 → 環境不明が扱っている。5. 自分と同じ環境 → 扱っていない。6. 別の環境は合図が 30 分以内なら
    const rt = kvGet(collector, "RUNTIME");
    if (rt === "") return { rt: "", src: "collector" };
    if (rt === RUNTIME_SELF || !recent(kvGet(collector, "HEARTBEAT"))) return null;
    return { rt, src: "collector" };
}

/**
 * 同じ環境（node）の取得役が生きているか: PID が生きていて、合図（HEARTBEAT）が 30 分以内・起動（STARTED）から 12 時間以内。
 * 合図が長く途絶えた記録は、PID を別のプロセスが使っているとみなす（読めない時刻は、生きている側に倒す）
 */
export function nodeCollectorAlive(collector: string, nowSec: number, pidAlive: (pid: number) => boolean): boolean {
    const pid = kvGet(collector, "PID");
    if (kvGet(collector, "RUNTIME") !== RUNTIME_SELF || !/^[0-9]+$/.test(pid) || !pidAlive(Number(pid))) return false;
    const within = (at: string, sec: number) => !/^[0-9]+$/.test(at) || nowSec - Number(at) <= sec;
    return within(kvGet(collector, "HEARTBEAT"), MIX_STALE) && within(kvGet(collector, "STARTED"), MAX_RUN);
}

/** 表示用の環境の名前 */
export const runtimeLabel = (rt: string) => (rt === "" ? "不明（古い形の記録）" : rt);

/** status の取得役の行 */
export function collectorLine(
    collector: string,
    claim: string,
    nowSec: number,
    pidAlive: (pid: number) => boolean,
    interval: number,
): string {
    const ago = (at: string) => agoText(/^[0-9]+$/.test(at) && Number(at) <= nowSec ? nowSec - Number(at) : null);
    const cRt = kvGet(collector, "RUNTIME");
    const other = otherRuntime(collector, claim, nowSec);
    if (other !== null) {
        if (other.src === "claim" && (collector === "" || cRt !== other.rt))
            return `  取得役: 取得役の起動待ち（環境 ${runtimeLabel(other.rt)}・名乗りは ${ago(kvGet(claim, "AT"))}）`;
        if (other.src === "collector" && cRt === "")
            return "  取得役: 状態不明（環境の記録のない、古い形の取得役の記録です。起動から 12 時間は、動いているものとみなします）";
        return `  取得役: 別の環境（${runtimeLabel(cRt)}）で動作中（最後の合図は ${ago(kvGet(collector, "HEARTBEAT"))}・組織 ${kvGet(collector, "ORG")}）`;
    }
    const pid = kvGet(collector, "PID");
    if (collector !== "" && !(/^[0-9]+$/.test(pid) && /^[0-9]+$/.test(kvGet(collector, "STARTED"))))
        return "  取得役: 状態不明（logs/apex/.collector の形が正しくありません）";
    // 別の環境の PID は、この環境では確かめない（たまたま同じ番号の、関係のないプロセスがある）。環境の記録のない古い形は確かめる
    // 環境の記録のない古い形も、起動から 12 時間・合図から 30 分を過ぎたら、動作中と言わない
    const running = nodeCollectorAlive(
        cRt === "" ? `${collector}\nRUNTIME=${RUNTIME_SELF}` : collector,
        nowSec,
        pidAlive,
    );
    if (collector !== "" && running)
        return `  取得役: 動作中（PID ${pid}・組織 ${kvGet(collector, "ORG")}・間隔 ${interval} 秒）`;
    const claimAt = kvGet(claim, "AT");
    const claimOld = /^[0-9]+$/.test(claimAt) && nowSec - Number(claimAt) > MIX_STALE;
    if (claim !== "" && kvGet(claim, "RUNTIME") === RUNTIME_SELF && !claimOld)
        return `  取得役: 取得役の起動待ち（この環境・名乗りは ${ago(kvGet(claim, "AT"))}）`;
    return "  取得役: 動いていません";
}

/** sft log status の本体。デバッグログの状態を表示する（読み取りのみ）。終了コードを返す */
export async function runLogStatus(
    args: readonly string[],
    box: Toolbox,
    deps: { pidAlive: (pid: number) => boolean } = { pidAlive: () => false },
): Promise<number> {
    let orgArg = "";
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "-o" && (args[i + 1] ?? "").length > 0 && !(args[i + 1] as string).startsWith("-")) {
            orgArg = args[i + 1] as string;
            i++;
        } else {
            box.output.err(`[ERROR] 不明なオプションです: ${args[i]}`);
            return 1;
        }
    }
    const { files } = box;
    const read = (name: string): string =>
        files.exists(`${APEX_DIR}/${name}`) ? files.readText(`${APEX_DIR}/${name}`) : "";
    const status = read(".status");
    const state = read(".state");
    const out = (s: string): void => box.output.out(s);
    out("デバッグログ（sft log）の状態");
    out(
        collectorLine(
            read(".collector"),
            read(".claim"),
            Math.floor(box.clock.now().getTime() / 1000),
            deps.pidAlive,
            collectInterval(box),
        ),
    );
    for (const k of ["STATE", "ORG", "EXPIRES", "LAST_FETCH", "COUNT_TODAY", "BACKLOG", "REASON", "WARNING"]) {
        const v = kvGet(status, k);
        if (v !== "") out(`  表示の状態 ${k}: ${v}`);
    }
    for (const k of ["ORG", "TRACE_FLAG_ID", "LAST_FETCH", "LATE_FROM", "LAST_READ_LINE"]) {
        const v = kvGet(state, k);
        if (v !== "") out(`  取得の記録 ${k}: ${v}`);
    }
    const owners = read(".owners")
        .split("\n")
        .filter((l) => l !== "" && !l.startsWith("CLOSING=")).length;
    out(`  持ち主（起動中の sft）: ${owners}`);
    const auto = kvGet(read(".consent"), "AUTO");
    out(`  自動（ランチャーを開くとき）: ${auto === "" ? "まだ答えていません" : auto}`);
    if (files.exists(`${APEX_DIR}/.index`)) out(`  手元のログ: ${parseIndex(read(".index")).length} 本`);
    if (files.exists(`${APEX_DIR}/latest.md`)) out(`  最新の要約: ${APEX_DIR}/latest.md`);

    const org = await getTargetOrg(box, orgArg);
    if (org === null) {
        box.output.err("[ERROR] 接続先の組織エイリアスを特定できません");
        return 1;
    }
    const shown = kvGet(status, "ORG");
    if (shown !== "" && shown !== org) out(`  表示の状態: 状態不明（別の組織（${shown}）の記録です。接続先は ${org}）`);
    const user = await readOrgUser(box, org);
    if (typeof user === "string") {
        box.output.err(`[ERROR] ユーザーの情報を取得できません（${user}）`);
        return 1;
    }
    const userId = user.userId;
    const mine = kvGet(state, "TRACE_FLAG_ID");
    const q = async (soql: string) =>
        box
            .run("sf", ["data", "query", "--use-tooling-api", "--target-org", org, "--json", "--query", soql])
            .catch(() => null);
    const tf = await q(
        `SELECT Id, LogType, StartDate, ExpirationDate, DebugLevel.DeveloperName FROM TraceFlag WHERE TracedEntityId = '${userId}'`,
    );
    if (tf === null || tf.code !== 0) {
        out(`  このユーザーの TraceFlag: 組織に問い合わせできませんでした（${sfErrName(tf?.stdout ?? "")}）`);
    } else {
        const rows = parseTraceFlags(tf.stdout, box.clock.now().getTime());
        if (rows === null) {
            out("  このユーザーの TraceFlag: 検索の応答の形が正しくありません");
        } else {
            out(`  このユーザーの TraceFlag（組織: ${org}）:`);
            if (rows.length === 0) out("    なし");
            for (const r of rows)
                out(
                    `    ${r.id}  ${r.type}  ${r.state}  期限 ${r.expires}  ${r.level}${r.id === mine ? "  （sft log が作ったもの）" : ""}`,
                );
        }
    }
    const c = await q(`SELECT COUNT(Id) n, SUM(LogLength) s FROM ApexLog WHERE LogUserId = '${userId}'`);
    if (c !== null && c.code === 0) {
        try {
            const rec = (JSON.parse(c.stdout) as { result?: { records?: { n?: unknown; s?: unknown }[] } }).result
                ?.records?.[0];
            if (rec && /^[0-9]+$/.test(String(rec.n)))
                out(`  組織にある自分のログ: ${rec.n} 本・${Math.floor(Number(rec.s ?? 0) / 1024)}KB`);
        } catch {
            // 応答の形が違うときは、この行だけ省く（読み取りのみの表示）
        }
    }
    return 0;
}
