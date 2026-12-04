// sft log summarize: 手元の目録（logs/apex/.index）にあるログから、AI が最初に読む要約（logs/apex/latest.md）を作る。
// sf-log.sh pull の後半（phases/log/pull.sh の 8 章の「要約のロックから、要約を書くまで」）の移し先。組織には触れない（読み取りのみ）。
// 未了: 組織からの取得（fetch）と、取得役への依頼・要約のロック・拾い直しは、シェル版（sf-log.sh pull）のまま。
// ロックを取らないため、しおり（LAST_READ_LINE・LAST_READ_ID）は進めない（ロックが取れないときのシェル版と同じ。同じ範囲を、もう一度要約できる）
import { ID_RE, kvGet, parseIndex, selectLogs } from "./log-select.ts";
import type { Toolbox } from "./toolbox.ts";

export type LogSummarizeDeps = {
  /** lib/apexlog.js の場所 */
  apexlogJs: string;
};

const APEX_DIR = "logs/apex";

function parseArgs(args: readonly string[]): { max: number; since: number | null } | string {
  let max = 50;
  let since: number | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const v = args[i + 1] ?? "";
    if (a === "--max" || a === "--since") {
      if (!/^[0-9]+$/.test(v) || Number(v) < 1) return `${a} は 1 以上の整数です: ${v}`;
      if (a === "--max") max = Number(v);
      else since = Number(v);
      i++;
    } else {
      return `不明なオプションです: ${a}`;
    }
  }
  return { max, since };
}

function nowZ(box: Toolbox): string {
  return box.clock
    .now()
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

/** PC のタイムゾーンの YYYYMMDD_HHMMSS（要約のファイル名） */
function localStamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export async function runLogSummarize(args: readonly string[], box: Toolbox, deps: LogSummarizeDeps): Promise<number> {
  const parsed = parseArgs(args);
  if (typeof parsed === "string") {
    box.output.err(`[ERROR] ${parsed}`);
    return 1;
  }
  const { files } = box;
  const indexPath = `${APEX_DIR}/.index`;
  const statePath = `${APEX_DIR}/.state`;
  const state = files.exists(statePath) ? files.readText(statePath) : "";
  const lines = parseIndex(files.exists(indexPath) ? files.readText(indexPath) : "");
  const now = nowZ(box);
  const lastReadId = kvGet(state, "LAST_READ_ID");
  const sel = selectLogs({
    lines,
    lastReadLine: kvGet(state, "LAST_READ_LINE"),
    lastReadId: ID_RE.test(lastReadId) || lastReadId === "" ? lastReadId : "",
    sinceMin: parsed.since,
    now,
    max: parsed.max,
  });
  for (const w of sel.warnings) box.output.err(`[WARNING] ${w}`);
  const notes = [...sel.notes, "取得は行っていません（手元の目録にある分だけで要約しました。新しいログは sf-log.sh pull で取ります）"];

  const listPath = `${APEX_DIR}/.summarize.list`;
  files.writeText(listPath, sel.entries.map((l) => `${l}\n`).join(""));
  let r: Awaited<ReturnType<Toolbox["run"]>>;
  try {
    r = await box.run("node", [
      deps.apexlogJs,
      "summarize",
      "--list",
      listPath,
      "--base",
      ".",
      "--now",
      now,
      ...notes.flatMap((n) => ["--note", n]),
    ]);
  } finally {
    files.removeFile(listPath);
  }
  if (r.code !== 0) {
    box.output.err("[ERROR] 要約を作れませんでした。");
    return 1;
  }
  const dir = `${APEX_DIR}/summaries`;
  files.makeDir(dir);
  const outMd = `${dir}/${localStamp(box.clock.now())}.md`;
  files.writeText(outMd, r.stdout);
  files.writeText(`${APEX_DIR}/latest.md`, r.stdout);
  const header = (r.stdout.split("\n")[0] ?? "").replace(/^# /, "");
  box.output.out(header);
  box.output.out(`${APEX_DIR}/latest.md`);
  return 0;
}
