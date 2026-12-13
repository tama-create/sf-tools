/**
 * キー入力（doc/design/architecture.md 6.2）。
 *   - 端末のとき: キー 1 つ（Enter は要らない）。↑ などは、まとまった 1 回分の文字になる
 *   - 端末でないとき（Node から端末に見えない端末・パイプ）: 打って Enter の 1 行を、1 回分にする
 *   - 1 行の入力（readLine）: 端末でも、Enter までの 1 行
 *   - 秘密の入力（readSecret）: 端末のときだけ（SFT_SECRET_STDIN=1 なら、標準入力の 1 行も受け取る）。Enter まで raw モードのまま読み、打った文字の代わりに * を出す（architecture.md 5.5）
 * 読むときだけ標準入力を開き、読み終えたら閉じる（プロセスが終われるように。子のプロセスに入力が渡るように）
 *
 * @packageDocumentation
 */
import { StringDecoder } from "node:string_decoder";
import type { Input } from "../core/shared/toolbox.ts";

type Source = NodeJS.ReadableStream & {
    isTTY?: boolean;
    setRawMode?: (raw: boolean) => unknown;
    readableEnded?: boolean;
    /** 標準入力（端末・パイプ）にある。止めただけではプロセスが終われないので、読まない間は unref する */
    ref?: () => unknown;
    unref?: () => unknown;
};
type Sink = { write: (text: string) => unknown; isTTY?: boolean };

/** Ctrl+C のキーの文字（文字コード 3） */
export const CTRL_C = String.fromCharCode(3);

/**
 * stdinSecret: 端末でなくても、標準入力の 1 行を、秘密の値として受け取る（SFT_SECRET_STDIN=1 のときだけ。e2e・自動化用。architecture.md 5.5）。
 * 打った文字は、端末にも出ない（パイプには表示がない）が、Node から端末に見えない端末（mintty など）では、画面に出るおそれがあるため、
 * 印がないときは、受け付けない
 */
export function terminalInput(
    source: Source = process.stdin,
    sink: Sink = process.stderr,
    options: { stdinSecret?: boolean } = {},
): Input {
    const decoder = new StringDecoder("utf8");
    /** 行で読むときの、読み残し */
    let buffered = "";
    let ended = false;

    const takeLine = (): string | null => {
        const end = buffered.indexOf("\n");
        if (end < 0) return null;
        const line = buffered.slice(0, end).replace(/\r$/, "");
        buffered = buffered.slice(end + 1);
        return line.trim();
    };

    /** 次の 1 回分。入力が終わっていれば null */
    const next = (raw: boolean) =>
        new Promise<string | null>((done) => {
            if (!raw) {
                const line = takeLine();
                if (line !== null) return done(line);
            }
            if (ended || source.readableEnded) return done(null);

            const finish = (value: string | null) => {
                source.off("data", onData);
                source.off("end", onEnd);
                source.off("error", onError);
                if (raw) source.setRawMode?.(false);
                source.pause();
                source.unref?.();
                done(value);
            };
            const onData = (chunk: Buffer | string) => {
                const received = typeof chunk === "string" ? chunk : decoder.write(chunk);
                if (raw) return finish(received);
                buffered += received;
                const line = takeLine();
                if (line !== null) finish(line);
            };
            const onEnd = () => {
                ended = true;
                // 改行のない最後の 1 行も、1 回分にする
                const rest = buffered.trim();
                buffered = "";
                finish(rest === "" ? null : rest);
            };
            // 入力の流れの失敗は、読み残しを答えにしない
            const onError = () => {
                ended = true;
                buffered = "";
                finish(null);
            };
            source.on("data", onData);
            source.on("end", onEnd);
            source.on("error", onError);
            if (raw) source.setRawMode?.(true);
            source.ref?.();
            source.resume();
        });

    /**
     * 秘密の入力。Enter まで raw モードを外さない（途中で外すと、速く打った文字が、端末にそのまま表示されることがあるため）。
     * BS・DEL で 1 文字消す。Ctrl+C は CTRL_C、Ctrl+D（空のとき）・入力の終わり・失敗は null
     */
    const secret = () =>
        new Promise<string | null>((done) => {
            if (ended || source.readableEnded) return done(null);
            let value = "";
            const finish = (result: string | null) => {
                source.off("data", onData);
                source.off("end", onEnd);
                source.off("error", onEnd);
                source.setRawMode?.(false);
                source.pause();
                source.unref?.();
                sink.write("\n");
                done(result);
            };
            // 矢印キーなどの制御シーケンス（ESC [ … 終わりの文字 / ESC O 1 文字）は、最後まで読み捨てる（値に入れない）
            let esc: "" | "start" | "csi" | "ss3" = "";
            const onData = (chunk: Buffer | string) => {
                for (const ch of typeof chunk === "string" ? chunk : decoder.write(chunk)) {
                    if (esc === "start") {
                        esc = ch === "[" ? "csi" : ch === "O" ? "ss3" : "";
                        continue;
                    }
                    if (esc === "csi") {
                        if (ch >= "@" && ch <= "~") esc = "";
                        continue;
                    }
                    if (esc === "ss3") {
                        esc = "";
                        continue;
                    }
                    if (ch === "\u001b") {
                        esc = "start";
                        continue;
                    }
                    if (ch === "\r" || ch === "\n") return finish(value);
                    if (ch === CTRL_C) return finish(CTRL_C);
                    if (ch === String.fromCharCode(4) && value === "") return finish(null);
                    if (ch === String.fromCharCode(127) || ch === "\b") {
                        if (value !== "") {
                            value = [...value].slice(0, -1).join("");
                            sink.write("\b \b");
                        }
                        continue;
                    }
                    if (ch < " ") continue; // ほかの制御文字（矢印キーの一部など）は、値に入れない
                    value += ch;
                    sink.write("*");
                }
            };
            const onEnd = () => {
                ended = true;
                finish(null);
            };
            source.on("data", onData);
            source.on("end", onEnd);
            source.on("error", onEnd);
            source.setRawMode?.(true);
            source.ref?.();
            source.resume();
        });

    return {
        readLine: async (prompt) => {
            sink.write(prompt);
            return next(false);
        },
        readSecret: async (prompt) => {
            if (!(source.isTTY === true && typeof source.setRawMode === "function")) {
                if (options.stdinSecret !== true) return "no-tty";
                sink.write(prompt);
                const line = await next(false); // 標準入力の 1 行（値は、画面に出さない）
                sink.write("\n");
                return line;
            }
            sink.write(prompt);
            return secret();
        },
        readKey: async (prompt) => {
            const raw = source.isTTY === true && typeof source.setRawMode === "function";
            sink.write(prompt);
            const key = await next(raw);
            // 端末のキー 1 つは画面に出ないので、打った文字を出して改行する
            // プロンプトなしで呼ばれたとき（読み捨ての聞き直し）、文字でないものでは、何も出さない（改行を重ねない）
            if (raw) {
                if (key !== null && /^[ -~]$/.test(key)) sink.write(`${key}\n`);
                else if (prompt !== "") sink.write("\n");
            }
            return key;
        },
    };
}
