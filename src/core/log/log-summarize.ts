/**
 * sft log summarize: 手元の目録（logs/apex/.index）にあるログから、AI が最初に読む要約（logs/apex/latest.md）を作る。
 * sft log pull の後半（要約のロックから、要約を書くまで）。組織には触れない（読み取りのみ）。
 * 要約を書く部分（writeSummary）は、sft log pull からも使えるように分けてある。組織からの取得・取得役への依頼・要約のロック・拾い直しは、log-pull.ts（sft log pull）。
 * ロックを取らないため、しおり（LAST_READ_LINE・LAST_READ_ID）は進めない（ロックが取れないときの動き。同じ範囲を、もう一度要約できる）
 *
 * @packageDocumentation
 */

import { maskSecrets } from "../shared/mask.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { ID_RE, indexMark, kvGet, kvSet, migrateOldMark, parseIndex, selectLogs } from "./log-select.ts";

/** 要約が使う部品（lib/apexlog.js の場所など） */
export type LogSummarizeDeps = {
    /** lib/apexlog.js の場所 */
    apexlogJs: string;
};

const APEX_DIR = "logs/apex";
/** 要約の上限（1 行の文字数・全体の行数）。AI が読みきれる大きさにする。超えた分は省き、そう書く */
const MAX_LINE = 600;
const MAX_LINES = 500;

/** 要約を上限に収める（先頭に重いものが並ぶので、後ろから省く） */
export function capSummary(text: string): string {
    const cut = "…（長いので省略）";
    const end = text.endsWith("\n") ? "\n" : "";
    const lines = text
        .slice(0, text.length - end.length)
        .split("\n")
        .map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE - cut.length)}${cut}` : l));
    if (lines.length <= MAX_LINES) return `${lines.join("\n")}${end}`;
    const keep = MAX_LINES - 1; // 省いたことを書く 1 行を含めて、上限に収める
    const rest = lines.length - keep;
    return `${lines.slice(0, keep).join("\n")}\n（ほか ${rest} 行は省略しました。本文は ${APEX_DIR}/ の各ログを見てください）\n`;
}

/** 要約のオプション（本数の上限・この時刻以降）を読む。誤りがあれば、画面に出す文を返す */
export function parseSummaryArgs(args: readonly string[]): { max: number; since: number | null } | string {
    let max = 50;
    let since: number | null = null;
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        const v = args[i + 1] ?? "";
        if (a === "--max" || a === "--since") {
            if (!/^[0-9]+$/.test(v) || Number(v) < 1 || Number(v) > 10_000_000)
                return `${a} は 1〜10000000 の整数です: ${v}`;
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

/** 要約の指定（本数の上限・この時刻以降） */
export type SummarizeOptions = {
    max: number;
    since: number | null;
    /** 要約の先頭に足す注意書き */
    notes: readonly string[];
    /** しおり（LAST_READ_LINE・LAST_READ_ID）を、読んだ目録の最後の行に進めるか（要約のロックを持っているときだけ。--since では進めない） */
    advance: boolean;
    /** しおりの書き込み（状態のロックの中で書く関数。sft log pull が渡す。なければ、そのまま書く）。書けなければ false */
    writeState?: (updates: Record<string, string>) => Promise<boolean>;
};

/** 目録からログを選び、要約（summaries/<時刻>.md と latest.md）を書いて、1 行目とパスを表示する（sft log pull も使う） */
export async function writeSummary(box: Toolbox, deps: LogSummarizeDeps, opts: SummarizeOptions): Promise<number> {
    const { files } = box;
    const indexPath = `${APEX_DIR}/.index`;
    const statePath = `${APEX_DIR}/.state`;
    const state = files.exists(statePath) ? files.readText(statePath) : "";
    const lines = parseIndex(files.exists(indexPath) ? files.readText(indexPath) : "");
    const now = nowZ(box);
    let lastReadId = kvGet(state, "LAST_READ_ID");
    let lastReadLine = kvGet(state, "LAST_READ_LINE");
    if (opts.since === null && lastReadLine === "") {
        // 古い形の .state からの読み替え。進めるときに、新しい形で書く
        const old = migrateOldMark(lines, kvGet(state, "LAST_READ"), kvGet(state, "LAST_READ_IDS"));
        if (old !== null) {
            lastReadLine = String(old.line);
            lastReadId = old.id;
            box.output.err(`[INFO] 要約のしおりを、新しい形（目録の ${old.line} 行目）に移しました。`);
        }
    }
    const sel = selectLogs({
        lines,
        lastReadLine,
        lastReadId: ID_RE.test(lastReadId) || lastReadId === "" ? lastReadId : "",
        sinceMin: opts.since,
        now,
        max: opts.max,
    });
    for (const w of sel.warnings) box.output.err(`[WARNING] ${w}`);
    const notes = [...opts.notes, ...sel.notes];

    const listPath = `${APEX_DIR}/.summarize.${box.clock.now().getTime()}.${Math.floor(Math.random() * 1_000_000)}.list`;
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
    const summary = capSummary(maskSecrets(r.stdout)); // debug の出力に秘密が混じっても、要約には残さない（伏せてから切る）
    files.writeText(outMd, summary);
    files.writeText(`${APEX_DIR}/latest.md`, summary);
    if (opts.advance && sel.advance) {
        // 読んだ目録の最後の行（要約のロックの中で読み直す。ほかの pull が先に進めていないことは、ロックが守る）
        const mark = indexMark(lines);
        const updates = { LAST_READ_LINE: String(mark.line), LAST_READ_ID: mark.id, LAST_READ: "", LAST_READ_IDS: "" };
        if (opts.writeState) {
            // 取得役も .state を書くので、状態のロックの中で書く（書けなければ、しおりを進めない）
            if (!(await opts.writeState(updates)))
                box.output.err("[WARNING] しおりを進められませんでした（次の要約に、同じログが入ることがあります）。");
        } else {
            const cur = files.exists(statePath) ? files.readText(statePath) : "";
            files.writeText(statePath, kvSet(cur, updates));
        }
    }
    const header = (r.stdout.split("\n")[0] ?? "").replace(/^# /, "");
    box.output.out(header);
    box.output.out(`${APEX_DIR}/latest.md`);
    return 0;
}

/** sft log summarize の本体。手元の目録から要約（latest.md）を作る。終了コードを返す */
export async function runLogSummarize(args: readonly string[], box: Toolbox, deps: LogSummarizeDeps): Promise<number> {
    const parsed = parseSummaryArgs(args);
    if (typeof parsed === "string") {
        box.output.err(`[ERROR] ${parsed}`);
        return 1;
    }
    return writeSummary(box, deps, {
        ...parsed,
        notes: ["取得は行っていません（手元の目録にある分だけで要約しました。新しいログは sft log pull で取ります）"],
        advance: false,
    });
}
