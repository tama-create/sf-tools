// sft log status: デバッグログの状態を表示する（読み取りのみ）。sf-log.sh status（phases/log/status.sh 10 章）の移し先。
// 未了: 取得役の行（生死の確認・別の環境の判断。5.6）はシェル版のまま。ここでは、手元の記録と、組織への問い合わせの結果だけを出す
import { ID_RE, kvGet, parseIndex } from "./log-select.ts";
import { getTargetOrg } from "./org.ts";
import type { Toolbox } from "./toolbox.ts";

const APEX_DIR = "logs/apex";

type TraceFlagRow = { id: string; type: string; start: string; expires: string; state: "active" | "expired" | "future"; level: string };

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

export async function runLogStatus(args: readonly string[], box: Toolbox): Promise<number> {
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
  const read = (name: string): string => (files.exists(`${APEX_DIR}/${name}`) ? files.readText(`${APEX_DIR}/${name}`) : "");
  const status = read(".status");
  const state = read(".state");
  const out = (s: string): void => box.output.out(s);
  out("デバッグログ（sf-log.sh）の状態");
  out("  取得役: sft では確認しません（sf-log.sh status で確認してください）");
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
  out(`  持ち主（起動中の sf-start）: ${owners}`);
  const auto = kvGet(read(".consent"), "AUTO");
  out(`  自動（sf-start のとき）: ${auto === "" ? "まだ答えていません" : auto}`);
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
    box.run("sf", ["data", "query", "--use-tooling-api", "--target-org", org, "--json", "--query", soql]).catch(() => null);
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
        out(`    ${r.id}  ${r.type}  ${r.state}  期限 ${r.expires}  ${r.level}${r.id === mine ? "  （sf-log.sh が作ったもの）" : ""}`);
    }
  }
  const c = await q(`SELECT COUNT(Id) n, SUM(LogLength) s FROM ApexLog WHERE LogUserId = '${userId}'`);
  if (c !== null && c.code === 0) {
    try {
      const rec = (JSON.parse(c.stdout) as { result?: { records?: { n?: unknown; s?: unknown }[] } }).result?.records?.[0];
      if (rec && /^[0-9]+$/.test(String(rec.n))) out(`  組織にある自分のログ: ${rec.n} 本・${Math.floor(Number(rec.s ?? 0) / 1024)}KB`);
    } catch {
      // 応答の形が違うときは、この行だけ省く（読み取りのみの表示）
    }
  }
  return 0;
}
