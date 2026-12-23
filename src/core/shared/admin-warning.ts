/**
 * 管理者専用のコマンドの、始めに出す警告（赤い枠）。文面と形は、どのコマンドでも同じにする（ここだけに書く）。
 *   - 必ず、すぐあとの確認（Y/N/q。sft project create の開始画面は Enter）と組で使う。表示だけで先へ進めない
 *   - 組織・GitHub・手元を何も変えない呼び方（sft project status・--check・--plan など）では、出さない
 *   - 赤は、画面に出すときに付ける（log-format.ts の colorLines が、枠の行を見分ける）。色を出せない場所でも、枠と文は残る
 *
 * @packageDocumentation
 */
import type { Toolbox } from "./toolbox.ts";

const MIN_WIDTH = 54;

/** 画面での幅（全角は 2） */
const widthOf = (text: string) => [...text].reduce((w, ch) => w + ((ch.codePointAt(0) ?? 0) > 0x7e ? 2 : 1), 0);

/** 管理者専用の警告を、枠で出す。details は、そのコマンドが何をするか（1 行ずつ） */
export function adminWarning(box: Toolbox, details: readonly string[]): void {
    const lines = [
        "  !!  このコマンドは管理者専用です",
        "      管理者以外は絶対に実行しないでください",
        "",
        ...details.map((d) => `      ${d}`),
    ];
    const width = Math.max(MIN_WIDTH, ...lines.map((l) => widthOf(l) + 2));
    const { err } = box.output;
    err("");
    err(`╔${"═".repeat(width)}╗`);
    for (const l of lines) err(`║${l}${" ".repeat(width - widthOf(l))}║`);
    err(`╚${"═".repeat(width)}╝`);
    err("");
}
