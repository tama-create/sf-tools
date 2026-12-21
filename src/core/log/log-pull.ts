/**
 * sft log pull: 新しいデバッグログを組織から取り、AI が最初に読む要約（logs/apex/latest.md）を作る。
 * 組織には書き込まない。
 *   1. 接続先（-o > SF_TARGET_ORG > sf org display）。予約名・本番・種類を確認できない組織は止める。自分のユーザー ID と組織 ID
 *   2. 取得役（node。log-collector.ts）が生きていれば、自分では取らず、依頼（requests/pull.<ID>）を置いて、応答（done.<ID>）を最大 90 秒待つ。
 *      取得役が 1 回の依頼で取るのは 1 回分（50 本まで）。下の「最大 4 回」は、自分で取るとき
 *      別の環境が、このプロジェクトのログを扱っていれば止める（.claim の AT が 30 分以内で環境が
 *      node 以外・.collector の記録の環境が node でなく、STARTED が 12 時間以内で HEARTBEAT が 30 分以内。環境の記録がなければ 12 時間以内）
 *   3. しおり（.state）が別の組織・ユーザーのものなら、今から取り直す（LAST_FETCH = 30 分前・要約のしおり = 今の目録の最後）
 *   4. 取得のロック（.fetch.lock。最大 90 秒）を持ち、しおり（LAST_FETCH・LAST_FETCH_ID）から古い順に取る（1 回 50 本・最大 4 回）。
 *      一覧は全ユーザーの見出し（画面・ログに出さない）、本文は自分のログだけを保存する。取りたいログより新しいログがすべて自分のもの
 *      なら -n でまとめて、それ以外は -i で 1 本ずつ。本文は一時フォルダに書かせ、取りたい ID 以外は中を読まずに消す。
 *      追いついたら、遅れて現れたログを拾い直す（今から 30 分前（LATE_FROM があれば早いほう）からしおりまで。200 本ずつ最大 5 回）
 *   5. 保存: logs/apex/<日付>/<時刻>_<ID>_<操作>.log（PC のタイムゾーン）と、目録 logs/apex/.index
 *   6. 要約のロック（.read.lock。最大 90 秒）を持って要約し（log-summarize.ts の writeSummary）、しおりを進める
 *      （--since・ロックが取れないときは進めない）
 * ロックは「PID 環境 時刻」の印のフォルダ（環境は node。別の環境からは、10 分で古いとみなされる）。
 * 古い .state（LAST_READ・LAST_READ_IDS）からの移し替えは、要約（log-summarize.ts の writeSummary）が行う。
 * sf の更新は待たない（待つのは取得役と自動の取り始め）
 *
 * @packageDocumentation
 */
import { isReservedOrgAlias } from "../shared/branches.ts";
import { getTargetOrg, orgLocalReleaseCheck } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { ID_RE, ISO_RE, indexMark, kvGet, kvSet, parseIndex } from "./log-select.ts";
import { nodeCollectorAlive, otherRuntime, readOrgUser } from "./log-status.ts";
import { type LogSummarizeDeps, parseSummaryArgs, writeSummary } from "./log-summarize.ts";

/** pull が使う部品（要約の部品に、ロック・一時フォルダ・フォルダの削除などを足したもの） */
export type LogPullDeps = LogSummarizeDeps & {
    /** 印のフォルダのロック（作れたら自分のもの）。tries 回（0.2 秒ごと）待っても取れなければ false */
    lock: { take: (path: string, tries: number) => Promise<boolean>; drop: (path: string) => void };
    makeTempDir: () => string;
    removeDir: (path: string) => void;
    /** プロセスが生きているか（取得役（node）への依頼に使う）。省くと、取得役に頼まない */
    pidAlive?: (pid: number) => boolean;
};

const APEX = "logs/apex";
const STATE_F = `${APEX}/.state`;
const STATUS_F = `${APEX}/.status`;
const INDEX_F = `${APEX}/.index`;
const COLLECTOR_F = `${APEX}/.collector`;
const CLAIM_F = `${APEX}/.claim`;
const LOCK_DIR = `${APEX}/.lock`;
const FETCH_LOCK = `${APEX}/.fetch.lock`;
const READ_LOCK = `${APEX}/.read.lock`;
const LOG_FILE = "sf-tools/logs/sf-log.log";
/** このプログラムの実行環境の名前（取得役の印に書く。別の環境と区別する） */
export const RUNTIME_SELF = "node";
const LATE_WINDOW = 1800;
const LATE_PAGE = 200;
const LATE_MAX_PAGES = 5;
const LATE_MAX_AGE = 86400;
const FIELDS = "Id, LogUserId, StartTime, Operation, Request, Status, LogLength, DurationMilliseconds";
const BODY_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?\.log$/;

// ---- 日時（lib/apexlog.js の parseTime・fmtZ・time local と同じ） ----

/** `YYYY-MM-DDTHH:MM:SS[.sss](Z|±HHMM|±HH:MM)` を UTC のミリ秒に。形が違えば null */
export function parseTime(s: string): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/.exec(s);
    if (!m) return null;
    const [, y, mo, d, h, mi, se, , tz] = m as unknown as string[];
    let ms = Date.UTC(
        +(y as string),
        +(mo as string) - 1,
        +(d as string),
        +(h as string),
        +(mi as string),
        +(se as string),
    );
    const chk = new Date(ms);
    if (
        chk.getUTCFullYear() !== +(y as string) ||
        chk.getUTCMonth() !== +(mo as string) - 1 ||
        chk.getUTCDate() !== +(d as string)
    ) {
        return null;
    }
    if (tz !== "Z") {
        const t = (tz as string).replace(":", "");
        const sign = t[0] === "-" ? -1 : 1;
        ms -= sign * (Number(t.slice(1, 3)) * 60 + Number(t.slice(3, 5))) * 60_000;
    }
    return ms;
}

/** UTC のミリ秒 → YYYY-MM-DDTHH:MM:SSZ（ミリ秒は切り捨て） */
export function fmtZ(ms: number): string {
    return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** PC のタイムゾーンの日付（YYYYMMDD）と時刻（HHMMSS）。保存するログのフォルダとファイル名 */
export function localParts(ms: number): { date: string; time: string } {
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, "0");
    return {
        date: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`,
        time: `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`,
    };
}

// ---- 一覧 ----

/** ログの一覧の 1 行（ID・自分のものか・開始・長さ・所要時間・操作・状態） */
export type LogRow = { id: string; mine: boolean; start: string; len: number; dur: number; op: string; status: string };

const cell = (v: unknown): string =>
    String(v ?? "")
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\|/g, "｜")
        .trim();

/** sf data query --json の ApexLog の応答を検査して読む（lib/apexlog.js の list と同じ）。形が違えば null（中身は、どこにも出さない） */
export function parseLogList(json: string, userId: string): LogRow[] | null {
    let o: { status?: unknown; result?: { records?: unknown } };
    try {
        o = JSON.parse(json);
    } catch {
        try {
            o = JSON.parse(json.slice(json.indexOf("{"), json.lastIndexOf("}") + 1));
        } catch {
            return null;
        }
    }
    if (o?.status !== 0 || !o.result || !Array.isArray(o.result.records)) return null;
    const me = userId.slice(0, 15);
    const rows: LogRow[] = [];
    for (const r of o.result.records as Record<string, unknown>[]) {
        if (!r || typeof r !== "object") return null;
        if (typeof r.Id !== "string" || !ID_RE.test(r.Id)) return null;
        if (typeof r.LogUserId !== "string" || !ID_RE.test(r.LogUserId)) return null;
        const t = typeof r.StartTime === "string" ? parseTime(r.StartTime) : null;
        if (t === null) return null;
        if (!Number.isInteger(r.LogLength) || (r.LogLength as number) < 0) return null;
        const dur =
            Number.isInteger(r.DurationMilliseconds) && (r.DurationMilliseconds as number) >= 0
                ? (r.DurationMilliseconds as number)
                : 0;
        rows.push({
            id: r.Id,
            mine: r.LogUserId.slice(0, 15) === me,
            start: fmtZ(t),
            len: r.LogLength as number,
            dur,
            op: cell(r.Operation),
            status: cell(r.Status),
        });
    }
    return rows;
}

/** 操作名をファイル名の飾りにする（英数字・_・- 以外を _ に。先頭と末尾の _ を除く。最大 30 文字） */
export function opSlug(op: string): string {
    return op
        .replace(/[^A-Za-z0-9_-]/g, "_")
        .replace(/^_+/, "")
        .replace(/_+$/, "")
        .slice(0, 30);
}

// ---- 取得 ----

type Ctx = { box: Toolbox; deps: LogPullDeps; org: string; userId: string };

/** 取得の記録（LOG_FILE）へ、日時とレベルをつけて 1 行足す。書けなくても止めない */
export function note(box: Toolbox, level: "INFO" | "WARNING", message: string): void {
    const d = box.clock.now();
    const p = (n: number) => String(n).padStart(2, "0");
    const at = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    try {
        box.files.makeDir("sf-tools/logs");
        box.files.appendText(LOG_FILE, `[${at}] [${level}] ${message}\n`);
    } catch {
        // 記録は、書けなくても続ける
    }
}

/** ファイルがあれば読み、なければ空の文字にする */
export const read = (box: Toolbox, path: string): string => (box.files.exists(path) ? box.files.readText(path) : "");

/** ロックの中で when が真のときだけ書く（ほかの実行が書き換えたあとに、古い内容で上書きしないように）。書けたら true */
export async function stateSetIf(
    ctx: { box: Toolbox; deps: Pick<LogPullDeps, "lock"> },
    path: string,
    when: () => boolean,
    updates: Record<string, string>,
): Promise<boolean> {
    if (!(await ctx.deps.lock.take(LOCK_DIR, 50))) {
        ctx.box.output.err(`[WARNING] 手元の状態のロックを取れず、${path} を書けませんでした。`);
        return false;
    }
    try {
        if (!when()) return false;
        ctx.box.files.writeText(path, kvSet(read(ctx.box, path), updates));
        return true;
    } finally {
        ctx.deps.lock.drop(LOCK_DIR);
    }
}

/** .state などを、短いロックの中で書き換える */
export async function stateSet(
    ctx: { box: Toolbox; deps: Pick<LogPullDeps, "lock"> },
    path: string,
    updates: Record<string, string>,
): Promise<boolean> {
    if (!(await ctx.deps.lock.take(LOCK_DIR, 50))) {
        ctx.box.output.err(`[WARNING] 手元の状態のロックを取れませんでした（${LOCK_DIR}）。`);
        return false;
    }
    try {
        ctx.box.files.writeText(path, kvSet(read(ctx.box, path), updates));
        return true;
    } finally {
        ctx.deps.lock.drop(LOCK_DIR);
    }
}

async function query(ctx: Ctx, soql: string): Promise<LogRow[] | string> {
    const r = await ctx.box
        .run("sf", ["data", "query", "--use-tooling-api", "--target-org", ctx.org, "--json", "--query", soql])
        .catch(() => null);
    if (r === null || r.code !== 0) {
        try {
            const n = (JSON.parse(r?.stdout ?? "") as { name?: unknown }).name;
            return typeof n === "string" && n !== "" ? n : "不明";
        } catch {
            return "不明";
        }
    }
    return parseLogList(r.stdout, ctx.userId) ?? "応答の形が正しくありません";
}

async function getLog(ctx: Ctx, args: string[], dir: string): Promise<boolean> {
    const r = await ctx.box
        .run("sf", ["apex", "get", "log", ...args, "-d", dir, "--target-org", ctx.org])
        .catch(() => null);
    return r !== null && r.code === 0;
}

/** 1 本を保存する（同じ名前がすでにあれば、成功として扱う）。目録に同じ ID がなければ足す */
function saveOne(box: Toolbox, src: string, row: LogRow): boolean {
    try {
        const { date, time } = localParts(parseTime(row.start) ?? 0);
        const slug = opSlug(row.op);
        const dir = `${APEX}/${date}`;
        const path = `${dir}/${time}_${row.id}${slug !== "" ? `_${slug}` : ""}.log`;
        box.files.makeDir(dir);
        if (!box.files.exists(path)) box.files.writeText(path, box.files.readText(src));
        if (!read(box, INDEX_F).includes(`\t${row.id}\t`)) {
            box.files.appendText(
                INDEX_F,
                `${[path, row.id, row.start, row.op, row.status, row.len, row.dur].join("\t")}\n`,
            );
        }
        return true;
    } catch {
        return false;
    }
}

/** 1 回の取得。done = 追いついた / more = まだ残りがある / fail = 失敗 */
export async function fetchRound(ctx: Ctx): Promise<"done" | "more" | "fail"> {
    const { box, deps } = ctx;
    const state = read(box, STATE_F);
    let last = kvGet(state, "LAST_FETCH");
    let lastId = kvGet(state, "LAST_FETCH_ID");
    if (!ISO_RE.test(last)) {
        last = fmtZ(box.clock.now().getTime() - 1800_000);
        lastId = "";
    }
    if (!ID_RE.test(lastId)) lastId = "";
    const where =
        lastId !== "" ? `StartTime > ${last} OR (StartTime = ${last} AND Id > '${lastId}')` : `StartTime >= ${last}`;
    const rows = await query(
        ctx,
        `SELECT ${FIELDS} FROM ApexLog WHERE ${where} ORDER BY StartTime ASC, Id ASC LIMIT 51`,
    );
    if (typeof rows === "string") {
        note(box, "INFO", `ApexLog の一覧: 失敗（${rows}）`);
        return "fail";
    }
    const more = rows.length > 50;
    const list = rows.slice(0, 50);
    const first = list.findIndex((r) => r.mine);
    const mineCount = list.filter((r) => r.mine).length;
    const othersAfter = first >= 0 && list.slice(first).some((r) => !r.mine);
    note(box, "INFO", `ApexLog の一覧: ${list.length} 本（自分のログ ${mineCount} 本）${more ? "・残りあり" : ""}`);
    if (list.length === 0) return "done";
    const lastRow = list[list.length - 1] as LogRow;
    if (first < 0) {
        if (!(await stateSet(ctx, STATE_F, { LAST_FETCH: lastRow.start, LAST_FETCH_ID: lastRow.id }))) return "fail";
        return more ? "more" : "done";
    }
    // 本文は、毎回新しい一時フォルダに書かせる（他の人の本文を残さない）
    const tmp = deps.makeTempDir();
    try {
        if (!more && !othersAfter && !(await getLog(ctx, ["-n", String(list.length - first)], tmp))) return "fail";
        if (box.files.listDir(tmp).some((n) => n !== "one" && !BODY_RE.test(n))) {
            note(box, "INFO", "本文の取得: 想定しない名前のファイルがあったため、この回を失敗にします");
            return "fail";
        }
        for (const row of list) {
            if (row.mine) {
                let src = `${tmp}/${row.id}.log`;
                if (!box.files.exists(src)) {
                    // -n で押し出された・1 本ずつ取る場合（-i は ID を指定するので、他の人のログは入らない）
                    const one = `${tmp}/one`;
                    deps.removeDir(one);
                    box.files.makeDir(one);
                    if (!(await getLog(ctx, ["-i", row.id], one))) return "fail";
                    src = `${one}/${row.id}.log`;
                    if (!box.files.exists(src)) {
                        note(box, "INFO", `本文の取得: ${row.id} のファイルがありません`);
                        return "fail";
                    }
                }
                if (!saveOne(box, src, row)) return "fail";
            }
            if (!(await stateSet(ctx, STATE_F, { LAST_FETCH: row.start, LAST_FETCH_ID: row.id }))) return "fail";
        }
    } finally {
        deps.removeDir(tmp);
    }
    return more ? "more" : "done";
}

/**
 * 遅れて現れたログの拾い直し（doc/design/sf-log-design.md 8.3）。通常の取得が追いついた回に 1 回。しおりは動かさない。
 * 戻り値: 知らせること（空なら、なし）。失敗しても、その回の取得は成功として扱う
 */
export async function lateRecheck(ctx: Ctx): Promise<string> {
    const { box, deps } = ctx;
    const state = read(box, STATE_F);
    const last = kvGet(state, "LAST_FETCH");
    if (!ISO_RE.test(last)) return "";
    const nowMs = box.clock.now().getTime();
    let lower = fmtZ(nowMs - LATE_WINDOW * 1000);
    let lf = kvGet(state, "LATE_FROM");
    let warn = "";
    if (lf !== "" && !ISO_RE.test(lf)) {
        await stateSet(ctx, STATE_F, { LATE_FROM: "" });
        lf = "";
    }
    if (lf !== "" && (parseTime(lf) as number) < nowMs - LATE_MAX_AGE * 1000) {
        await stateSet(ctx, STATE_F, { LATE_FROM: "" });
        warn = `遅れて現れたログの拾い直しの失敗が 24 時間続いたため、${lf}（UTC）からの分の拾い直しをやめました`;
        note(box, "WARNING", `拾い直し: ${warn}`);
        lf = "";
    }
    if (lf === "" && last < lower) return warn; // しおりが 30 分より古い（範囲が空）
    if (lf !== "" && lf < lower) lower = lf;
    if (lower > last) {
        await stateSet(ctx, STATE_F, { LATE_FROM: "" });
        return warn;
    }
    let before: LogRow | null = null;
    let seen = 0;
    let got = 0;
    let failed = false;
    let full = false;
    const join = (a: string, b: string) => (a !== "" ? `${a}。${b}` : b);
    const tmp = deps.makeTempDir();
    try {
        for (let page = 1; page <= LATE_MAX_PAGES && !failed; page++) {
            let where = `LogUserId = '${ctx.userId}' AND StartTime >= ${lower} AND StartTime <= ${last}`;
            if (before)
                where += ` AND (StartTime < ${before.start} OR (StartTime = ${before.start} AND Id < '${before.id}'))`;
            const rows = await query(
                ctx,
                `SELECT ${FIELDS} FROM ApexLog WHERE ${where} ORDER BY StartTime DESC, Id DESC LIMIT ${LATE_PAGE}`,
            );
            if (typeof rows === "string") {
                note(box, "WARNING", `拾い直し: 一覧の失敗（${rows}）`);
                failed = true;
                break;
            }
            for (const row of rows) {
                before = row;
                if (!row.mine) continue; // 念のため（検索は自分のログだけ）
                seen++;
                if (read(box, INDEX_F).includes(`\t${row.id}\t`)) continue;
                const one = `${tmp}/one`;
                deps.removeDir(one);
                box.files.makeDir(one);
                const src = `${one}/${row.id}.log`;
                if (!(await getLog(ctx, ["-i", row.id], one)) || !box.files.exists(src)) {
                    note(box, "WARNING", `拾い直し: ${row.id} を取れませんでした`);
                    failed = true;
                    break;
                }
                if (!saveOne(box, src, row)) {
                    failed = true;
                    break;
                }
                got++;
            }
            if (rows.length < LATE_PAGE) break;
            if (page === LATE_MAX_PAGES) full = true;
        }
    } finally {
        deps.removeDir(tmp);
    }
    note(box, "INFO", `拾い直し: 自分のログ ${seen} 本を見て、${got} 本を拾い直しました（${lower}〜${last}。UTC）`);
    if (failed) {
        // その回の下限を残す（範囲の下限は毎回進むため、残さないと、失敗したログが次の回には範囲の外に出ることがある）
        await stateSet(ctx, STATE_F, { LATE_FROM: lower });
        warn = join(warn, `遅れて現れたログの拾い直しに失敗しました（次の回に、${lower}（UTC）からやり直します）`);
        note(box, "WARNING", `拾い直し: ${warn}`);
        return warn;
    }
    await stateSet(ctx, STATE_F, { LATE_FROM: "" });
    if (full) {
        warn = join(
            warn,
            `拾い直しの範囲に自分のログが ${LATE_PAGE * LATE_MAX_PAGES} 本を超えてあったため、${lower}〜${before?.start ?? ""}（UTC）に始まったログの一部は、拾い直していないかもしれません`,
        );
        note(box, "WARNING", `拾い直し: ${warn}`);
    }
    return warn;
}

/** 別の環境や別の取得役が、このプロジェクトのログを扱っているか。扱っていれば、その説明 */
export function otherHandler(box: Toolbox): string | null {
    const now = Math.floor(box.clock.now().getTime() / 1000);
    // 同じ環境の取得役は、PID で生死を確かめて扱う（pull は頼む・stop は止める）ので、拒まない
    const other = otherRuntime(read(box, COLLECTOR_F), read(box, CLAIM_F), now);
    if (other === null) return null;
    return other.src === "claim"
        ? `別の環境（${other.rt || "不明"}）が、このプロジェクトのログを扱っています`
        : `取得役（${other.rt || "別の環境"}）が動いています`;
}

const REQ_DIR = `${APEX}/requests`;
const PULL_WAIT = 90;

/** 生きている取得役（node）の PID と組織。いなければ null */
function liveNodeCollector(box: Toolbox, deps: LogPullDeps): { pid: string; org: string } | null {
    const col = read(box, COLLECTOR_F);
    const now = Math.floor(box.clock.now().getTime() / 1000);
    if (!nodeCollectorAlive(col, now, (pid) => deps.pidAlive?.(pid) ?? false)) return null;
    return { pid: kvGet(col, "PID"), org: kvGet(col, "ORG") };
}

/** 取得役に取得を頼み、自分の ID の応答を最大 90 秒待つ（依頼は ID つきのファイル）。ok / error / timeout */
export async function requestCollector(
    box: Toolbox,
    deps: LogPullDeps,
    pid: string,
): Promise<"ok" | "error" | "timeout"> {
    const at = Math.floor(box.clock.now().getTime() / 1000);
    const id = `${at}_${Math.floor(Math.random() * 1_000_000)}_${pid}`;
    box.files.makeDir(REQ_DIR);
    box.files.writeText(`${REQ_DIR}/pull.${id}`, `AT=${at}\n`);
    for (let i = 0; i < PULL_WAIT; i++) {
        const done = `${REQ_DIR}/done.${id}`;
        if (box.files.exists(done)) {
            const res = kvGet(read(box, done), "RESULT");
            box.files.removeFile(done);
            return res === "ok" ? "ok" : "error";
        }
        if (!deps.pidAlive?.(Number(pid))) break;
        await box.clock.sleep(1000);
    }
    box.files.removeFile(`${REQ_DIR}/pull.${id}`);
    return "timeout";
}

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

async function pull(args: readonly string[], box: Toolbox, deps: LogPullDeps): Promise<number> {
    let orgArg = "";
    const rest: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        if (a === "-o") {
            const v = args[i + 1] ?? "";
            if (v === "" || v.startsWith("-")) throw new Stop(1, "-o には、組織のエイリアスを指定してください。");
            orgArg = v;
            i++;
        } else rest.push(a);
    }
    const parsed = parseSummaryArgs(rest);
    if (typeof parsed === "string") throw new Stop(1, parsed);
    const org = await getTargetOrg(box, orgArg);
    if (org === null) throw new Stop(1, "接続先の組織エイリアスを特定できません。");
    if (isReservedOrgAlias(org)) throw new Stop(1, `${org} は共有環境（予約名）のため、ログを取りません。`);
    const kind = await orgLocalReleaseCheck(box, org);
    if (kind === 1) throw new Stop(1, `${org} は本番組織のため、ログを取りません。`);
    if (kind === 3) throw new Stop(1, `${org} は共有環境（本番・staging・develop）の組織のため、ログを取りません。`);
    if (kind === 2) throw new Stop(1, `${org} の組織の種類を確認できないため、ログを取りません。`);
    const user = await readOrgUser(box, org);
    if (typeof user === "string") throw new Stop(1, `ユーザーの情報を取得できません（${user}）。`);
    const collector = liveNodeCollector(box, deps);
    const other = collector === null ? otherHandler(box) : null;
    if (other !== null) throw new Stop(1, `${other}。そちらで pull してください（sft log pull）。`);
    const ctx: Ctx = { box, deps, org, userId: user.userId };
    box.files.makeDir(APEX);
    // 取得役の組織が違うなら、しおりを書き換える前に止める（止めたあとに、しおりだけ別の組織になるのを防ぐ）
    if (collector !== null && collector.org !== org)
        throw new Stop(1, `取得役が、別の組織（${collector.org}）で動いています（PID ${collector.pid}）。`);

    // しおりが別の組織・ユーザーのものなら、今から取り直す（別の組織の時刻・ID を使わない）
    const state = read(box, STATE_F);
    if (kvGet(state, "ORG") !== org || kvGet(state, "USER_ID") !== user.userId) {
        const mark = indexMark(parseIndex(read(box, INDEX_F)));
        const ok = await stateSet(ctx, STATE_F, {
            ORG: org,
            USER_ID: user.userId,
            LAST_FETCH: fmtZ(box.clock.now().getTime() - 1800_000),
            LAST_FETCH_ID: "",
            LATE_FROM: "",
            LAST_READ_LINE: String(mark.line),
            LAST_READ_ID: mark.id,
            LAST_READ: "",
            LAST_READ_IDS: "",
        });
        if (!ok) throw new Stop(1, "手元の状態を書けません。");
    }

    const notes: string[] = [];
    if (collector !== null) {
        // 取得役が生きている → 自分では取らず、取得役に頼む（組織から取って、しおりを書くのは取得役だけ）
        const res = await requestCollector(box, deps, collector.pid);
        const status = read(box, STATUS_F);
        if (res === "ok") {
            notes.push(`取得役: 動作中（最後の取得 ${kvGet(status, "LAST_FETCH")}）`);
            const late = kvGet(status, "LATE_WARNING");
            if (late !== "") notes.push(late);
        } else if (res === "error") {
            notes.push(`取得役: 直前の取得に失敗しています（${LOG_FILE} を参照）。手元にある分で要約しました`);
        } else {
            box.output.err(
                `[WARNING] 取得役の取り込みが、${PULL_WAIT} 秒で終わりませんでした。手元にある分で要約します。`,
            );
            notes.push(
                `取り込みが終わっていません（残り約 ${kvGet(status, "BACKLOG")} 本）。手元にある分で要約しました。少し待って、もう一度 pull してください`,
            );
        }
    } else {
        await fetchDirect(ctx, notes);
    }
    return summarize(box, deps, parsed, notes);
}

/** 取得役がいない: 自分で取る（取得のロックを持つ。最大 90 秒待つ） */
async function fetchDirect(ctx: Ctx, notes: string[]): Promise<void> {
    const { deps } = ctx;
    if (!(await deps.lock.take(FETCH_LOCK, 450)))
        throw new Stop(1, `取得のロックを取れませんでした（${FETCH_LOCK}。ほかの取得が終わりません）。`);
    let result: "done" | "more" | "fail" = "done";
    try {
        for (let round = 1; round <= 4; round++) {
            result = await fetchRound(ctx);
            if (result !== "more") break;
        }
        if (result === "done") {
            const late = await lateRecheck(ctx); // 追いついたときだけ（200 本の上限で止まったら、次の回に回す）
            if (late !== "") notes.push(late);
        }
    } finally {
        deps.lock.drop(FETCH_LOCK);
    }
    if (result === "fail") throw new Stop(1, `ログを取得できませんでした（${LOG_FILE} を参照）。`);
    if (result === "more")
        notes.push(
            "取り込みの残りがあります（200 本を超えました）。もう一度 sft log pull を実行すると、続きを取ります。",
        );
    notes.push("取得役: 動いていません（この pull が、組織から直接取りました）");
}

async function summarize(
    box: Toolbox,
    deps: LogPullDeps,
    parsed: { max: number; since: number | null },
    notes: string[],
): Promise<number> {
    const now = read(box, STATE_F);
    if (kvGet(now, "TRACE_FLAG_ID") === "") {
        const status = read(box, STATUS_F);
        const reason = kvGet(status, "STATE") === "stopped" ? kvGet(status, "REASON") : "";
        notes.push(
            `sft log の TraceFlag がありません（新しいログは出ません${reason !== "" ? `。理由: ${reason}` : ""}）。人に sft の起動か sft log start を頼んでください`,
        );
    }
    const exp = kvGet(read(box, STATUS_F), "EXPIRES");
    if (exp !== "") notes.push(`TraceFlag の期限: ${exp}（UTC）`);

    // 要約のロックを持ってから、しおりを読む（同時に動く pull が、先にしおりを進めることがあるため）
    const held = await deps.lock.take(READ_LOCK, 450);
    if (!held) {
        box.output.err(
            `[WARNING] 要約のロックを取れませんでした（${READ_LOCK}）。しおりを読まず・進めずに要約します。`,
        );
        notes.push(
            `要約のロックを取れませんでした（ほかの pull が動いています）。しおりを進めずに、直近 ${parsed.since ?? 30} 分に始まったログで要約しました`,
        );
    }
    try {
        return await writeSummary(box, deps, {
            max: parsed.max,
            since: held ? parsed.since : (parsed.since ?? 30),
            notes,
            advance: held,
            writeState: (u) => stateSet({ box, deps }, STATE_F, u),
        });
    } finally {
        if (held) deps.lock.drop(READ_LOCK);
    }
}

/** sft log pull の本体。新しいログを取って、要約（latest.md）を作る。終了コードを返す */
export async function runLogPull(args: readonly string[], box: Toolbox, deps: LogPullDeps): Promise<number> {
    try {
        return await pull(args, box, deps);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
