/**
 * 管理者専用のコマンドの、始めの確認。診断・調査・組織や GitHub の読み取りより先に通す（管理者でない人を、何も始めないうちに止める）。
 *   1. 赤い枠の警告（shared/admin-warning.ts）
 *   2. gh の認証ユーザーが、オーナーか、オーナーの組織の有効な管理者か。違えば、聞かずに止める
 *   3. 「<オーナー/リポジトリ> で、続けますか？」（Y/N/q。AI 操作で答えがなければ、確認待ち）
 * 実行の直前の確認（することを見せてから聞く）は、これとは別に、それぞれのコマンドが出す。
 * 使うのは、調べてから変更するコマンド（project verify・upgrade・reconnect・add-tier・remove-tier と、手で動かす metasync）。
 * 何も変えない呼び方（--check・--plan など）では、使わない。始めに調べるものがないコマンド（update-secret など）は、自分で警告と確認を出す
 *
 * @packageDocumentation
 */
import { adminWarning } from "../shared/admin-warning.ts";
import type { Ask } from "../shared/ai-answers.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { ghOwnerProblem } from "./update-secret.ts";

/** 止める理由と終了コード（1 = 管理者でない・いいえ / 20 = AI 操作の確認待ち。理由は、確認の部品が出すので空） */
export type GateStop = { code: number; message: string };

/** 始めの確認（冒頭の説明）。進んでよければ null。details は、そのコマンドが何をするか（枠の中に 1 行ずつ）。repo は「オーナー/リポジトリ」 */
export async function adminGate(
    box: Toolbox,
    ask: Ask,
    details: readonly string[],
    repo: string,
): Promise<GateStop | null> {
    adminWarning(box, details);
    const problem = await ghOwnerProblem(box, repo.split("/")[0] ?? "");
    if (problem !== null) return { code: 1, message: problem };
    const a = await ask("", `${repo} で、続けますか？`);
    if (a === "need") return { code: 20, message: "" };
    return a === "yes" ? null : { code: 1, message: "中断しました。" };
}
