/**
 * ログの 1 行の形（今のシェル版と同じ。AI がログを読むため: doc/design/rebuild-design.md 5.3・4.7）と、画面の表示の形
 *
 * @packageDocumentation
 */

/** ログのレベル */
export type LogLevel = "HEADER" | "INFO" | "SUCCESS" | "WARNING" | "ERROR" | "FATAL" | "CMD";

const two = (n: number) => String(n).padStart(2, "0");

/** 手元の時刻の「YYYY-MM-DD HH:MM:SS」 */
export function timestamp(date: Date): string {
    const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    return `${day} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

/** ログファイルに書く 1 件（末尾の改行を含む） */
export function fileLine(ts: string, level: LogLevel, message: string): string {
    if (level === "HEADER") return `\n[${ts}] [=== ${message} ===]\n`;
    if (level === "CMD") return `[${ts}] [CMD] Command: ${message}\n`;
    return `[${ts}] [${level}] ${message}\n`;
}

const colors: Partial<Record<LogLevel, number>> = {
    HEADER: 36,
    INFO: 36,
    SUCCESS: 32,
    WARNING: 33,
    ERROR: 31,
    FATAL: 31,
};

/** 画面に出す行 */
export function screenLines(level: LogLevel, message: string, color: boolean): string[] {
    const paint = (text: string) => {
        const code = colors[level];
        return color && code !== undefined ? `\u001b[${code}m${text}\u001b[0m` : text;
    };
    if (level === "CMD") return [`> Command: ${message}`];
    if (level === "HEADER") {
        const rule = "-".repeat(56);
        return [rule, paint(`>> ${message}`), rule];
    }
    return [paint(`[${level}] ${message}`)];
}

// 端末の色などの制御と、絵文字。範囲は今の _strip_term_codes と同じ
// （U+2000〜U+2FFF・U+FE0F・U+10000〜U+3FFFF。… や — もここに入る）
const escapeSequence = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[a-zA-Z]`, "g");
const pictographs = /[\u{2000}-\u{2FFF}]|\u{FE0F}|[\u{10000}-\u{3FFFF}]/gu;

/** 端末の制御文字と絵文字を取り除く */
export function stripTermCodes(text: string): string {
    return text.replace(escapeSequence, "").replace(pictographs, "");
}

/** 各行に接頭辞を付ける（空行には付けない）。最後の行に改行がなくても、改行を付ける */
export function prefixLines(prefix: string, text: string): string {
    if (text === "") return "";
    const lines = text.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
    return lines.map((line) => (line === "" ? "\n" : `${prefix}${line}\n`)).join("");
}
