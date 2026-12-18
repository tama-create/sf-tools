/**
 * ランチャーの裏で動かす準備。動かしている間の出力は画面に出さずにためて（メニューを崩さないため）、
 * 終わってから、警告かエラーがあるときだけ、まとめて渡す。
 *
 * @packageDocumentation
 */
import type { Toolbox } from "../shared/toolbox.ts";

/** 裏で動かす準備 1 つ */
export type Background = {
    /** 始める。job には、出力をためる Toolbox を渡す */
    start: (job: (box: Toolbox) => Promise<void>) => void;
    /** 動いていないか（始めていない・終わった） */
    done: () => boolean;
    /** 終わるまで待つ（失敗しても解決する） */
    wait: () => Promise<void>;
    /** 出すべき行を取り出す（1 回だけ）。動いている間・警告もエラーもないときは空 */
    take: () => string[];
};

/** 裏で動かす準備を作る */
export function createBackground(box: Toolbox): Background {
    let running: Promise<void> | null = null;
    let lines: string[] = [];
    const keep = (l: string): void => {
        lines.push(l);
    };
    const quiet: Toolbox = { ...box, output: { ...box.output, out: keep, err: keep } };
    return {
        start: (job) => {
            const p = Promise.resolve()
                .then(() => job(quiet))
                .catch((e: unknown) => keep(`[WARNING] 手元の準備に失敗しました: ${String(e)}`))
                .finally(() => {
                    if (running === p) running = null;
                });
            running = p;
        },
        done: () => running === null,
        wait: () => running ?? Promise.resolve(),
        take: () => {
            if (running !== null) return [];
            const got = lines;
            lines = [];
            return got.some((l) => /\[(WARNING|ERROR)\]/.test(l)) ? got : [];
        },
    };
}
