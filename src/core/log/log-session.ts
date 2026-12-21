/**
 * sft の起動からの自動のデバッグログ（begin・start --auto・leave）。
 * begin（ランチャーを開く前。sf を呼ばない）:
 *   1. GitHub Actions の上・予約名の組織・別の環境が扱っているときは取らない
 *   2. 答え（logs/apex/.consent の AUTO・ORG・VERSION）があれば、それに従う。なければ注意を表示して聞く（Y/N/q。Y = 取る・N と q = 取らない。
 *      どちらも答えを保存し、次は聞かない。端末でないとき・Ctrl+C・入力の終わりは、今回は取らず、答えを保存しない）
 *   3. 持ち主の一覧（.owners）に自分の印（PID:起動の時刻:node）を足す。同じロックの中で、別の環境が扱っていないかを
 *      確かめ、名乗り（.claim）を書く。後始末の最中（CLOSING）なら、終わるまで最大 60 秒待つ
 *   4. .status を starting にして、裏（同じプロセスの中）で準備と取得役を始める
 * 裏の準備（start --auto）: 本番・種類を確認できない組織は取らない。答えの組織 ID を照らし合わせる（違えば答えを消す）。
 *   DebugLevel・TraceFlag（自動の規則: log-start.ts の ensureTraceFlag の auto）・.state・.status。
 *   取らない判断は STATE=skipped、失敗は 30 秒後に 1 回だけやり直し、だめなら STATE=error（どちらも REASON に理由）。
 *   準備ができたら取得役（log-collector.ts）になる。同じ組織の取得役が、別の sft で動いていれば、30 秒ごとに入れ替わりを待つ
 * leave（ランチャーを閉じたあと）: 裏を止めて待ち、持ち主の一覧から自分を外す。生きている持ち主が残れば何もしない。
 *   誰もいなければ、CLOSING を書いて、TraceFlag を消し（あわせて、組織に取り残された期限切れの sft の TraceFlag も消す。有効なものは触らない）・.state の TRACE_FLAG_ID を空に・.status を stopped にし、印・名乗りを消す。
 *   TraceFlag を消せなければ、.status を error にし、.state の ID と名乗り（.claim）は残す（持ち主の一覧だけ消す）
 * 裏の表示は、画面に出さず、sf-tools/logs/sf-log.log に書く（ランチャーの画面を崩さない）
 * 裏の準備の前に、sf の更新（sft update-cli）が動いていれば、終わるまで最大 10 分待つ（sf の入れ替えの途中に、sf を呼ばない。
 *   .status の WARNING に、待っていることを書く。待つあいだに中断されたら、準備をやめる）
 * 組織の切り替え（ランチャーの中の sft switch-org）は、start.ts が、leave のあと新しい組織で beginLog し直す
 *
 * 裏の準備は、組織に何かを作る前に、持ち主の一覧に自分の印が残っているかを確かめる（sft log stop のあとは作らない。作っているあいだに
 * 止められたら、作った TraceFlag を消す）。登録の前には、名乗りと取得役の記録の両方で、別の環境が扱っていないかを見る。
 *
 * @packageDocumentation
 */
import { isReservedOrgAlias } from "../shared/branches.ts";
import { orgLocalReleaseCheck } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { CONSENT_VERSION } from "./log-auto.ts";
import { type CollectorDeps, claimCollector, runCollector, TICK_MS } from "./log-collector.ts";
import { fmtZ, note, RUNTIME_SELF, read, stateSetIf } from "./log-pull.ts";
import { ID_RE, kvGet, kvSet } from "./log-select.ts";
import { ensureDebugLevel, ensureTraceFlag, errName, isGone, NOTICE_TEXT, recordStart, Stop, sf } from "./log-start.ts";
import { otherRuntime, parseTraceFlags, readOrgUser } from "./log-status.ts";

/** 自動のデバッグログが使う部品（取得役の部品に、端末かの確認を足したもの） */
export type SessionDeps = CollectorDeps & {
    /** 入力が端末か（答えを聞けるか） */
    interactive: boolean;
    /** 指定のミリ秒、待つ。中断の合図で早く戻る */
    wait: (ms: number, signal: AbortSignal) => Promise<void>;
};

/** 自動のデバッグログの 1 回分。leave を呼ぶと、後始末をする */
export type LogSession = { leave: () => Promise<void> };

const APEX = "logs/apex";
const STATE_F = `${APEX}/.state`;
const STATUS_F = `${APEX}/.status`;
const CONSENT_F = `${APEX}/.consent`;
const OWNERS_F = `${APEX}/.owners`;
const CLAIM_F = `${APEX}/.claim`;
const COLLECTOR_F = `${APEX}/.collector`;
const LOCK_DIR = `${APEX}/.lock`;
const CLOSING_TRIES = 300; // 0.2 秒ごと・60 秒
const RETRY_MS = 30_000;
const STANDBY_MS = 30_000;

const nowSec = (box: Toolbox) => Math.floor(box.clock.now().getTime() / 1000);

/** 持ち主の印が生きているか（node の印は PID の生死。別の環境の印は、生きていないとみなす） */
function markAlive(mark: string, deps: SessionDeps): boolean {
    const [pid = "", , rt = ""] = mark.split(":");
    if (rt !== RUNTIME_SELF || !/^[0-9]+$/.test(pid)) return false;
    return Number(pid) === deps.pid || deps.pidAlive(Number(pid));
}

/** 持ち主の一覧の行（CLOSING の行を除く）と、CLOSING の印 */
function readOwners(box: Toolbox): { marks: string[]; closing: string } {
    const lines = read(box, OWNERS_F)
        .split("\n")
        .map((l) => l.replace(/\r$/, ""))
        .filter(Boolean);
    const closing = lines.find((l) => l.startsWith("CLOSING="))?.slice(8) ?? "";
    return { marks: lines.filter((l) => !l.startsWith("CLOSING=")), closing };
}

function writeOwners(box: Toolbox, marks: readonly string[], closing: string): void {
    const lines = [...(closing !== "" ? [`CLOSING=${closing}`] : []), ...marks];
    box.files.writeText(OWNERS_F, lines.length > 0 ? `${lines.join("\n")}\n` : "");
}

/** 自動で取るか（手元の答え。なければ聞く）。聞けない・q・N は取らない */
async function consentLocal(box: Toolbox, deps: SessionDeps, org: string): Promise<boolean> {
    const c = read(box, CONSENT_F);
    if (kvGet(c, "AUTO") !== "" && kvGet(c, "ORG") === org && kvGet(c, "VERSION") === CONSENT_VERSION)
        return kvGet(c, "AUTO") === "on";
    const err = (l: string) => box.output.err(l);
    err(`[INFO] ランチャーの起動中、この組織（${org}）のデバッグログを、裏で自動で手元に保存できます。`);
    err(`[INFO]   ${NOTICE_TEXT}`);
    err("[INFO]   あとから sft log auto on|off で変えられます。");
    if (!deps.interactive) {
        err("[INFO]   確認できない（端末ではない）ため、今回は取りません（答えは保存しません）。");
        return false;
    }
    let on = false;
    for (;;) {
        const k = await box.input.readChoice("  自動で取りますか？ [Y/N/q]: ");
        if (k === null || k === "\u0003") return false; // 入力の終わり・Ctrl+C: 今回は取らない（答えは保存しない）
        const a = k.trim().toLowerCase();
        if (a === "y" || a === "n" || a === "q") {
            on = a === "y";
            break;
        }
    }
    box.files.makeDir(APEX);
    box.files.writeText(
        CONSENT_F,
        kvSet(c, {
            AUTO: on ? "on" : "off",
            ORG: org,
            ORG_ID: "",
            VERSION: CONSENT_VERSION,
            ANSWERED_AT: fmtZ(box.clock.now().getTime()),
        }),
    );
    return on;
}

/** 持ち主の一覧に自分の印を足す。ok / 別の環境（説明）/ 後始末が終わらない */
async function registerOwner(
    box: Toolbox,
    deps: SessionDeps,
    mark: string,
): Promise<"ok" | "busy" | { other: string }> {
    for (let i = 0; ; i++) {
        if (!(await deps.lock.take(LOCK_DIR, 50))) return "busy";
        try {
            const claim = read(box, CLAIM_F);
            // 名乗りだけでなく、取得役の記録も見る（名乗りが消えた・古くなった別の環境の取得役も）
            const other = otherRuntime(read(box, COLLECTOR_F), claim, nowSec(box));
            if (other !== null) return { other: other.rt || "不明" };
            const o = readOwners(box);
            if (o.closing === "" || !markAlive(o.closing, deps)) {
                box.files.makeDir(APEX);
                const marks = o.marks.includes(mark) ? o.marks : [...o.marks, mark];
                writeOwners(box, marks, "");
                box.files.writeText(
                    CLAIM_F,
                    kvSet(claim, { RUNTIME: RUNTIME_SELF, OWNER: mark, AT: String(nowSec(box)) }),
                );
                return "ok";
            }
        } finally {
            deps.lock.drop(LOCK_DIR);
        }
        if (i >= CLOSING_TRIES) return "busy";
        await box.clock.sleep(200);
    }
}

/** 画面に出さず、sf-tools/logs/sf-log.log に書く箱（裏の準備用） */
function quietBox(box: Toolbox): Toolbox {
    const toLog = (line: string) => {
        const m = /^\[(INFO|SUCCESS|WARNING|ERROR)\] (.*)$/.exec(line);
        note(
            box,
            m?.[1] === "WARNING" || m?.[1] === "ERROR" ? "WARNING" : "INFO",
            `自動の取り始め: ${m ? m[2] : line}`,
        );
    };
    return {
        ...box,
        output: { out: toLog, err: toLog },
        input: {
            readKey: async () => null,
            readChoice: async () => null,
            readLine: async () => null,
            readSecret: async () => null,
        },
    };
}

/** 裏の準備（start --auto）。成功 = true。取らない判断・失敗は .status に書いて false */
async function autoStart(
    box: Toolbox,
    deps: SessionDeps,
    org: string,
    ownerPresent: () => boolean,
    stopped: () => boolean,
): Promise<boolean> {
    // sft の終了・sft log stop のあとは、組織に何も作らない
    const stillWanted = () => {
        if (!ownerPresent()) throw new Stop(10, "sft が終了したか、sft log stop で止めたため");
    };
    try {
        const kind = await orgLocalReleaseCheck(box, org);
        if (kind === 1) throw new Stop(10, `${org} は本番組織のため`);
        if (kind === 3) throw new Stop(10, `${org} は共有環境（本番・staging・develop）の組織のため`);
        if (kind === 2) throw new Stop(1, `${org} の組織の種類を確認できないため`);
        const user = await readOrgUser(box, org);
        if (typeof user === "string") throw new Stop(1, `ユーザーの情報を取得できません（${user}）`);
        // 答えの照らし合わせ: 同じエイリアスで別の組織に入り直していたら、答えを消す（同意のない組織のログを取らない）
        const c = read(box, CONSENT_F);
        if (kvGet(c, "AUTO") !== "on" || kvGet(c, "ORG") !== org || kvGet(c, "VERSION") !== CONSENT_VERSION)
            throw new Stop(10, "この組織で自動で取るかの答えがないため（sft の起動で聞きます）");
        const oid = kvGet(c, "ORG_ID");
        if (oid !== "" && oid !== user.orgId) {
            box.files.writeText(CONSENT_F, kvSet(c, { AUTO: "", ORG_ID: "" }));
            throw new Stop(10, "同じエイリアスで、別の組織に入り直したため（次の sft の起動で、もう一度聞きます）");
        }
        if (oid === "") box.files.writeText(CONSENT_F, kvSet(c, { ORG_ID: user.orgId }));
        const state = read(box, STATE_F);
        stillWanted();
        const dlId = await ensureDebugLevel(box, org, "standard");
        stillWanted();
        const tf = await ensureTraceFlag(box, async () => "no", {
            org,
            userId: user.userId,
            dlId,
            hours: 2,
            yes: true,
            auto: { ownerPresent },
        });
        await recordStart(box, deps, { org, userId: user.userId, state, tf });
        if (stopped()) await undoStart(box, deps, org, tf.id); // 作っているあいだに、sft log stop された
        await sweepStaleTraceFlags(box, org, user.userId); // 前に取り残された、期限切れの TraceFlag
        return true;
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (stopped()) throw e; // sft log stop が書いた状態を、上書きしない
        if (e.code === 10) {
            note(box, "INFO", `自動の取り始め: デバッグログは取りません（${e.message}）`);
            await stateSetIf({ box, deps }, STATUS_F, () => !stopped(), {
                STATE: "skipped",
                REASON: e.message,
                ORG: org,
            });
        } else {
            note(box, "WARNING", `自動の取り始め: デバッグログを取れませんでした（${e.message}）`);
            await stateSetIf({ box, deps }, STATUS_F, () => !stopped(), {
                STATE: "error",
                REASON: e.message,
                ORG: org,
            });
        }
        throw e;
    }
}

/**
 * 後始末の印。ほかの後始末は、印の時刻から 10 分以内だけ後始末中とみなすので、起動の印ではなく、今の時刻で作る
 */
const closingMark = (box: Toolbox, deps: SessionDeps) => `${deps.pid}:${nowSec(box)}:${RUNTIME_SELF}`;

/** 取り始めたあとで、止められていたと分かったとき: いま作った TraceFlag を消して、止まった状態にする */
async function undoStart(box: Toolbox, deps: SessionDeps, org: string, tf: string): Promise<void> {
    const mark = closingMark(box, deps);
    // 消すあいだは後始末の印（CLOSING）を置き、新しい起動を待たせる（同じ TraceFlag を使い始めてから消さないように）
    const closingByOther = () => {
        const c = readOwners(box).closing;
        return c !== "" && c !== mark && markAlive(c, deps);
    };
    for (let i = 0; i < CLOSING_TRIES && closingByOther(); i++) await box.clock.sleep(200);
    if (!(await deps.lock.take(LOCK_DIR, 50))) return;
    try {
        if (readOwners(box).marks.length > 0 || closingByOther()) return; // ほかの sft が使う・後始末する
        writeOwners(box, [], mark);
    } finally {
        deps.lock.drop(LOCK_DIR);
    }
    try {
        await removeStarted(box, deps, org, tf);
    } finally {
        if (await deps.lock.take(LOCK_DIR, 50)) {
            if (readOwners(box).closing === mark) box.files.removeFile(OWNERS_F);
            deps.lock.drop(LOCK_DIR);
        } else note(box, "WARNING", "手元の状態のロックを取れず、後始末の印を残しました");
    }
}

/** undoStart の本体: TraceFlag を消し、記録が自分のものなら止まった状態にする */
async function removeStarted(box: Toolbox, deps: SessionDeps, org: string, tf: string): Promise<void> {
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
    if (!d.ok && !isGone(errName(d.json))) {
        note(box, "WARNING", `TraceFlag（${tf}）を消せませんでした（${errName(d.json)}）。最大 2 時間で切れます`);
        return;
    }
    const mine = () => kvGet(read(box, STATE_F), "TRACE_FLAG_ID") === tf;
    if (!(await stateSetIf({ box, deps }, STATE_F, mine, { TRACE_FLAG_ID: "" }))) return;
    const none = () => kvGet(read(box, STATE_F), "TRACE_FLAG_ID") === "";
    await stateSetIf({ box, deps }, STATUS_F, none, {
        STATE: "stopped",
        EXPIRES: "",
        EXPIRES_AT: "",
        REASON: "sft log stop で止めました",
    });
}

const UPGRADE_WAIT_MS = 600_000;

/** sf の更新が終わるのを待つ（最大 10 分）。中断されたら false */
async function waitSfUpgrade(
    box: Toolbox,
    deps: SessionDeps,
    org: string,
    signal: AbortSignal,
    present: () => boolean,
): Promise<boolean> {
    const running = () => deps.upgradeRunning?.() ?? false;
    if (!running()) return true;
    note(box, "INFO", `sf の更新が終わるのを待ちます（最大 ${UPGRADE_WAIT_MS / 1000} 秒）...`);
    await stateSetIf({ box, deps }, STATUS_F, present, {
        STATE: "starting",
        ORG: org,
        WARNING: "sf の更新が終わるのを待っています",
    });
    let waited = 0;
    while (running()) {
        if (signal.aborted) return false;
        if (waited >= UPGRADE_WAIT_MS) {
            note(box, "WARNING", `sf の更新が ${UPGRADE_WAIT_MS / 1000} 秒たっても終わりません。待たずに進みます。`);
            return true;
        }
        await deps.wait(TICK_MS, signal);
        waited += TICK_MS;
    }
    if (signal.aborted) return false;
    note(box, "INFO", `sf の更新が終わりました（${waited / 1000} 秒待ちました）。`);
    await stateSetIf({ box, deps }, STATUS_F, present, { WARNING: "" });
    return true;
}

/** 裏: sf の更新の待ち → 準備（失敗は 1 回だけやり直す）→ 取得役。中断の合図で止まる */
async function background(
    box: Toolbox,
    deps: SessionDeps,
    org: string,
    mark: string,
    signal: AbortSignal,
): Promise<void> {
    // 自分の sft が動いていて、持ち主の一覧に残っているか（sft log stop は一覧を消すので、裏の準備も取り始めない）
    const present = () => !signal.aborted && readOwners(box).marks.includes(mark);
    // 持ち主の一覧から消えた = sft log stop（sft の終了は、裏が終わるのを待ってから一覧を直す）
    const stopped = () => !readOwners(box).marks.includes(mark);
    if (!(await waitSfUpgrade(box, deps, org, signal, present))) return;
    for (let attempt = 0; ; attempt++) {
        if (!present()) return;
        try {
            await autoStart(box, deps, org, present, stopped);
            break;
        } catch (e) {
            if (!(e instanceof Stop)) {
                note(box, "WARNING", `自動の取り始め: 思わぬ失敗（${e instanceof Error ? e.message : String(e)}）`);
                await stateSetIf({ box, deps }, STATUS_F, present, {
                    STATE: "error",
                    REASON: "思わぬ失敗のため",
                    ORG: org,
                });
                return;
            }
            if (e.code === 10 || attempt >= 1 || !present()) return;
            await stateSetIf({ box, deps }, STATUS_F, present, {
                STATE: "starting",
                ORG: org,
                REASON: "",
                WARNING: `準備に失敗しました（${e.message}）。やり直しています`,
            });
            await deps.wait(RETRY_MS, signal);
            if (signal.aborted) return;
        }
    }
    // 取得役になる。同じ組織の取得役が別の sft で動いていれば、入れ替わり（その sft の終了）を待つ
    while (present()) {
        const c = await claimCollector(box, deps, present);
        if (typeof c !== "string") {
            await runCollector(c, signal, () => deps.wait(TICK_MS, signal));
            return;
        }
        note(box, "INFO", `取得役: 起動しません（${c}）`);
        if (!c.includes("すでに動いています")) {
            // 取得役が立たないので、「取得中」のままにしない
            await stateSetIf({ box, deps }, STATUS_F, present, { STATE: "error", REASON: c, ORG: org });
            return;
        }
        await deps.wait(STANDBY_MS, signal);
        if (!ID_RE.test(kvGet(read(box, STATE_F), "TRACE_FLAG_ID"))) return;
    }
}

/**
 * 組織に残った、期限切れの sft の TraceFlag（USER_DEBUG・DebugLevel が sf_tools_log_*）を消す。取り残し（ランチャーを閉じられずに終わった跡）の掃除。
 * 消すのは、期限切れのものだけ（有効なもの・これから始まるものは、ほかの取得役のものかもしれないので、触らない）。
 * 失敗しても、止めない（掃除は補助。消せたら本数を返す）
 */
export async function sweepStaleTraceFlags(box: Toolbox, org: string, userId: string): Promise<number> {
    if (org === "" || !ID_RE.test(userId)) return 0;
    const q = await box
        .run("sf", [
            "data",
            "query",
            "--use-tooling-api",
            "--target-org",
            org,
            "--json",
            "--query",
            `SELECT Id, LogType, StartDate, ExpirationDate, DebugLevel.DeveloperName FROM TraceFlag WHERE TracedEntityId = '${userId}'`,
        ])
        .catch(() => null);
    if (q === null || q.code !== 0) return 0;
    const rows = parseTraceFlags(q.stdout, box.clock.now().getTime());
    if (rows === null) return 0;
    let n = 0;
    for (const r of rows) {
        if (r.state !== "expired" || r.type !== "USER_DEBUG") continue;
        if (r.level !== "sf_tools_log_standard" && r.level !== "sf_tools_log_detail") continue;
        const d = await sf(box, [
            "data",
            "delete",
            "record",
            "--use-tooling-api",
            "--sobject",
            "TraceFlag",
            "--record-id",
            r.id,
            "--target-org",
            org,
            "--json",
        ]);
        if (d.ok) {
            n++;
            note(box, "INFO", `期限切れの TraceFlag を消しました（${r.id}・組織: ${org}）`);
        }
    }
    return n;
}

/** 後始末（leave の最後の 1 人）。TraceFlag を消し、手元の記録を stopped にする */
async function cleanup(box: Toolbox, deps: SessionDeps, mine: () => boolean): Promise<boolean> {
    const state = read(box, STATE_F);
    const tf = kvGet(state, "TRACE_FLAG_ID");
    const org = kvGet(state, "ORG");
    // 後始末が長引くあいだに、手動の start が新しい TraceFlag を記録していたら、書き換えない
    const own = () => mine() && ["", tf].includes(kvGet(read(box, STATE_F), "TRACE_FLAG_ID"));
    if (ID_RE.test(tf) && org !== "") {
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
        if (d.ok) note(box, "INFO", `TraceFlag を消しました（${tf}・組織: ${org}）`);
        else if (isGone(errName(d.json)))
            note(box, "WARNING", `TraceFlag（${tf}）は、すでにありません（${errName(d.json)}）`);
        else {
            note(box, "WARNING", `TraceFlag（${tf}）を消せませんでした（${errName(d.json)}）。期限が来れば切れます`);
            await stateSetIf({ box, deps }, STATUS_F, own, {
                STATE: "error",
                REASON: `TraceFlag を消せませんでした（${errName(d.json)}）`,
            });
            return false;
        }
    }
    await sweepStaleTraceFlags(box, org, kvGet(state, "USER_ID")); // 取り残しの、期限切れの自分の TraceFlag（自分の分を消したあとに、別に）
    await stateSetIf({ box, deps }, STATE_F, own, { TRACE_FLAG_ID: "" });
    await stateSetIf({ box, deps }, STATUS_F, own, {
        STATE: "stopped",
        EXPIRES: "",
        EXPIRES_AT: "",
        REASON: "すべての sft が終了したため",
        BACKLOG: "",
    });
    if (await deps.lock.take(LOCK_DIR, 50)) {
        if (own() && kvGet(read(box, COLLECTOR_F), "RUNTIME") === RUNTIME_SELF) box.files.removeFile(COLLECTOR_F);
        deps.lock.drop(LOCK_DIR);
    } else note(box, "WARNING", "手元の状態のロックを取れず、取得役の印を残しました");
    return true;
}

/** 持ち主の一覧から自分を外し、誰もいなければ後始末する（ランチャーの終了を止めない: WARNING だけ） */
async function leave(box: Toolbox, deps: SessionDeps, mark: string): Promise<void> {
    const err = (l: string) => box.output.err(l);
    if (!(await deps.lock.take(LOCK_DIR, 50))) {
        err("[WARNING] 手元の状態のロックを取れませんでした（デバッグログの後始末をしません）。");
        return;
    }
    let rest = 0;
    const closing = closingMark(box, deps);
    try {
        const o = readOwners(box);
        if (!o.marks.includes(mark)) return; // 登録していない: ほかの人・手動の start の TraceFlag を消さない
        const alive = o.marks.filter((m) => m !== mark && markAlive(m, deps));
        rest = alive.length;
        writeOwners(box, alive, rest > 0 ? o.closing : closing);
    } finally {
        deps.lock.drop(LOCK_DIR);
    }
    if (rest > 0) {
        err(`[INFO] ほかの sft が起動中（残り ${rest} 件）のため、デバッグログの取得は止めません。`);
        return;
    }
    const startedTf = kvGet(read(box, STATE_F), "TRACE_FLAG_ID");
    const ok = await cleanup(box, deps, () => readOwners(box).closing === closing);
    // 一覧と名乗りは、自分の後始末の印のままのときだけ消す（あとから始まった後始末・持ち主のものを消さない）
    if (await deps.lock.take(LOCK_DIR, 50)) {
        if (readOwners(box).closing === closing) {
            box.files.removeFile(OWNERS_F);
            const same = ["", startedTf].includes(kvGet(read(box, STATE_F), "TRACE_FLAG_ID"));
            if (ok && same && kvGet(read(box, CLAIM_F), "RUNTIME") === RUNTIME_SELF) box.files.removeFile(CLAIM_F);
        }
        deps.lock.drop(LOCK_DIR);
    } else err("[WARNING] 手元の状態のロックを取れず、持ち主の一覧を残しました。");
    if (ok) err("[INFO] デバッグログの取得を止めました（組織のログの設定を消しました。手元のログは残します）。");
    else err("[WARNING] デバッグログの後始末が、最後まで終わりませんでした（sf-tools/logs/sf-log.log を参照）。");
}

/**
 * ランチャーを開く前に呼ぶ。取るなら、裏で準備と取得役を始め、終わりに呼ぶ leave を返す。取らないなら null。
 * 表示は画面に出す（答えを聞くため）。裏の準備の表示は、sf-log.log に書く
 */
export async function beginLog(box: Toolbox, deps: SessionDeps, org: string): Promise<LogSession | null> {
    const err = (l: string) => box.output.err(l);
    if (box.env("GITHUB_ACTIONS") === "true") return null;
    if (isReservedOrgAlias(org)) {
        err(`[INFO] デバッグログは取りません（${org} は共有環境（予約名）のため）。`);
        return null;
    }
    const elsewhere = otherRuntime(read(box, COLLECTOR_F), read(box, CLAIM_F), nowSec(box));
    if (elsewhere !== null) {
        err(`[INFO] 別の環境（${elsewhere.rt || "不明"}）で、デバッグログを取っています。この環境では取りません。`);
        return null;
    }
    if (!(await consentLocal(box, deps, org))) {
        await stateSetIf(
            { box, deps },
            STATUS_F,
            () => readOwners(box).marks.length === 0 && kvGet(read(box, STATE_F), "TRACE_FLAG_ID") === "",
            {
                STATE: "skipped",
                REASON: "このプロジェクトでは、自動で取らない設定のため",
                ORG: org,
            },
        );
        return null;
    }
    const mark = `${deps.pid}:${nowSec(box)}:${RUNTIME_SELF}`;
    const r = await registerOwner(box, deps, mark);
    if (r !== "ok") {
        err(
            r === "busy"
                ? "[INFO] デバッグログは取りません（前の後始末が終わらないため）。"
                : `[INFO] 別の環境（${r.other}）で、デバッグログを取っています。この環境では取りません。`,
        );
        return null;
    }
    const registered = () => readOwners(box).marks.includes(mark);
    await stateSetIf({ box, deps }, STATUS_F, registered, {
        STATE: "starting",
        ORG: org,
        REASON: "",
        WARNING: "",
        EXPIRES: "",
        EXPIRES_AT: "",
        BACKLOG: "",
    });
    err(`[INFO] デバッグログの準備を、裏で始めました（組織: ${org}）。状態は、ランチャーに表示します。`);
    const ctl = new AbortController();
    const bg = background(quietBox(box), deps, org, mark, ctl.signal).catch((e) =>
        note(box, "WARNING", `自動の取り始め: 思わぬ失敗（${e instanceof Error ? e.message : String(e)}）`),
    );
    return {
        leave: async () => {
            // 組織に問い合わせるので数秒かかる。黙っていると固まって見えるため、待ちに入る前に知らせる
            err(
                "[INFO] デバッグログの後始末をしています（組織のログの設定を消します。数秒から数十秒かかります。閉じずにお待ちください）...",
            );
            ctl.abort();
            await bg;
            await leave(box, deps, mark);
        },
    };
}
