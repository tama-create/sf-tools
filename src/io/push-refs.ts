/**
 * pre-push フックの標準入力（git が渡す、push する参照の一覧）を読む。端末から手で動かしたときは、読まない（待たない）。
 * 1 行ごとに最大 2 秒待つ（フックの先で止まらないため）
 *
 * @packageDocumentation
 */
import { createInterface } from "node:readline";

/** pre-push フックの標準入力（push する参照の一覧）を読む。端末なら読まずに空を返す */
export async function readPushRefs(): Promise<string> {
    if (process.stdin.isTTY) return "";
    const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
    const lines: string[] = [];
    const iterator = rl[Symbol.asyncIterator]();
    for (;;) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const next = await Promise.race([
            iterator.next(),
            new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), 2000))),
        ]);
        clearTimeout(timer); // 残すと、終わりが最大 2 秒遅れる
        if (next === null || next.done) break;
        lines.push(next.value);
    }
    rl.close();
    return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
