/**
 * 文字の入力と、番号の選択（今の lib/input.sh の read_or_quit・read_secret と、番号のメニューを引き継ぐ）。人に聞くときだけ使う
 * （AI 操作・Actions は、呼ぶ前に止める）。q で中断・Ctrl+C は中断・入力の終わり（答える人がいない）は中断
 *
 * @packageDocumentation
 */
import type { Input, Output } from "../core/shared/toolbox.ts";

/** 文字の入力の結果（入力・q で中断・Ctrl+C） */
export type Text = { kind: "text"; value: string } | { kind: "quit" } | { kind: "interrupted" };

const ctrlC = String.fromCharCode(3);

/** 空でない 1 行を読む（空の Enter は聞き直す）。q だけの行は中断 */
export async function readOrQuit(input: Input, prompt: string): Promise<Text> {
    for (;;) {
        const line = await input.readLine(prompt);
        if (line === null) return { kind: "quit" };
        if (line === ctrlC) return { kind: "interrupted" };
        if (line === "") continue;
        if (line === "q" || line === "Q") return { kind: "quit" };
        return { kind: "text", value: line };
    }
}

/** 表示しない入力の結果（入力・q で中断・Ctrl+C・端末でなく受け付けない） */
export type Secret =
    { kind: "secret"; value: string } | { kind: "quit" } | { kind: "interrupted" } | { kind: "no-tty" };

/** 表示しない入力（空の Enter は聞き直す）。端末でなければ受け付けない（設計 5.5）。値は、画面にもログにも出さない */
export async function readSecretValue(input: Input, prompt: string): Promise<Secret> {
    for (;;) {
        const value = await input.readSecret(prompt);
        if (value === "no-tty") return { kind: "no-tty" };
        if (value === null) return { kind: "quit" };
        if (value === ctrlC) return { kind: "interrupted" };
        if (value === "") continue;
        return { kind: "secret", value };
    }
}

/** 番号の選択の結果（選んだ番号・q で中断・Ctrl+C） */
export type Choice = { kind: "chosen"; index: number } | { kind: "quit" } | { kind: "interrupted" };

/**
 * 番号で選ぶ（1 から）。9 個までは、キー 1 つ（端末では Enter が要らない）。10 個からは、番号を打って Enter。
 * 範囲の外・数字でない入力は、聞き直す
 */
export async function chooseNumber(
    input: Input,
    output: Output,
    title: string,
    items: readonly string[],
): Promise<Choice> {
    output.err(title);
    for (const [i, item] of items.entries()) output.err(`  ${i + 1}) ${item}`);
    const prompt = `  番号を選んでください（1〜${items.length} / q で中断）: `;
    for (;;) {
        const got = items.length <= 9 ? await input.readKey(prompt) : await input.readLine(prompt);
        if (got === null) return { kind: "quit" };
        if (got === ctrlC) return { kind: "interrupted" };
        const v = got.trim();
        if (v === "q" || v === "Q") return { kind: "quit" };
        if (/^[0-9]+$/.test(v)) {
            const n = Number(v);
            if (n >= 1 && n <= items.length) return { kind: "chosen", index: n - 1 };
        }
    }
}

/** ログイン先の選択（core/login-url.ts）などに渡す、1 行の入力の組（text: 空は聞き直し・q で "quit" / line: 空も返す） */
export function loginPrompts(input: Input): {
    text: (prompt: string) => Promise<string | "quit">;
    line: (prompt: string) => Promise<string | null>;
} {
    return {
        text: async (prompt) => {
            const r = await readOrQuit(input, prompt);
            return r.kind === "text" ? r.value : "quit";
        },
        line: (prompt) => input.readLine(prompt),
    };
}
