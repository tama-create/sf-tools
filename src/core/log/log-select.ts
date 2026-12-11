/**
 * sft log: 手元の目録（logs/apex/.index）から、要約に入れるログを選ぶ部分（phases/log/pull.sh の 8 章の「選び方」・phases/log/fetch.sh の index_* の移し先）。
 * 外との出入りはしない（純粋な関数だけ）。目録は 1 行 1 ログのタブ区切りで、2 列目が ID、3 列目が開始時刻（UTC）
 *
 * @packageDocumentation
 */
export const ID_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/;
/** 目録の開始時刻の形（YYYY-MM-DDTHH:MM:SSZ） */
export const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** 目録の写し。改行で終わる行だけを使う（最後が改行で終わらなければ、書きかけの行として除く） */
export function parseIndex(text: string): string[] {
    if (text === "") return [];
    const lines = text.split("\n");
    lines.pop(); // 最後の要素は、改行のあとの残り（空、または書きかけの行）
    return lines;
}

function col(line: string, n: number): string {
    return line.split("\t")[n - 1] ?? "";
}

/** 目録の行数と、最後の行のログの ID（要約のしおり。空なら 0 と空） */
export function indexMark(lines: readonly string[]): { line: number; id: string } {
    const last = lines[lines.length - 1];
    return last === undefined ? { line: 0, id: "" } : { line: lines.length, id: col(last, 2) };
}

/** キー=値 のファイルから、値を取る（なければ空。行末の CR は除く。先に出たものが勝つ） */
export function kvGet(text: string, key: string): string {
    for (const raw of text.split("\n")) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (line.startsWith(`${key}=`)) return line.slice(key.length + 1);
    }
    return "";
}

/** 指定のキーだけを差し替える（なければ末尾に足す）。ほかの行は、そのまま残す */
export function kvSet(text: string, updates: Record<string, string>): string {
    const pending = new Map(Object.entries(updates));
    const out: string[] = [];
    for (const raw of text === "" ? [] : text.replace(/\n$/, "").split("\n")) {
        const eq = raw.indexOf("=");
        const key = eq > 0 ? raw.slice(0, eq) : "";
        if (key !== "" && pending.has(key)) {
            out.push(`${key}=${pending.get(key)}`);
            pending.delete(key);
        } else {
            out.push(raw);
        }
    }
    for (const [k, v] of pending) out.push(`${k}=${v}`);
    return `${out.join("\n")}\n`;
}

/** C ロケールの並び（開始時刻 → ID）。バイト順 */
function byStartThenId(a: string, b: string): number {
    const ka = [col(a, 3), col(a, 2)];
    const kb = [col(b, 3), col(b, 2)];
    for (let i = 0; i < 2; i++) {
        const x = ka[i] as string;
        const y = kb[i] as string;
        if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
}

/** 選び方の入力（目録の行・しおり・--since の分・今の時刻・--max） */
export type SelectInput = {
    lines: readonly string[];
    /** .state の LAST_READ_LINE・LAST_READ_ID（なければ空） */
    lastReadLine: string;
    lastReadId: string;
    /** --since 分（なければ null）。あれば、しおりを使わない */
    sinceMin: number | null;
    /** 今（UTC。YYYY-MM-DDTHH:MM:SSZ） */
    now: string;
    /** --max */
    max: number;
};

/** 選んだ結果（要約に入れる行・選び方（行 / 時刻）・注意書き・警告・しおりを進めてよいか） */
export type Selection = {
    /** 要約に入れる行（開始時刻の順） */
    entries: string[];
    mode: "line" | "time";
    /** 注意書き（要約の先頭に出す） */
    notes: string[];
    /** 警告（sf-log.log に残す） */
    warnings: string[];
    /** しおりを進めてよいか（--since のときは進めない） */
    advance: boolean;
};

function minusSec(iso: string, sec: number): string {
    return new Date(Date.parse(iso) - sec * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

const OLD_ISO_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;

/**
 * 古い .state（LAST_READ = 最後に読んだログの開始時刻・LAST_READ_IDS = その秒に読んだ ID の並び）を、新しいしおり（目録の行）に移す
 * （シェル版の phases/log/pull.sh の 9.2 と同じ）。開始が LAST_READ より前の行と、同じ秒で LAST_READ_IDS にある行を「見た」とし、
 * 最初の見ていない行の手前までを読んだとする。LAST_READ の形が違えば null
 */
export function migrateOldMark(
    lines: readonly string[],
    lastRead: string,
    lastReadIds: string,
): { line: number; id: string } | null {
    if (!OLD_ISO_RE.test(lastRead)) return null;
    const ids = new Set(lastReadIds.split(",").filter((x) => x !== ""));
    const seen = (l: string) => {
        const start = col(l, 3);
        return start < lastRead || (start === lastRead && ids.has(col(l, 2)));
    };
    const i = lines.findIndex((l) => !seen(l));
    const line = i < 0 ? lines.length : i;
    return { line, id: line > 0 ? col(lines[line - 1] as string, 2) : "" };
}

/** 要約に入れるログを選ぶ。開始時刻ではなく、目録に足された順（しおりの行より後）で選ぶ */
export function selectLogs(input: SelectInput): Selection {
    const { lines, lastReadLine, lastReadId } = input;
    const notes: string[] = [];
    const warnings: string[] = [];
    let mode: "line" | "time" = "time";
    let base = 0;
    let since = "";
    if (input.sinceMin !== null) {
        since = minusSec(input.now, input.sinceMin * 60);
    } else if (lastReadLine === "0" && lastReadId === "") {
        mode = "line";
    } else if (/^[0-9]+$/.test(lastReadLine) && ID_RE.test(lastReadId)) {
        const n = Number(lastReadLine);
        if (col(lines[n - 1] ?? "", 2) === lastReadId) {
            mode = "line";
            base = n;
        } else {
            const found = lines.findIndex((l) => col(l, 2) === lastReadId);
            if (found >= 0) {
                warnings.push(
                    `目録の行がずれていたため、要約のしおりの行を探し直しました（${lastReadLine} → ${found + 1} 行目）。`,
                );
                mode = "line";
                base = found + 1;
            }
        }
    }
    if (mode === "time") {
        if (input.sinceMin === null && `${lastReadLine}${lastReadId}` !== "") {
            warnings.push("前回の要約のしおりが使えないため、直近 30 分に始まったログを対象にします。");
        }
        if (since === "") since = minusSec(input.now, 1800);
    }
    let picked = mode === "line" ? lines.slice(base) : lines.filter((l) => col(l, 3) >= since);
    picked = [...picked].sort(byStartThenId);
    if (picked.length > input.max) {
        const omitted = picked.length - input.max;
        notes.push(
            `入れなかった古いログ: ${omitted} 本（${col(picked[0] as string, 3)}〜${col(picked[omitted - 1] as string, 3)}。UTC）。入れるには sft log pull --since <分> --max <本数>`,
        );
        picked = picked.slice(omitted);
    }
    return { entries: picked, mode, notes, warnings, advance: input.sinceMin === null };
}
