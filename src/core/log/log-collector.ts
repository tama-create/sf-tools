/**
 * 取得役: ランチャーが開いているあいだ、同じプロセスの中で、デバッグログを組織から取り続ける（architecture.md 6.3。別のプロセスを起こさない）。
 *   1. 印（logs/apex/.collector: PID・STARTED・ORG・RUNTIME=node・HEARTBEAT）と名乗り（.claim）を、手元の状態のロックの中で書く。
 *      別の環境が扱っていれば・node の取得役が生きていれば（組織が違っても）、動かない
 *   2. 5 秒ごとに目を覚まし、次を繰り返す（collectorStep）:
 *      a. 生きている合図（30 秒ごとに HEARTBEAT・.claim の AT）
 *      b. 止まる: 停止の依頼（requests/stop）・印の入れ替わり（PID が自分でない）・.state の組織の入れ替わり・12 時間
 *      c. 取得（間隔（SF_LOG_INTERVAL。既定 180 秒）が来た・pull の依頼（requests/pull.<ID>）がある・前回の取り残しがある）:
 *         取得のロック（.fetch.lock）を 1 回だけ試し、取れたら 1 回の取得（log-pull.ts の fetchRound）。追いついたら拾い直し。
 *         取得の前に集めた依頼に、done.<ID>（RESULT=ok / error）で応える。失敗は、間隔を倍に（最大 600 秒）
 *      d. 自分の TraceFlag が、まだ自分のものか（なくなった・別の SF-TOOLS の有効な TraceFlag に引き継がれた）を確かめ、
 *         残りが 60 分未満なら、今から 2 時間に延ばす
 *      e. 5 分より古い依頼・応答（AT で判断）を消す
 *   3. 止まるときは、自分の印と、自分の環境の名乗りを消す（あとから登録した生きている起動の名乗りは残す。TraceFlag は消さない。
 *      消すのは、ランチャーの終わり（leave））。停止の依頼・12 時間・思わぬ失敗で止まるときは、状態を stopped にする
 * sf の更新（sft update-cli）が動いているあいだは、取らずに次に回す（sf の入れ替えの途中に、sf を呼ばない）。
 * 持ち主の一覧（.owners）の見張りはしない（sft と同じプロセスの中で動き、sft が終われば一緒に終わる。持ち主の出入りは log-session.ts）
 *
 * @packageDocumentation
 */

import type { Toolbox } from "../shared/toolbox.ts";
import {
    fetchRound,
    fmtZ,
    type LogPullDeps,
    lateRecheck,
    note,
    parseTime,
    RUNTIME_SELF,
    read,
    stateSet,
    stateSetIf,
} from "./log-pull.ts";
import { ID_RE, ISO_RE, kvGet, kvSet } from "./log-select.ts";
import { countToday } from "./log-start.ts";
import { nodeCollectorAlive, otherRuntime, parseTraceFlags } from "./log-status.ts";

/** 取得役が使う部品（pull の部品に、プロセスの ID と生死の確認・sf の更新中かの確認を足したもの） */
export type CollectorDeps = LogPullDeps & {
    pid: number;
    pidAlive: (pid: number) => boolean;
    /** sf の更新（sft update-cli。~/.sf-tools-upgrade.lock の PID が生きている）が動いているか。省くと、動いていないとみなす */
    upgradeRunning?: () => boolean;
};

const APEX = "logs/apex";
const STATE_F = `${APEX}/.state`;
const STATUS_F = `${APEX}/.status`;
const COLLECTOR_F = `${APEX}/.collector`;
const CLAIM_F = `${APEX}/.claim`;
const LOCK_DIR = `${APEX}/.lock`;
const FETCH_LOCK = `${APEX}/.fetch.lock`;
/** 取得役への依頼（pull.<ID>）と応答（done.<ID>）を置くフォルダ */
export const REQ_DIR = `${APEX}/requests`;
const MAX_RUN = 43200;
const HB_EVERY = 30;
/** 取得役が動く間隔（ミリ秒） */
export const TICK_MS = 5000;
const REQ_ID_RE = /^[0-9]+_[0-9]+_[0-9]+$/;

/** 動いている取得役の状態（道具の箱・部品・組織・ユーザー・間隔・開始と次の時刻など） */
export type Collector = {
    box: Toolbox;
    deps: CollectorDeps;
    org: string;
    userId: string;
    interval: number;
    started: number;
    next: number;
    backoff: number;
    hbLast: number;
    /** 止まった理由（止まったら入る） */
    quit: string;
};

const nowSec = (box: Toolbox) => Math.floor(box.clock.now().getTime() / 1000);
const isSftoolsLevel = (dl: string) => dl === "sf_tools_log_standard" || dl === "sf_tools_log_detail";

/** 取得の間隔（秒）。SF_LOG_INTERVAL（10〜3600 の整数）。それ以外は 180 */
export function collectInterval(box: Toolbox): number {
    const v = box.env("SF_LOG_INTERVAL") ?? "";
    return /^[0-9]+$/.test(v) && Number(v) >= 10 && Number(v) <= 3600 ? Number(v) : 180;
}

/**
 * 取得役として名乗る。戻り値: 動かす取得役 / 動かない理由（文字列）
 * .state に組織・ユーザーがなければ、動かない
 */
export async function claimCollector(
    box: Toolbox,
    deps: CollectorDeps,
    wanted: () => boolean = () => true,
): Promise<Collector | string> {
    const state = read(box, STATE_F);
    const org = kvGet(state, "ORG");
    const userId = kvGet(state, "USER_ID");
    if (org === "" || !ID_RE.test(userId)) return ".state に組織・ユーザーがありません";
    if (!(await deps.lock.take(LOCK_DIR, 50))) return `手元の状態のロックを取れませんでした（${LOCK_DIR}）`;
    const started = nowSec(box);
    try {
        if (!wanted()) return "sft log stop で止めたため";
        const claim = read(box, CLAIM_F);
        const col = read(box, COLLECTOR_F);
        // 別の環境の判定は、ほかのコマンドと同じ決まり（起動から 12 時間を過ぎた記録は、扱っていない）
        const other = otherRuntime(col, claim, started);
        if (other !== null) return `別の環境（${other.rt || "不明"}）が、このプロジェクトのログを扱っています`;
        const pid = kvGet(col, "PID");
        if (Number(pid) !== deps.pid && nodeCollectorAlive(col, started, deps.pidAlive))
            return `取得役が、すでに動いています（PID ${pid}・組織 ${kvGet(col, "ORG")}）`;
        box.files.makeDir(REQ_DIR);
        box.files.removeFile(`${REQ_DIR}/stop`);
        box.files.writeText(
            COLLECTOR_F,
            kvSet("", {
                PID: String(deps.pid),
                STARTED: String(started),
                ORG: org,
                RUNTIME: RUNTIME_SELF,
                HEARTBEAT: String(started),
            }),
        );
        box.files.writeText(CLAIM_F, kvSet(claim, { RUNTIME: RUNTIME_SELF, AT: String(started) }));
    } finally {
        deps.lock.drop(LOCK_DIR);
    }
    const interval = collectInterval(box);
    await stateSet({ box, deps }, STATUS_F, { STATE: "collecting", ORG: org, REASON: "", WARNING: "" });
    note(box, "INFO", `取得役: 起動しました（PID ${deps.pid}・組織 ${org}・間隔 ${interval} 秒）`);
    return { box, deps, org, userId, interval, started, next: 0, backoff: interval, hbLast: started, quit: "" };
}

/** 生きている合図（30 秒ごと）。印が自分のものでなければ、書かない（後始末で消えた印を作り直さない） */
async function heartbeat(c: Collector): Promise<void> {
    const now = nowSec(c.box);
    if (now - c.hbLast < HB_EVERY) return;
    if (!(await c.deps.lock.take(LOCK_DIR, 5))) return;
    try {
        const col = read(c.box, COLLECTOR_F);
        if (kvGet(col, "PID") === String(c.deps.pid)) {
            c.box.files.writeText(COLLECTOR_F, kvSet(col, { HEARTBEAT: String(now) }));
            const claim = read(c.box, CLAIM_F);
            if (kvGet(claim, "RUNTIME") === RUNTIME_SELF)
                c.box.files.writeText(CLAIM_F, kvSet(claim, { AT: String(now) }));
        }
    } finally {
        c.deps.lock.drop(LOCK_DIR);
    }
    c.hbLast = now;
}

const STOPPED = "停止の依頼で止まります";

/** 止まるべきか。止まるべきなら理由 */
function shouldQuit(c: Collector): string {
    if (c.box.files.exists(`${REQ_DIR}/stop`)) {
        c.box.files.removeFile(`${REQ_DIR}/stop`);
        return STOPPED;
    }
    if (kvGet(read(c.box, COLLECTOR_F), "PID") !== String(c.deps.pid)) return "印が入れ替わったため止まります";
    const org = kvGet(read(c.box, STATE_F), "ORG"); // 別の sft が、別の組織で取り始めた（あちらの取得役に譲る）
    if (org !== "" && org !== c.org) return `組織が ${org} に切り替わったため止まります`;
    if (nowSec(c.box) - c.started >= MAX_RUN) return "12 時間で止まりました。sft をやり直すと再開します";
    return "";
}

/** 今 届いている pull の依頼の ID。ID の形でない依頼は、ここで消す */
export function pullRequestIds(box: Toolbox): string[] {
    const ids: string[] = [];
    for (const name of box.files.listDir(REQ_DIR)) {
        if (!name.startsWith("pull.")) continue;
        const id = name.slice(5);
        if (REQ_ID_RE.test(id)) ids.push(id);
        else box.files.removeFile(`${REQ_DIR}/${name}`);
    }
    return ids.sort();
}

/** pull の依頼に応える。待つのをやめて消された依頼には、応えない */
function respondPulls(box: Toolbox, result: "ok" | "error", ids: readonly string[]): void {
    const at = String(nowSec(box));
    for (const id of ids) {
        if (!box.files.exists(`${REQ_DIR}/pull.${id}`)) continue;
        box.files.writeText(`${REQ_DIR}/done.${id}`, kvSet("", { RESULT: result, AT: at }));
        box.files.removeFile(`${REQ_DIR}/pull.${id}`);
    }
}

/** 5 分より古い依頼・応答を消す（pull が待つのをやめたあとの残り）。AT のないものも消す */
function pruneRequests(box: Toolbox): void {
    const now = nowSec(box);
    for (const name of box.files.listDir(REQ_DIR)) {
        if (!/^(pull|done)\./.test(name)) continue;
        const at = kvGet(read(box, `${REQ_DIR}/${name}`), "AT");
        if (!/^[0-9]+$/.test(at) || now - Number(at) > 300) box.files.removeFile(`${REQ_DIR}/${name}`);
    }
}

async function tfQuery(c: Collector) {
    const r = await c.box
        .run("sf", [
            "data",
            "query",
            "--use-tooling-api",
            "--target-org",
            c.org,
            "--json",
            "--query",
            `SELECT Id, LogType, StartDate, ExpirationDate, DebugLevel.DeveloperName FROM TraceFlag WHERE TracedEntityId = '${c.userId}'`,
        ])
        .catch(() => null);
    if (r === null || r.code !== 0) return null;
    return parseTraceFlags(r.stdout, c.box.clock.now().getTime());
}

/**
 * 自分の TraceFlag が、まだ自分のものかを確かめる（取得の回ごと）。
 * ok = 有効（または期限が切れただけ。延長で、また有効になる）・問い合わせの失敗 / gone = なくなった（作り直さない）/
 * yielded = 別の SF-TOOLS の有効な TraceFlag に引き継がれた（止まる）
 */
export async function checkFlag(c: Collector): Promise<"ok" | "gone" | "yielded"> {
    const state = read(c.box, STATE_F);
    const tf = kvGet(state, "TRACE_FLAG_ID");
    if (!ID_RE.test(tf) || kvGet(state, "ORG") !== c.org) return "ok";
    const rows = await tfQuery(c);
    if (rows === null) return "ok";
    const mine = rows.find((r) => r.id === tf && r.type === "USER_DEBUG");
    if (mine?.state === "active") return "ok";
    const other = rows.find(
        (r) => r.id !== tf && r.type === "USER_DEBUG" && r.state === "active" && isSftoolsLevel(r.level),
    );
    if (other) {
        await yieldTo(c, tf, other.id);
        return "yielded";
    }
    if (mine) return "ok";
    await stateSet(c, STATUS_F, {
        WARNING: "自分の TraceFlag が消えた・置き換わったため、新しいログは出ません（sft の起動で取り直せます）",
    });
    return "gone";
}

/** 別の場所の sft に引き継がれたので、取得をやめる。組織には書き込まない（相手の TraceFlag に触れない） */
async function yieldTo(c: Collector, tf: string, other: string): Promise<void> {
    if (!(await c.deps.lock.take(LOCK_DIR, 50))) return;
    try {
        const state = read(c.box, STATE_F);
        if (kvGet(state, "TRACE_FLAG_ID") !== tf || kvGet(state, "ORG") !== c.org) return;
        if (kvGet(read(c.box, COLLECTOR_F), "PID") !== String(c.deps.pid)) return;
        c.box.files.writeText(STATE_F, kvSet(state, { TRACE_FLAG_ID: "" }));
        c.box.files.writeText(
            STATUS_F,
            kvSet(read(c.box, STATUS_F), {
                STATE: "stopped",
                EXPIRES: "",
                EXPIRES_AT: "",
                BACKLOG: "",
                WARNING: "",
                TAKEOVER: "",
                REASON: "別の場所の sft に引き継がれたため",
            }),
        );
    } finally {
        c.deps.lock.drop(LOCK_DIR);
    }
    c.quit = `別の場所の sft（TraceFlag ${other}）に引き継がれたため、止まります`;
}

/** 自分の TraceFlag を、今から 2 時間に延ばす。延ばす前に、ID・種類を確かめる（人が置き換えたものを延ばさない） */
export async function extendFlag(c: Collector): Promise<boolean> {
    const tf = kvGet(read(c.box, STATE_F), "TRACE_FLAG_ID");
    if (!ID_RE.test(tf)) {
        await stateSet(c, STATUS_F, { WARNING: "TraceFlag がないため、延ばせません" });
        return false;
    }
    const rows = await tfQuery(c);
    if (rows === null) return false;
    if (!rows.some((r) => r.id === tf && r.type === "USER_DEBUG")) {
        await stateSet(c, STATUS_F, { WARNING: "自分の TraceFlag が消えた・置き換わったため、延ばせません" });
        return false;
    }
    const quit = shouldQuit(c); // 書き込む直前にも確かめる（消された TraceFlag を延ばし直さない）
    if (quit !== "") {
        c.quit = quit;
        return false;
    }
    const nowMs = c.box.clock.now().getTime();
    const exp = fmtZ(nowMs + 7200_000);
    const r = await c.box
        .run("sf", [
            "data",
            "update",
            "record",
            "--use-tooling-api",
            "--sobject",
            "TraceFlag",
            "--record-id",
            tf,
            "--target-org",
            c.org,
            "--json",
            "--values",
            `StartDate=${fmtZ(nowMs)} ExpirationDate=${exp}`,
        ])
        .catch(() => null);
    if (r === null || r.code !== 0) return false;
    const d = new Date(nowMs + 7200_000);
    const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    await stateSet(c, STATUS_F, { EXPIRES: exp, EXPIRES_AT: hm, WARNING: "" });
    note(c.box, "INFO", `取得役: TraceFlag を延ばしました（期限 ${exp}）`);
    return true;
}

const hhmm = (box: Toolbox) => {
    const d = box.clock.now();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** 取得役の 1 回分（待たない）。止まるときは c.quit に理由が入る */
export async function collectorStep(c: Collector): Promise<void> {
    const { box, deps } = c;
    await heartbeat(c);
    c.quit = shouldQuit(c);
    if (c.quit !== "") return;
    const now = nowSec(box);
    const pulls = pullRequestIds(box); // 取得の前に集める（取得の最中に届いた依頼は、次の取得のあとで応える）
    if ((now >= c.next || pulls.length > 0) && !(deps.upgradeRunning?.() ?? false)) {
        if (await deps.lock.take(FETCH_LOCK, 1)) {
            let rc: "done" | "more" | "fail" = "fail";
            let late = "";
            try {
                rc = await fetchRound({ box, deps, org: c.org, userId: c.userId });
                if (rc === "done") late = await lateRecheck({ box, deps, org: c.org, userId: c.userId });
            } finally {
                deps.lock.drop(FETCH_LOCK);
            }
            const cnt = String(countToday(box));
            if (rc === "done") {
                respondPulls(box, "ok", pulls);
                c.backoff = c.interval;
                c.next = nowSec(box) + c.interval;
                await stateSet(c, STATUS_F, {
                    STATE: "collecting",
                    LAST_FETCH: hhmm(box),
                    COUNT_TODAY: cnt,
                    BACKLOG: "0",
                    WARNING: late,
                    LATE_WARNING: late,
                });
            } else if (rc === "more") {
                c.next = 0; // 取り残しがある: 次の回にすぐ続きを取る（依頼には、追いついてから応える）
                await stateSet(c, STATUS_F, { LAST_FETCH: hhmm(box), COUNT_TODAY: cnt, BACKLOG: "50 本以上" });
            } else {
                respondPulls(box, "error", pulls);
                c.backoff = Math.min(c.backoff * 2, 600);
                c.next = nowSec(box) + c.backoff;
                await stateSet(c, STATUS_F, { WARNING: `取得に失敗しました（${c.backoff} 秒後にやり直します）` });
            }
            // 自分の TraceFlag の確認（取得のあと。引き継がれる前のログは、取り終えている）と、残りが 60 分未満なら延長
            if ((await checkFlag(c)) === "ok" && c.quit === "") {
                const exp = kvGet(read(box, STATUS_F), "EXPIRES");
                if (ISO_RE.test(exp) && (parseTime(exp) as number) < box.clock.now().getTime() + 3600_000) {
                    if (!(await extendFlag(c)) && c.quit === "")
                        note(box, "INFO", "取得役: TraceFlag を延ばせませんでした");
                }
            }
        }
    }
    pruneRequests(box);
}

/**
 * 取得役の印と、自分の環境の名乗りを消す（自分のものだけ。あとから登録した生きている起動の名乗りは残す）。TraceFlag は消さない。
 * 停止の依頼・12 時間・思わぬ失敗で止まるときは、状態を stopped にする
 */
export async function releaseCollector(c: Collector): Promise<void> {
    // 停止の依頼で止まるときは、状態も止まったことにする（stop が待ちきれずに終わっても、「取得中」のままにしない）。
    // 印を消す前に書く（stop が、あとから自分の結果で上書きできるように）
    // 印が自分のもののときだけ（確かめるのと書くのは、同じロックの中。新しい取得役の表示を上書きしない）
    const mine = () => kvGet(read(c.box, COLLECTOR_F), "PID") === String(c.deps.pid);
    const reason =
        c.quit === STOPPED
            ? "停止の依頼で取得役が止まりました"
            : c.quit.startsWith("12 時間") || c.quit.startsWith("思わぬ失敗")
              ? `取得役が${c.quit}`
              : "";
    if (reason !== "")
        await stateSetIf(c, STATUS_F, mine, { STATE: "stopped", EXPIRES: "", EXPIRES_AT: "", REASON: reason });
    if (await c.deps.lock.take(LOCK_DIR, 50)) {
        try {
            if (kvGet(read(c.box, COLLECTOR_F), "PID") === String(c.deps.pid)) {
                c.box.files.removeFile(COLLECTOR_F);
                // 名乗りは、あとから登録した別の起動（生きている）のものなら、残す
                const claim = read(c.box, CLAIM_F);
                const owner = Number(kvGet(claim, "OWNER").split(":")[0]);
                if (
                    kvGet(claim, "RUNTIME") === RUNTIME_SELF &&
                    (!owner || owner === c.deps.pid || !c.deps.pidAlive(owner))
                )
                    c.box.files.removeFile(CLAIM_F);
            }
        } finally {
            c.deps.lock.drop(LOCK_DIR);
        }
    } else note(c.box, "WARNING", "取得役: 手元の状態のロックを取れず、印と名乗りを残しました");
    note(c.box, "INFO", `取得役: ${c.quit !== "" ? c.quit : "止まりました"}`);
}

/**
 * 取得役を、止まるまで（signal の中断・止まる理由）繰り返す。例外は、記録して止まる（ランチャーを止めない）。
 * wait: 次の回まで待つ（中断で早く戻る）
 */
export async function runCollector(c: Collector, signal: AbortSignal, wait: () => Promise<void>): Promise<void> {
    try {
        for (let first = true; !signal.aborted; first = false) {
            if (!first) await wait();
            if (signal.aborted) break;
            await collectorStep(c);
            if (c.quit !== "") break;
        }
    } catch (e) {
        c.quit = `思わぬ失敗で止まりました（${e instanceof Error ? e.message : String(e)}）`;
    } finally {
        await releaseCollector(c);
    }
}
