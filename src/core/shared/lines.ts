/**
 * 少しずつ届く出力を、行にまとめて、伏せ字にしてから渡す。
 * 標準出力と標準エラーは、別々の入れ物にすること（混ぜると、行の途中に割り込まれて、秘密の値が 2 つに割れ、伏せ字が効かない）
 *
 * @packageDocumentation
 */
import { createLineMasker } from "./mask.ts";

/** 出力を行にまとめて出す部品（push で足し、flush で残りを出す） */
export type LineWriter = {
    push: (chunk: string) => void;
    /** 残り（改行のない最後の行）を出す */
    flush: () => void;
};

/** 少しずつ届く出力を、行にまとめ、秘密を伏せ字にしてから emit に渡す部品を作る */
export function createLineWriter(emit: (line: string) => void): LineWriter {
    let pending = "";
    const mask = createLineMasker();
    const send = (line: string) => {
        const safe = mask(line.replace(/\r$/, ""));
        if (safe !== null) emit(safe);
    };
    return {
        push: (chunk) => {
            const lines = (pending + chunk).split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) send(line);
        },
        flush: () => {
            if (pending !== "") send(pending);
            pending = "";
        },
    };
}
