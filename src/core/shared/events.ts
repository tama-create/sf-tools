/**
 * 画面（VS Code の拡張機能）とのやり取りの形 `--events` の、行の組み立てと読み取り（設計: doc/design/events-protocol.md。この形は凍結する）。
 *
 * 【出す行】（`sft` → 拡張機能。標準出力に、1 行に 1 つの JSON。すべてに形の版 `v: 1` と種類 `type`）
 *   - `log`: `level`（HEADER・INFO・SUCCESS・WARNING・ERROR・FATAL。印がなければ INFO）と `text`（端末の制御文字・画面を崩す文字を除き、秘密を伏せた 1 行）
 *   - `question`: `id`（この実行の中で一意の整数）・`kind`（key・line・secret）・`prompt`（問いの文）・`choices`（key のとき、押してよいキー。なければ空）
 *   - `result`: `code`（終了コード。最後に 1 回）
 *
 * 【受ける行】（拡張機能 → `sft`。標準入力に、1 行に 1 つの JSON）
 *   - `answer`: `id`・`value`（key なら押したキー 1 文字。line・secret なら入力した文字列）
 *   - `cancel`: `id`（人が「やめる」を選んだ。Ctrl+C と同じ扱い）
 *
 * 【補足】
 *   - 形の追加はよい（出す行の知らない `type`・知らない項目は、拡張機能が無視する。受ける行の知らない `type` は、`sft` がエラーで止まる）。意味の変更・削除はしない
 *   - 秘密は、`log` の `text` にも `question` の `prompt` にも出さない（maskSecrets を通す。何行にもわたる秘密鍵は、終わりの行まで 1 行も出さない）
 *
 * @packageDocumentation
 */

import { cleanText } from "./launcher-status.ts";
import { stripTermCodes } from "./log-format.ts";
import { createLineMasker, maskSecrets } from "./mask.ts";

/** `--events` で動いていることを知らせる、道具の箱の env の名前（本物の環境変数にはない。画面の入力欄だけで答えられるよう、問い文を変える部品が見る） */
export const EVENTS_ENV = "SFT_EVENTS_BOX";

/** 出す行 */
export type EventLine =
    | { v: 1; type: "log"; level: string; text: string }
    | { v: 1; type: "question"; id: number; kind: "key" | "line" | "secret"; prompt: string; choices: string[] }
    | { v: 1; type: "result"; code: number };

/** 受ける行 */
export type AnswerLine = { type: "answer"; id: number; value: string } | { type: "cancel"; id: number };

const LEVEL_RE = /^\s*\[(HEADER|INFO|SUCCESS|WARNING|ERROR|FATAL)\]\s?(.*)$/;
const RULE_RE = /^[\s─═━╔╗╚╝║|=-]*$/;

/** 1 行の JSON にする */
export const encodeEvent = (event: EventLine): string => JSON.stringify(event);

/**
 * 画面に出す行（複数行も可）を、`log` の行にする。空の行と罫線だけの行は出さない。
 * 何行にもわたる秘密鍵は、終わりの行まで出さない。その状態は maskLine が持つので、続けて出す呼び出しの間では、同じ maskLine を渡す
 * （渡さなければ、この呼び出しの中だけ）
 */
export function logEvents(text: string, maskLine: (line: string) => string | null = createLineMasker()): EventLine[] {
    const out: EventLine[] = [];
    for (const raw of text.split("\n")) {
        const safe = maskLine(stripTermCodes(raw.replace(/\r$/, "")));
        if (safe === null || RULE_RE.test(safe)) continue;
        const m = LEVEL_RE.exec(safe);
        const level = m?.[1] ?? "INFO";
        const body = cleanText(m ? (m[2] ?? "") : safe.trim());
        out.push({ v: 1, type: "log", level, text: level === "HEADER" ? body.trim() : body });
    }
    return out;
}

/** 問いの文の中の「[Y/N/q]」から、押してよいキーを取る（なければ空） */
export function choicesOf(prompt: string): string[] {
    const m = /\[([A-Za-z](?:\/[A-Za-z])+)\]/.exec(prompt);
    return m ? (m[1] as string).toLowerCase().split("/") : [];
}

/** 問いの行を作る（問いの文は、伏せ字・掃除をする） */
export function questionEvent(id: number, kind: "key" | "line" | "secret", prompt: string): EventLine {
    return {
        v: 1,
        type: "question",
        id,
        kind,
        // 改行は残す（複数行の問い文: 選択肢の一覧は、行ごとに読む）。ほかの制御文字は、行ごとに除く
        prompt: maskSecrets(prompt).split("\n").map(cleanText).join("\n"),
        choices: kind === "key" ? choicesOf(prompt) : [],
    };
}

/** 標準入力の 1 行を読む。形が違えば、理由つきで失敗（推測で答えない） */
export function parseAnswerLine(text: string): { ok: true; answer: AnswerLine } | { ok: false; error: string } {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        return { ok: false, error: "標準入力の行を JSON として読めません" };
    }
    const d = (typeof data === "object" && data !== null ? data : {}) as {
        type?: unknown;
        id?: unknown;
        value?: unknown;
    };
    if (typeof d.id !== "number" || !Number.isInteger(d.id))
        return { ok: false, error: "標準入力の行に、整数の id がありません" };
    if (d.type === "cancel") return { ok: true, answer: { type: "cancel", id: d.id } };
    if (d.type === "answer" && typeof d.value === "string")
        return { ok: true, answer: { type: "answer", id: d.id, value: d.value } };
    return { ok: false, error: "標準入力の行の type が、answer（value つき）か cancel ではありません" };
}
