/**
 * sft log start・stop: 自分のユーザーのデバッグログを取り始める（TraceFlag を作る・延ばす）・止める（消す）。
 * start:
 *   1. 接続先・予約名・本番・種類を確認できない組織は止める。自分のユーザー ID と組織 ID。別の環境の取得役などが扱っていれば、
 *      または、ほかの後始末（CLOSING）の最中なら止める。実行中に sft log stop されたら中止し、作った TraceFlag を消す
 *   2. AI への送信の注意を表示して確認（log.start。-y で省く）
 *   3. DebugLevel「sf_tools_log_<level>」を名前で探し、あれば上書き・なければ作る（2 つ以上なら止める）
 *   4. 自分のユーザーの TraceFlag: 手元の .state の TRACE_FLAG_ID で、ほかに有効な USER_DEBUG がなければ、延ばす（開始 = 今・期限 = 今から
 *      --hours 時間）。ほかの有効な USER_DEBUG が 2 つ以上なら止める。1 つなら、表示して確認（log.replace。-y で省く）のあと、期限を
 *      「元の期限」と「今から 2 分後」の早いほうに縮め（消さない）、その 1 秒後（過ぎていれば今）から作る。なければ今から作る
 *   5. 組織を切り替えていたら、前の組織の、自分が作った TraceFlag を消す（消せなければ WARNING）
 *   6. .state（組織・ユーザーが変わったら、取得のしおりを今に・要約のしおりを今の目録の最後に）・.status（collecting・期限）を書く。
 *      組織のログの量を表示し、700MB を超えていれば WARNING
 * stop:
 *   止めた回数（.state の STOP_SEQ）を増やし、合図が古くても PID が生きている取得役には、停止の依頼を残す。
 *   別の環境の取得役が動いていれば、またはほかの後始末の最中なら、何もせずに 1 で終わる（別の環境のプロセスには触れない）。先に持ち主の一覧（.owners）を
 *   後始末の印（CLOSING）だけにし（待っている・準備中の裏の処理が、取り始め直さないように。新しい起動は待つ）、終わったら消す。同じ環境の取得役が生きていれば、停止の依頼
 *   （requests/stop）を書いて、止まるのを最大 90 秒待つ（止まらなければ、TraceFlag を消さずに 1 で終わる）。.state の TRACE_FLAG_ID の TraceFlag を消す
 *   （すでになければ WARNING。消せなければ 1 で、ID は残す）。.status を stopped にし、.claim（自分の環境のもの）を消す。
 *   DebugLevel・手元のログは消さない。途中で 1 で終わったとき（取得役が止まらない・TraceFlag を消せない）は、TRACE_FLAG_ID も .claim も残る
 * 自動の取り始め（sft の起動から）は log-session.ts が、ここの ensureTraceFlag（auto）・recordStart を使う
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { isReservedOrgAlias } from "../shared/branches.ts";
import { getTargetOrg, orgLocalReleaseCheck } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import {
    fmtZ,
    type LogPullDeps,
    note,
    otherHandler,
    parseTime,
    RUNTIME_SELF,
    read,
    stateSet,
    stateSetIf,
} from "./log-pull.ts";
import { ID_RE, indexMark, kvGet, kvSet, parseIndex } from "./log-select.ts";
import { nodeCollectorAlive, parseTraceFlags, readOrgUser } from "./log-status.ts";

/** start・stop が使う部品（取得のロックと、取得役の生死の確認。pidAlive を省くと、取得役はいないとみなす） */
export type LogStartDeps = Pick<LogPullDeps, "lock" | "pidAlive"> & { pid?: number };

const APEX = "logs/apex";
const STATE_F = `${APEX}/.state`;
const STATUS_F = `${APEX}/.status`;
const INDEX_F = `${APEX}/.index`;
const OWNERS_F = `${APEX}/.owners`;
const LOCK_DIR = `${APEX}/.lock`;
const CLAIM_F = `${APEX}/.claim`;
const COLLECTOR_F = `${APEX}/.collector`;
const STOP_REQ_F = `${APEX}/requests/stop`;
/** 取得役が止まるのを待つ上限と、見る間隔（ミリ秒） */
const STOP_WAIT_MS = 90_000;
const STOP_POLL_MS = 500;
/** この秒数、生きている合図がない取得役は、止まったものとみなす（PID の再利用で、待ち続けないため） */
const ORG_LOG_WARN_BYTES = 700 * 1024 * 1024;

/** AI へのログの送信についての注意（start の最初に表示して確認を取る） */
export const NOTICE_TEXT =
    "ログには、レコードの値・SOQL の条件・コールアウトの内容が載ります。ログは AI に読ませる前提で、読ませると AI の提供元に送られます。ダミーデータの組織で使ってください。本番のデータを写した Sandbox（Full・Partial）では、使わないでください。";

const LEVELS = {
    standard:
        "ApexCode=FINE ApexProfiling=INFO Workflow=FINE Database=INFO Validation=INFO Callout=INFO System=DEBUG Visualforce=INFO",
    detail: "ApexCode=FINEST ApexProfiling=FINE Workflow=FINER Database=FINEST Validation=INFO Callout=FINEST System=DEBUG Visualforce=FINE",
} as const;

/** 止める理由と終了コード（自動の取り始めでは、10 = 取らない判断・1 = 失敗） */
export class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

type SfJson = { status?: unknown; name?: unknown; result?: Record<string, unknown> };

/** sf を動かして、終了コードが 0 かと、JSON の応答（読めなければ空）を返す */
export async function sf(box: Toolbox, args: string[]): Promise<{ ok: boolean; json: SfJson }> {
    const r = await box.run("sf", args).catch(() => null);
    let json: SfJson = {};
    try {
        json = JSON.parse(r?.stdout ?? "");
    } catch {
        json = {};
    }
    return { ok: r !== null && r.code === 0, json };
}

/** sf の失敗の応答から、エラーの名前を取り出す（なければ「不明」） */
export const errName = (j: SfJson): string => (typeof j.name === "string" && j.name !== "" ? j.name : "不明");
/** 消そうとしたものが、すでにない */
export const isGone = (name: string): boolean => /NOT_FOUND|ENTITY_IS_DELETED|INVALID_CROSS_REFERENCE_KEY/.test(name);

async function confirm(ask: Ask, name: string, question: string): Promise<void> {
    const a = await ask(name, question);
    if (a === "need") throw new Stop(20, "");
    if (a !== "yes") throw new Stop(1, "中断しました。");
}

/** DebugLevel を探し、上書きするか作る。その ID */
export async function ensureDebugLevel(box: Toolbox, org: string, level: keyof typeof LEVELS): Promise<string> {
    const name = `sf_tools_log_${level}`;
    const base = ["--use-tooling-api", "--target-org", org, "--json"];
    const q = await sf(box, [
        "data",
        "query",
        ...base,
        "--query",
        `SELECT Id FROM DebugLevel WHERE DeveloperName = '${name}'`,
    ]);
    if (!q.ok) throw new Stop(1, `DebugLevel を検索できません（${errName(q.json)}）。`);
    const total = q.json.result?.totalSize;
    let id = "";
    if (total === 0) {
        const c = await sf(box, [
            "data",
            "create",
            "record",
            "--sobject",
            "DebugLevel",
            ...base,
            "--values",
            `DeveloperName=${name} MasterLabel=${name} ${LEVELS[level]}`,
        ]);
        if (!c.ok) throw new Stop(1, `DebugLevel を作れません（${errName(c.json)}）。`);
        id = String(c.json.result?.id ?? "");
    } else if (total === 1) {
        const recs = q.json.result?.records as { Id?: unknown }[] | undefined;
        id = String(recs?.[0]?.Id ?? "");
        if (!ID_RE.test(id)) throw new Stop(1, "DebugLevel の ID の形が正しくありません。");
        const u = await sf(box, [
            "data",
            "update",
            "record",
            "--sobject",
            "DebugLevel",
            "--record-id",
            id,
            ...base,
            "--values",
            LEVELS[level],
        ]);
        if (!u.ok) throw new Stop(1, "DebugLevel を上書きできません。");
    } else {
        throw new Stop(1, `DebugLevel「${name}」が 1 つに決まりません（${String(total ?? "不明")} 件）。`);
    }
    if (!ID_RE.test(id)) throw new Stop(1, "DebugLevel の ID の形が正しくありません。");
    return id;
}

type Flag = { id: string; expires: string; tookOver?: boolean };
/** ログの詳しさの種類（LEVELS のキー） */
export type Level = keyof typeof LEVELS;

/**
 * TraceFlag を延ばすか作る。その ID と期限。
 * auto（sft の起動からの自動の取り始め）: ほかの有効な USER_DEBUG が 1 つなら、SF-TOOLS のもの（DebugLevel が sf_tools_log_*）は
 * 消して引き継ぐ（後から起動したほうを優先する。消せなければ作らない）。それ以外（人・ほかの道具の設定）は、触らずに 10 で止める
 */
export async function ensureTraceFlag(
    box: Toolbox,
    ask: Ask,
    o: {
        org: string;
        userId: string;
        dlId: string;
        hours: number;
        yes: boolean;
        auto?: { ownerPresent: () => boolean };
    },
): Promise<Flag> {
    const base = ["--use-tooling-api", "--target-org", o.org, "--json"];
    const nowMs = box.clock.now().getTime();
    const q = await box
        .run("sf", [
            "data",
            "query",
            ...base,
            "--query",
            `SELECT Id, LogType, StartDate, ExpirationDate, DebugLevel.DeveloperName FROM TraceFlag WHERE TracedEntityId = '${o.userId}'`,
        ])
        .catch(() => null);
    if (q === null || q.code !== 0) throw new Stop(1, "TraceFlag を検索できません。");
    const flags = parseTraceFlags(q.stdout, nowMs);
    if (flags === null) throw new Stop(1, "TraceFlag の検索の応答の形が正しくありません。");
    const mineId = kvGet(read(box, STATE_F), "TRACE_FLAG_ID");
    const mine = ID_RE.test(mineId) && flags.some((f) => f.id === mineId && f.type === "USER_DEBUG");
    const others = flags.filter((f) => f.id !== mineId && f.type === "USER_DEBUG" && f.state === "active");
    const hoursMs = o.hours * 3600_000;

    // a. 自分が作ったもの → 延ばす（ほかに有効な USER_DEBUG があれば、延ばさない。期間が重なって失敗するため）
    if (mine && others.length === 0) {
        const expires = fmtZ(nowMs + hoursMs);
        const u = await sf(box, [
            "data",
            "update",
            "record",
            "--sobject",
            "TraceFlag",
            "--record-id",
            mineId,
            ...base,
            "--values",
            `DebugLevelId=${o.dlId} StartDate=${fmtZ(nowMs)} ExpirationDate=${expires}`,
        ]);
        if (!u.ok) throw new Stop(1, `TraceFlag を延ばせません（${errName(u.json)}）。`);
        return { id: mineId, expires };
    }
    // b. ほかの有効な USER_DEBUG
    let start = fmtZ(nowMs);
    let shrunk = "";
    if (others.length >= 2)
        throw new Stop(1, `このユーザーに、有効な USER_DEBUG の TraceFlag が ${others.length} つあります。`);
    const other = others[0];
    if (other && o.auto) {
        if (other.level !== "sf_tools_log_standard" && other.level !== "sf_tools_log_detail") {
            box.output.err(
                `[WARNING] ほかの USER_DEBUG の TraceFlag（${other.id}・期限 ${other.expires}）があります。sft log start で置き換えられます。`,
            );
            throw new Stop(
                10,
                `SF-TOOLS 以外のログ設定があるため。期限 ${localHm(other.expires)}。置き換えは sft log start`,
            );
        }
        // 準備のあいだに sft が終了していたら、引き継がない（使う人がいないのに、相手の取得を止めないため）
        if (!o.auto.ownerPresent()) throw new Stop(10, "sft が終了したか、sft log stop で止めたため");
        const d = await sf(box, [
            "data",
            "delete",
            "record",
            "--sobject",
            "TraceFlag",
            "--record-id",
            other.id,
            ...base,
        ]);
        if (!d.ok && !isGone(errName(d.json)))
            throw new Stop(1, `別の sft のログ設定を消せないため、引き継げません（${errName(d.json)}）`);
        box.output.err(
            `[WARNING] 別の場所の sft のログ設定（${other.id}・期限 ${other.expires}）を引き継ぎました。あちらの取得は止まります。`,
        );
    } else if (other) {
        const err = (l: string) => box.output.err(l);
        err(
            "[WARNING] このユーザーに、ほかの USER_DEBUG の TraceFlag があります（設定画面などで作られた、このユーザーのログの設定です）。",
        );
        err(`[WARNING]   ID: ${other.id}・期限: ${other.expires}`);
        err("[WARNING]   止めると、期限を「元の期限」と「今から 2 分後」の早いほうに縮めます（消しません）。");
        if (!o.yes) await confirm(ask, "log.replace", "この TraceFlag を止めて、sft log の TraceFlag を作りますか？");
        const otherMs = parseTime(other.expires) ?? nowMs;
        const newMs = Math.min(otherMs, box.clock.now().getTime() + 120_000);
        const newExp = fmtZ(newMs);
        if (newExp !== other.expires) {
            const u = await sf(box, [
                "data",
                "update",
                "record",
                "--sobject",
                "TraceFlag",
                "--record-id",
                other.id,
                ...base,
                "--values",
                `ExpirationDate=${newExp}`,
            ]);
            if (!u.ok)
                throw new Stop(1, "ほかの TraceFlag の期限を縮められません（新しい TraceFlag は作っていません）。");
            shrunk = `${other.id}（元の期限 ${other.expires} → ${newExp}）`;
        }
        start = fmtZ(Math.max(newMs + 1000, box.clock.now().getTime()));
    }
    // c. 作る
    const expires = fmtZ((parseTime(start) as number) + hoursMs);
    const c = await sf(box, [
        "data",
        "create",
        "record",
        "--sobject",
        "TraceFlag",
        ...base,
        "--values",
        `TracedEntityId=${o.userId} LogType=USER_DEBUG DebugLevelId=${o.dlId} StartDate=${start} ExpirationDate=${expires}`,
    ]);
    if (!c.ok) {
        if (shrunk !== "") box.output.err(`[ERROR] 縮めた TraceFlag は、元に戻していません: ${shrunk}`);
        throw new Stop(1, `TraceFlag を作れません（${errName(c.json)}）。`);
    }
    const id = String(c.json.result?.id ?? "");
    if (!ID_RE.test(id)) throw new Stop(1, "作った TraceFlag の ID の形が正しくありません。");
    return { id, expires, tookOver: other !== undefined && o.auto !== undefined };
}

/** ISO 形式の日時を、手元の時刻の HH:MM にする */
export function localHm(iso: string): string {
    const d = new Date(parseTime(iso) ?? 0);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 今日（PC のタイムゾーン）のフォルダにあるログの本数 */
export function countToday(box: Toolbox): number {
    const d = box.clock.now();
    const p = (n: number) => String(n).padStart(2, "0");
    return box.files
        .listDir(`${APEX}/${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`)
        .filter((n) => n.endsWith(".log")).length;
}

function parseOrgOption(args: readonly string[], i: number): string {
    const v = args[i + 1] ?? "";
    if (v === "" || v.startsWith("-")) throw new Stop(1, "-o には、組織のエイリアスを指定してください。");
    return v;
}

async function prepareOrg(box: Toolbox, orgArg: string): Promise<{ org: string; userId: string }> {
    const org = await getTargetOrg(box, orgArg);
    if (org === null) throw new Stop(1, "接続先の組織エイリアスを特定できません。");
    if (isReservedOrgAlias(org)) throw new Stop(1, `${org} は共有環境（予約名）のため、ログを取りません。`);
    const kind = await orgLocalReleaseCheck(box, org);
    if (kind === 1) throw new Stop(1, `${org} は本番組織のため、ログを取りません。`);
    if (kind === 3) throw new Stop(1, `${org} は共有環境（本番・staging・develop）の組織のため、ログを取りません。`);
    if (kind === 2) throw new Stop(1, `${org} の組織の種類を確認できないため、ログを取りません。`);
    const user = await readOrgUser(box, org);
    if (typeof user === "string") throw new Stop(1, `ユーザーの情報を取得できません（${user}）。`);
    const other = otherHandler(box);
    if (other !== null) throw new Stop(1, `${other}。そちらで操作してください（sft log）。`);
    return { org, userId: user.userId };
}

/**
 * TraceFlag を延ばした・作ったあと: 組織を切り替えていたら前の組織の TraceFlag を消し、.state・.status を書き、組織のログの量を表示する。
 * state: 取り始める前の .state
 */
export async function recordStart(
    box: Toolbox,
    deps: LogStartDeps,
    o: { org: string; userId: string; state: string; tf: Flag },
): Promise<void> {
    const { org, userId, state, tf } = o;
    const ctx = { box, deps };
    const prevOrg = kvGet(state, "ORG");
    const prevUser = kvGet(state, "USER_ID");
    const prevTf = kvGet(state, "TRACE_FLAG_ID");
    // 組織を切り替えた: 前の組織の、自分が作った TraceFlag を消す（消せなければ、期限が来れば切れる）
    if (prevOrg !== "" && prevOrg !== org && ID_RE.test(prevTf)) {
        const d = await sf(box, [
            "data",
            "delete",
            "record",
            "--use-tooling-api",
            "--sobject",
            "TraceFlag",
            "--record-id",
            prevTf,
            "--target-org",
            prevOrg,
            "--json",
        ]);
        box.output.err(
            d.ok
                ? `[INFO] 前の組織（${prevOrg}）の TraceFlag（${prevTf}）を消しました。`
                : `[WARNING] 前の組織（${prevOrg}）の TraceFlag（${prevTf}）を消せませんでした（期限が来れば切れます）。`,
        );
    }
    const now = fmtZ(box.clock.now().getTime());
    box.files.makeDir(APEX);
    const updates: Record<string, string> = { ORG: org, USER_ID: userId, TRACE_FLAG_ID: tf.id };
    if (prevOrg !== org || prevUser !== userId || kvGet(state, "LAST_FETCH") === "") {
        const mark = indexMark(parseIndex(read(box, INDEX_F)));
        Object.assign(updates, {
            LAST_FETCH: now,
            LAST_FETCH_ID: "",
            LATE_FROM: "",
            LAST_READ_LINE: String(mark.line),
            LAST_READ_ID: mark.id,
            LAST_READ: "",
            LAST_READ_IDS: "",
        });
    }
    if (!(await stateSet(ctx, STATE_F, updates))) throw new Stop(1, "手元の状態を書けません。");
    await stateSet(ctx, STATUS_F, {
        STATE: "collecting",
        ORG: org,
        EXPIRES: tf.expires,
        EXPIRES_AT: localHm(tf.expires),
        COUNT_TODAY: String(countToday(box)),
        REASON: "",
        WARNING: "",
        TAKEOVER: tf.tookOver ? "1" : "",
    });
    note(box, "INFO", `TraceFlag を作りました（${tf.id}・組織: ${org}・期限: ${tf.expires}）`);

    // 組織のログの量
    const vol = await sf(box, [
        "data",
        "query",
        "--use-tooling-api",
        "--target-org",
        org,
        "--json",
        "--query",
        "SELECT COUNT(Id) n, SUM(LogLength) s FROM ApexLog",
    ]);
    const rec = (vol.json.result?.records as { n?: unknown; s?: unknown }[] | undefined)?.[0];
    const n = Number.isInteger(rec?.n) ? (rec?.n as number) : null;
    const s = Number.isInteger(rec?.s) ? (rec?.s as number) : 0;
    box.output.err(
        `[SUCCESS] デバッグログを取り始めました（組織: ${org}・TraceFlag: ${tf.id}・期限: ${tf.expires}（UTC））。`,
    );
    if (n !== null) box.output.err(`[INFO]   組織のログ: ${n} 本・${Math.floor(s / 1024 / 1024)}MB（上限 1,000MB）`);
    if (s > ORG_LOG_WARN_BYTES)
        box.output.err(
            "[WARNING] 組織のログが 700MB を超えています。1,000MB を超えると、TraceFlag を作れなくなります。",
        );
}

async function start(args: readonly string[], box: Toolbox, deps: LogStartDeps, ask: Ask): Promise<number> {
    let orgArg = "";
    let level: keyof typeof LEVELS = "standard";
    let hours = 2;
    let yes = false;
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        const v = args[i + 1] ?? "";
        if (a === "-o") {
            orgArg = parseOrgOption(args, i);
            i++;
        } else if (a === "--level") {
            if (v !== "standard" && v !== "detail") throw new Stop(1, `--level は standard か detail です: ${v}`);
            level = v;
            i++;
        } else if (a === "--hours") {
            if (!/^[0-9]+$/.test(v) || Number(v) < 1 || Number(v) > 23)
                throw new Stop(1, `--hours は 1〜23 の整数です: ${v}`);
            hours = Number(v);
            i++;
        } else if (a === "-y") yes = true;
        else throw new Stop(1, `不明なオプションです: ${a}`);
    }
    const { org, userId } = await prepareOrg(box, orgArg);
    const stopSeq = () => kvGet(read(box, STATE_F), "STOP_SEQ");
    const seq = stopSeq();
    const stoppedSince = () => stopSeq() !== seq || closingElsewhere(box, deps);
    box.output.err(`[WARNING] ${NOTICE_TEXT}`);
    if (!yes) await confirm(ask, "log.start", `${org} のデバッグログを取り始めますか？`);
    if (stoppedSince()) throw new Stop(1, CLOSING_BUSY); // 後始末が消す TraceFlag を、作らない
    const state = read(box, STATE_F);
    const dlId = await ensureDebugLevel(box, org, level);
    if (stoppedSince()) throw new Stop(1, CLOSING_BUSY);
    const tf = await ensureTraceFlag(box, ask, { org, userId, dlId, hours, yes });
    await recordStart(box, deps, { org, userId, state, tf });
    if (stoppedSince()) {
        // 作っているあいだ（置き換えの確認の入力待ちを含む）に sft log stop された: 作ったものを消す
        const d = await sf(box, [
            "data",
            "delete",
            "record",
            "--use-tooling-api",
            "--sobject",
            "TraceFlag",
            "--record-id",
            tf.id,
            "--target-org",
            org,
            "--json",
        ]);
        if (d.ok || isGone(errName(d.json))) {
            // あとから始まった start の記録は、消さない
            const mine = () => kvGet(read(box, STATE_F), "TRACE_FLAG_ID") === tf.id;
            const none = () => kvGet(read(box, STATE_F), "TRACE_FLAG_ID") === "";
            if (await stateSetIf({ box, deps }, STATE_F, mine, { TRACE_FLAG_ID: "" }))
                await stateSetIf({ box, deps }, STATUS_F, none, {
                    STATE: "stopped",
                    REASON: "sft log stop で止めました",
                });
        } else
            box.output.err(
                `[WARNING] TraceFlag（${tf.id}）を消せませんでした。組織に残っています（期限が来れば切れます）。`,
            );
        throw new Stop(1, "取り始めるあいだに sft log stop されたため、中止しました。");
    }
    return 0;
}

/** 同じ環境の取得役が、生きているか */
function collectorAlive(box: Toolbox, deps: LogStartDeps): boolean {
    const now = Math.floor(box.clock.now().getTime() / 1000);
    return nodeCollectorAlive(read(box, COLLECTOR_F), now, (pid) => deps.pidAlive?.(pid) ?? false);
}

/** ほかの sft の後始末（sft log stop・sft の終了）が実行中か（一覧の CLOSING の PID が生きていて、10 分以内） */
function closingElsewhere(box: Toolbox, deps: LogStartDeps): boolean {
    const m = /^CLOSING=([0-9]+):([0-9]+):/m.exec(read(box, OWNERS_F));
    if (m === null || Number(m[1]) === deps.pid) return false;
    const recent = Math.floor(box.clock.now().getTime() / 1000) - Number(m[2]) <= 600;
    return recent && (deps.pidAlive?.(Number(m[1])) ?? false);
}

const CLOSING_BUSY =
    "ほかの sft log stop（または sft の終了の後始末）が実行中です。終わってから、もう一度実行してください。";

/** 取得役が生きていれば、停止の依頼を書いて、止まる（印が消える）のを待つ。止まらなければ false（依頼は残す） */
async function stopCollector(box: Toolbox, deps: LogStartDeps): Promise<boolean> {
    if (!collectorAlive(box, deps)) {
        // 合図が古くても、PID が生きていれば（スリープからの復帰など）、目覚めたときに止まるように依頼を残す
        const col = read(box, COLLECTOR_F);
        const pid = kvGet(col, "PID");
        if (kvGet(col, "RUNTIME") === RUNTIME_SELF && /^[0-9]+$/.test(pid) && deps.pidAlive?.(Number(pid))) {
            box.files.makeDir(`${APEX}/requests`);
            box.files.writeText(STOP_REQ_F, "");
        }
        return true;
    }
    box.files.makeDir(`${APEX}/requests`);
    box.files.writeText(STOP_REQ_F, "");
    box.output.err("[INFO] 取得役が止まるのを待っています...");
    for (let waited = 0; waited < STOP_WAIT_MS; waited += STOP_POLL_MS) {
        await box.clock.sleep(STOP_POLL_MS);
        if (!collectorAlive(box, deps)) return true;
    }
    return false;
}

async function stop(args: readonly string[], box: Toolbox, deps: LogStartDeps): Promise<number> {
    let orgArg = "";
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "-o") {
            orgArg = parseOrgOption(args, i);
            i++;
        } else throw new Stop(1, `不明なオプションです: ${args[i]}`);
    }
    const other = otherHandler(box);
    if (other !== null) throw new Stop(1, `${other}。そちらで止めてください（sft log stop）。`);
    // 後始末の印（CLOSING）を書いてから止める。待っている・準備中の裏の処理は、自分の印がないので取り始めない。
    // 新しく起動する sft は、後始末が終わるまで登録を待つ
    if (!(await deps.lock.take(LOCK_DIR, 50)))
        throw new Stop(1, `手元の状態のロックを取れませんでした（${LOCK_DIR}）。もう一度実行してください。`);
    const closing = `CLOSING=${deps.pid ?? 0}:${Math.floor(box.clock.now().getTime() / 1000)}:${RUNTIME_SELF}\n`;
    try {
        if (closingElsewhere(box, deps)) throw new Stop(1, CLOSING_BUSY);
        box.files.makeDir(APEX);
        box.files.writeText(OWNERS_F, closing);
        // 止めた回数。実行中の手動の start が、あとから気づけるように
        const state = read(box, STATE_F);
        box.files.writeText(STATE_F, kvSet(state, { STOP_SEQ: String(Number(kvGet(state, "STOP_SEQ")) + 1) }));
    } finally {
        deps.lock.drop(LOCK_DIR);
    }
    try {
        return await finishStop(orgArg, box, deps, () => read(box, OWNERS_F) === closing);
    } finally {
        // 自分の印のときだけ消す（ほかの後始末や、新しい持ち主の行を消さない）
        if (await deps.lock.take(LOCK_DIR, 50)) {
            if (read(box, OWNERS_F) === closing) box.files.removeFile(OWNERS_F);
            deps.lock.drop(LOCK_DIR);
        } else box.output.err("[WARNING] 手元の状態のロックを取れず、持ち主の一覧を残しました。");
    }
}

/** stop の後始末（取得役を止める → TraceFlag を消す → 記録を stopped にする） */
async function finishStop(orgArg: string, box: Toolbox, deps: LogStartDeps, mine: () => boolean): Promise<number> {
    if (!(await stopCollector(box, deps))) {
        // 残った取得役が TraceFlag を延ばし直すおそれがあるので、消さない
        throw new Stop(1, "取得役が止まらないため、TraceFlag は残しました（期限が来れば切れます）。");
    }
    const ctx = { box, deps };
    const state = read(box, STATE_F);
    const tf = kvGet(state, "TRACE_FLAG_ID");
    // 後始末が長引くあいだに、手動の start が新しい TraceFlag を記録していたら、書き換えない
    const own = () => mine() && ["", tf].includes(kvGet(read(box, STATE_F), "TRACE_FLAG_ID"));
    if (ID_RE.test(tf)) {
        let org = orgArg !== "" ? orgArg : kvGet(state, "ORG"); // 消す先は、TraceFlag を作った組織
        if (org === "") org = (await getTargetOrg(box, "")) ?? "";
        if (org === "") throw new Stop(1, "接続先の組織エイリアスを特定できません。");
        const d = await sf(box, [
            "data",
            "delete",
            "record",
            "--use-tooling-api",
            "--sobject",
            "TraceFlag",
            "--record-id",
            tf,
            "--target-org",
            org,
            "--json",
        ]);
        if (d.ok) box.output.err(`[SUCCESS] TraceFlag を消しました（${tf}・組織: ${org}）。`);
        else if (isGone(errName(d.json)))
            box.output.err(`[WARNING] TraceFlag（${tf}）は、すでにありません（${errName(d.json)}）。`);
        else {
            await stateSetIf(ctx, STATUS_F, own, {
                STATE: "error",
                REASON: `TraceFlag を消せませんでした（${errName(d.json)}）`,
            });
            throw new Stop(1, `TraceFlag（${tf}）を消せませんでした（${errName(d.json)}）。期限が来れば切れます。`);
        }
    } else {
        box.output.err("[INFO] sft log が作った TraceFlag はありません。");
    }
    await stateSetIf(ctx, STATE_F, own, { TRACE_FLAG_ID: "" });
    await stateSetIf(ctx, STATUS_F, own, {
        STATE: "stopped",
        EXPIRES: "",
        EXPIRES_AT: "",
        REASON: "sft log stop で止めました",
        BACKLOG: "",
    });
    if (await deps.lock.take(LOCK_DIR, 50)) {
        if (own() && kvGet(read(box, CLAIM_F), "RUNTIME") === RUNTIME_SELF) box.files.removeFile(CLAIM_F);
        deps.lock.drop(LOCK_DIR);
    } else box.output.err("[WARNING] 手元の状態のロックを取れず、名乗り（.claim）を残しました。");
    box.output.err(`[INFO] 手元のログ（${APEX}/）は残しました。`);
    return 0;
}

async function guard(f: () => Promise<number>, box: Toolbox): Promise<number> {
    try {
        return await f();
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}

/** sft log start の本体。例外は guard が、終了コードと画面の出力にする */
export const runLogStart = (args: readonly string[], box: Toolbox, deps: LogStartDeps, ask: Ask) =>
    guard(() => start(args, box, deps, ask), box);
/** sft log stop の本体。例外は guard が、終了コードと画面の出力にする */
export const runLogStop = (args: readonly string[], box: Toolbox, deps: LogStartDeps) =>
    guard(() => stop(args, box, deps), box);
