/**
 * AI 操作（SF_TOOLS_AI=1）の、確認の答えの受け取りと、確認待ちの停止（仕様の正本は doc/design/ai-operation-design.md の 4 章）。
 * SF_TOOLS_ANSWERS は「名前=y|n」の空白区切り。名前は <コマンド>.<質問>。形の誤り・同じ名前が 2 つ → 中断（推測で読まない）。
 * 自分のコマンドの先頭の名前（と update.）の答えだけを使い、1 回の実行（プロセス）で 1 回だけ使う（同じコマンドを続けて動かしても、使い回さない）。子のプロセスには渡さない（src/io/run.ts）。答えがない質問は、確認待ち（終了コード 20）で止まる
 *
 * @packageDocumentation
 */
import type { Toolbox } from "./toolbox.ts";

/** 確認の答え（画面の部品 src/ui/confirm.ts の Answer と同じ。core は ui を読み込まないため、ここにも書く） */
export type Answer = "yes" | "no" | "quit" | "interrupted";

/** この実行で使った答えの名前（入力の部品ごと。同じプロセスでは、入力の部品は 1 つ） */
const spent = new WeakMap<Toolbox["input"], Set<string>>();

const ITEM = /^([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+)=([yn])$/;

/** SF_TOOLS_ANSWERS を読んだ結果（名前ごとの y / n・または、形の誤り） */
export type AnswerTable = { ok: true; items: Map<string, "y" | "n"> } | { ok: false; error: string };

/** SF_TOOLS_ANSWERS を読む。形が違う・同じ名前が 2 つあれば、失敗 */
export function parseAnswers(text: string): AnswerTable {
    const items = new Map<string, "y" | "n">();
    for (const item of text.split(/\s+/).filter((s) => s !== "")) {
        const m = ITEM.exec(item);
        if (m === null)
            return {
                ok: false,
                error: `SF_TOOLS_ANSWERS の形が正しくありません: ${item}（名前=y または 名前=n。名前は <コマンド>.<質問>）`,
            };
        const name = m[1] as string;
        if (items.has(name)) return { ok: false, error: `SF_TOOLS_ANSWERS に、同じ名前が 2 つあります: ${name}` };
        items.set(name, m[2] as "y" | "n");
    }
    return { ok: true, items };
}

/** 確認を出す関数。AI 操作でないときは、人に聞く。AI 操作で答えがなければ "need"（確認待ち。呼び出し側が、終了コード 20 で終わる） */
export type Ask = (name: string, question: string) => Promise<Answer | "need">;

/**
 * command は、自分のコマンドの短い名前（deploy など）。human は、人に聞く部品（画面）。
 * AI 操作で、SF_TOOLS_ANSWERS の形が誤っていれば、問い合わせのたびに失敗を返さず、ここで例外にする（中断）
 */
export function createAsk(box: Toolbox, command: string, human: (question: string) => Promise<Answer>): Ask {
    if (box.env("SF_TOOLS_AI") !== "1") return (_name, question) => human(question);
    const table = parseAnswers(box.env("SF_TOOLS_ANSWERS") ?? "");
    if (!table.ok) throw new Error(table.error);
    const mine = new Map(
        [...table.items].filter(([name]) => name.split(".")[0] === command || name.split(".")[0] === "update"),
    );
    if (mine.size > 0)
        box.output.err(`  （AI 経由の答えを受け取りました: ${[...mine].map(([k, v]) => `${k}=${v}`).join(" ")}）`);
    const used = spent.get(box.input) ?? new Set<string>();
    spent.set(box.input, used);
    return async (name, question) => {
        const answer = name === "" || used.has(name) ? undefined : mine.get(name);
        if (answer === undefined) {
            box.output.err(`[確認待ち] ${name === "" ? "(名前なし)" : name}: ${question.trim()}`);
            return "need";
        }
        used.add(name);
        box.output.err(`  （AI 経由の回答: ${name}=${answer}）`);
        return answer === "y" ? "yes" : "no";
    };
}
