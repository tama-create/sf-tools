/**
 * [Y/N/q] の確認（今の lib/input.sh の ask_yn を引き継ぐ）。人に聞くときだけ使う（AI・Actions は、呼ぶ前に止める）
 *
 * @packageDocumentation
 */
import type { Input } from "../core/shared/toolbox.ts";

/** [Y/N/q] の確認の答え */
export type Answer = "yes" | "no" | "quit" | "interrupted";

const ctrlC = String.fromCharCode(3);

/** [Y/N/q] の確認を聞く。Y・N・q 以外のキーは、聞き直す */
export async function askYesNo(input: Input, question: string): Promise<Answer> {
    for (;;) {
        const key = await input.readKey(`  ${question} [Y/N/q]: `);
        // 入力が終わった（答える人がいない）ときは、中断にする
        if (key === null) return "quit";
        if (key === ctrlC) return "interrupted";
        const lower = key.toLowerCase();
        if (lower === "y") return "yes";
        if (lower === "n") return "no";
        if (lower === "q") return "quit";
    }
}
