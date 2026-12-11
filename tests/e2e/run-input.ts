// tests/e2e/run-input.ts - e2e の通し検証が、sft の質問に流す標準入力（質問の順番に依存する。質問を変えたら、ここも直すこと）
// tests/e2e/lib.sh の e2e_make_input / e2e_make_identity_input の移し先（段階 6 の C。doc/stage6-plan.md）。純粋な関数だけ（外との出入りなし）。
//
// sft project create に流す入力（質問の順番）:
//   Phase 1 続行 Y → Phase 2 確認 Y → 環境種別 2（検証）→ 検証環境で続行 Y（配布版 main は、環境種別 1 のみ）→ Phase 5 ブランチの番号
//   → Phase 6 PAT（先頭の改行は、直前の入力の残りを秘密の入力が空行として無視する。Token は、GitHub に問い合わせて検証される。値は、画面に出ない）
//   → 空行（Phase 7 の Enter）→ Slack Token → チャンネル ID → 空行（招待の Enter）
//   → Phase 10 ログイン先 1（login.salesforce.com。アプリの種類は聞かない: 既定は外部クライアントアプリ。ログイン先は、段階の数だけ聞かれる）
//   Phase 5 の番号は、層数と逆（3 層 = 1、2 層 = 2、1 層 = 3）。
//   配布版（main）で、手元の sf-tools が main 以外のブランチのときは、Phase 2 が「ローカルは X ですが、選択は main です」と聞くため、Y を 1 つ足す

export type ToolsBranch = "development" | "main";

/** 入力に使う鍵一式の値（Token など。値は、入力の中にだけ入り、ほかには出さない） */
export type InputSecrets = { pat: string; slack: string; channel: string };

/**
 * sft project create に流す入力の行。layout は 1（main のみ）・2（+ staging）・3（+ develop）。それ以外は null。
 * localBranch: 手元の sf-tools の現在のブランチ（ブランチでなければ null）。配布版のときだけ、main 以外なら、確認の Y を足す
 */
export function makeInput(
    layout: number,
    tools: ToolsBranch,
    secrets: InputSecrets,
    localBranch: string | null,
): string[] | null {
    const choice = layout === 1 ? "3" : layout === 2 ? "2" : layout === 3 ? "1" : null;
    if (choice === null) return null;
    const lines: string[] = [];
    if (tools === "main") {
        lines.push("Y", "Y", "1");
        if (localBranch !== null && localBranch !== "main") lines.push("Y");
    } else {
        lines.push("Y", "Y", "2", "Y");
    }
    lines.push(choice, secrets.pat, "", secrets.slack, secrets.channel, "");
    for (let i = 0; i < layout; i++) lines.push("1");
    return lines;
}

/**
 * 対話（引数なし）で sft project create を実行するときの、先頭の入力（オーナーの選択 → XXXX → 確認）。makeInput の前に流す。
 * オーナーの候補は、sft と同じ（ghOwnerCandidates admin）。候補が複数 → 番号で選ぶ（候補の中の位置）/ 1 つ → 自動（入力なし）/ なし → オーナーを入力。
 * 候補にオーナーがない（選べない）→ null
 */
export function makeIdentityInput(owner: string, project: string, candidates: readonly string[]): string[] | null {
    const cands = candidates.filter((c) => c !== "");
    const lines: string[] = [];
    if (cands.length > 1) {
        const idx = cands.indexOf(owner);
        if (idx < 0) return null;
        lines.push(String(idx + 1));
    } else if (cands.length === 1) {
        if (cands[0] !== owner) return null;
    } else {
        lines.push(owner);
    }
    lines.push(project, "Y");
    return lines;
}

/** 入力の行を、標準入力に渡す 1 つの文字列にする（各行の末尾に改行） */
export const toStdin = (lines: readonly string[]): string => lines.map((l) => `${l}\n`).join("");

/**
 * 中断→再開（--interrupt）の、再開の入力: [オーナーの選択・XXXX・確認] → 管理者向けの警告の確認 Y → 「続きをやる」1 → Phase 10 のログイン先（段階の数だけ 1）
 */
export function makeResumeInput(identity: readonly string[], layout: number): string[] {
    const lines = [...identity, "Y", "1"];
    for (let i = 0; i < layout; i++) lines.push("1");
    return lines;
}
