/**
 * AI 操作（SF_TOOLS_AI=1）の守り（doc/design/ai-operation-design.md 3 章・4.3）。入口（src/cli.ts）で掛ける。
 *   - AI が動かさないコマンド（区分 C・D）は、始める前に、確認待ち（名前なし。20）で止める。git のフック（hook run）は通す。log は、stop・auto on/off・start -y だけを止める（ほかは通す。start は log.start の確認で止まる）
 *   - 入力の部品は、何も読まずに、確認待ちで止める（確認の名前を付け忘れた質問でも、標準入力の文字を答えにしない）。
 *     答えは SF_TOOLS_ANSWERS だけ（ai-answers.ts）
 *
 * @packageDocumentation
 */
import type { Input, Toolbox } from "./toolbox.ts";

/** AI 操作で、入力を読もうとした（確認待ちで止まる） */
export class AiInputStop extends Error {
    constructor() {
        super("AI 操作では、入力を読みません");
    }
}

/** AI が動かさないコマンド。引数なしの起動は "" */
const BLOCKED = ["", "switch-org", "doctor", "update-cli", "admin", "project", "metasync", "release", "ci"];

/** AI 操作で止めるコマンドなら、その呼び方（表示用）。動かしてよければ null */
export function aiBlocked(sub: string | undefined, args: readonly string[]): string | null {
    const name = sub ?? "";
    if (BLOCKED.includes(name)) return name === "" ? "sft（引数なし）" : `sft ${name}`;
    if (name === "hook") return args[0] === "run" ? null : "sft hook install / remove";
    if (name !== "log") return null;
    if (args[0] === "stop") return "sft log stop";
    if (args[0] === "auto" && args.some((a) => a === "on" || a === "off")) return "sft log auto on / off";
    if (args[0] === "start" && args.some((a) => a === "-y" || a === "--yes")) return "sft log start -y";
    return null;
}

/** 入力を読まずに、確認待ちを出して止める入力の部品。stopped は、止まったかどうか */
export function aiInput(box: Toolbox): { input: Input; stopped: () => boolean } {
    let stopped = false;
    const stop = async (prompt: string): Promise<never> => {
        stopped = true;
        box.output.err(`[確認待ち] (名前なし): ${prompt.trim()}`);
        throw new AiInputStop();
    };
    return { input: { readKey: stop, readChoice: stop, readLine: stop, readSecret: stop }, stopped: () => stopped };
}
