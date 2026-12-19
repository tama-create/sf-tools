/**
 * `--events` のときの、画面（出力・入力）を入れ替えた道具の箱（設計: doc/design/events-protocol.md）。
 * 出力は `log` の行にし、入力は `question` の行を出して、標準入力の `answer`・`cancel` の行を待つ。個々のコマンドは、変えない（箱の差し替えだけ）。
 * 答えが来るまで、先へ進まない。id が合わない・形が違う行は、無視せず、エラーで止める（推測で答えない）。
 * 出力の行は伏せ字を通す（複数行にまたがる秘密鍵も）。入力が終わっていれば null、cancel は Ctrl+C の文字として返す。
 * 箱の中の部品には、--events で動いている印（環境変数の読み取りだけ。本物の環境は変えない）が見える
 *
 * @packageDocumentation
 */
import { EVENTS_ENV, encodeEvent, logEvents, parseAnswerLine, questionEvent } from "../core/shared/events.ts";
import { createLineMasker } from "../core/shared/mask.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";

/** 行の出入り口（本物は標準出力・標準入力。テストは偽物） */
export type EventsIo = {
    write: (line: string) => void;
    /** 次の 1 行（入力が終わっていれば null） */
    readLine: () => Promise<string | null>;
};

/** Ctrl+C の 1 文字（今の入力の部品と同じ: キャンセルは、これで返す） */
const CTRL_C = String.fromCharCode(3);

/** 答えの形が違う（行を捨てずに、実行を止める） */
export class EventsProtocolError extends Error {}

/** 出力と入力を `--events` の行の出入りに入れ替えた、道具の箱（ほかの部品は、もとの箱のまま） */
export function eventsToolbox(base: Toolbox, io: EventsIo): Toolbox {
    let nextId = 0;
    // 秘密鍵が何回かの出力にまたがっても伏せられるよう、状態は、箱の中で 1 つだけ持つ
    const maskLine = createLineMasker();
    const emitLog = (text: string) => {
        for (const e of logEvents(text, maskLine)) io.write(encodeEvent(e));
    };
    const ask = async (kind: "key" | "line" | "secret", prompt: string): Promise<string | null> => {
        const id = ++nextId;
        io.write(encodeEvent(questionEvent(id, kind, prompt)));
        const text = await io.readLine();
        if (text === null) return null;
        const parsed = parseAnswerLine(text);
        if (!parsed.ok) throw new EventsProtocolError(parsed.error);
        if (parsed.answer.id !== id)
            throw new EventsProtocolError(`答えの id（${parsed.answer.id}）が、問い（${id}）と合いません`);
        if (parsed.answer.type === "cancel") return CTRL_C;
        return parsed.answer.value;
    };
    return {
        ...base,
        // `--events` で動いている印（画面の入力欄だけで答えられるよう、問い文に候補を入れる部品が見る）。本物の環境変数は、変えない
        env: (name) => (name === EVENTS_ENV ? "1" : base.env(name)),
        output: { out: emitLog, err: emitLog },
        input: {
            readKey: async (prompt) => {
                const v = await ask("key", prompt);
                return v === null ? null : ([...v][0] ?? "");
            },
            // 画面（VS Code）では、キーと同じく、候補のボタンで答える
            readChoice: async (prompt) => {
                const v = await ask("key", prompt);
                return v === null ? null : ([...v][0] ?? "");
            },
            readLine: async (prompt) => {
                const v = await ask("line", prompt);
                return v === null ? null : v === CTRL_C ? v : v.trim();
            },
            readSecret: (prompt) => ask("secret", prompt),
        },
    };
}

/** 本物の出入り口: 標準出力に 1 行ずつ書き、標準入力から 1 行ずつ読む（問いのたびに、1 行だけ待つ） */
export function stdioEventsIo(
    stdin: NodeJS.ReadableStream = process.stdin,
    stdout: { write: (s: string) => unknown } = process.stdout,
): EventsIo {
    let buffered = "";
    let ended = false;
    let wake: (() => void) | null = null;
    stdin.setEncoding?.("utf8");
    stdin.on("data", (chunk: string | Buffer) => {
        buffered += chunk.toString();
        wake?.();
    });
    stdin.on("end", () => {
        ended = true;
        wake?.();
    });
    // 問われていないあいだは、読み進めない（プロセスを、入力の待ちで止めない）
    stdin.pause?.();
    return {
        write: (line) => {
            stdout.write(`${line}\n`);
        },
        readLine: async () => {
            for (;;) {
                const end = buffered.indexOf("\n");
                if (end >= 0) {
                    const line = buffered.slice(0, end).replace(/\r$/, "");
                    buffered = buffered.slice(end + 1);
                    stdin.pause?.();
                    return line;
                }
                if (ended) {
                    stdin.pause?.();
                    return null;
                }
                await new Promise<void>((resolve) => {
                    wake = resolve;
                    stdin.resume?.();
                });
                wake = null;
            }
        },
    };
}
