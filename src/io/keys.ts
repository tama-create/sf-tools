// キー入力（doc/rebuild-design.md 6.2）。
//   - 端末のとき: キー 1 つ（Enter は要らない）。↑ などは、まとまった 1 回分の文字になる
//   - 端末でないとき（Node から端末に見えない端末・パイプ）: 打って Enter の 1 行を、1 回分にする
// 読むときだけ標準入力を開き、読み終えたら閉じる（プロセスが終われるように。子のプロセスに入力が渡るように）
import { StringDecoder } from "node:string_decoder";
import type { Input } from "../core/toolbox.ts";

type Source = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (raw: boolean) => unknown;
  readableEnded?: boolean;
  /** 標準入力（端末・パイプ）にある。止めただけではプロセスが終われないので、読まない間は unref する */
  ref?: () => unknown;
  unref?: () => unknown;
};
type Sink = { write: (text: string) => unknown; isTTY?: boolean };

export const CTRL_C = String.fromCharCode(3);

export function terminalInput(source: Source = process.stdin, sink: Sink = process.stderr): Input {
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

  return {
    readKey: async (prompt) => {
      const raw = source.isTTY === true && typeof source.setRawMode === "function";
      sink.write(prompt);
      const key = await next(raw);
      // 端末のキー 1 つは画面に出ないので、打った文字を出して改行する
      if (raw) sink.write(key !== null && /^[ -~]$/.test(key) ? `${key}\n` : "\n");
      return key;
    },
  };
}
