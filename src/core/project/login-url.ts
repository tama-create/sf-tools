/**
 * ログイン先（URL）を選ぶ（sft project update-secret・sft のログインが使う）。
 * 組織の種類ではなく、ログイン先の URL を選ぶ（エイリアスの名前では決めない。Developer Edition や別名の本番もあるため）。
 *   [1] https://login.salesforce.com / [2] https://test.salesforce.com（Enter = 2。安全なおすすめ）/ [3] 組織の URL を入力（https で、
 *   salesforce.com または force.com 配下）。q・入力の終わりで中断。
 *   環境変数（envName。値は login / test / URL）があれば、聞かずにそれを使う（形が違えば、誤り）
 *
 * @packageDocumentation
 */
import type { Toolbox } from "../shared/toolbox.ts";

/** 本番・Developer Edition のログイン先 */
export const LOGIN_URL = "https://login.salesforce.com";
/** Sandbox のログイン先 */
export const TEST_URL = "https://test.salesforce.com";
const URL_RE = /^https:\/\/[A-Za-z0-9.-]+\.(salesforce\.com|force\.com)(\/\S*)?$/;

/** ログイン先を聞く部品（空でない 1 行・1 行） */
export type LoginUrlPrompts = {
    /** 空でない 1 行（q で中断は "quit"） */
    text: (prompt: string) => Promise<string | "quit">;
    /** 1 行（空も返す。入力の終わり・中断は null） */
    line: (prompt: string) => Promise<string | null>;
};

/** ログイン先の選択の結果（選んだ URL・中断・誤り） */
export type LoginUrlResult = { url: string } | { quit: true } | { error: string };

/** ログイン先の URL を選ぶ（環境変数があればそれ。なければ 3 択で聞く） */
export async function chooseLoginUrl(
    box: Toolbox,
    prompts: LoginUrlPrompts,
    target: { label: string; tier: string; envName: string; hint?: string },
): Promise<LoginUrlResult> {
    const err = (l: string) => box.output.err(l);
    const preset = box.env(target.envName) ?? "";
    if (preset !== "") {
        const url = preset === "login" ? LOGIN_URL : preset === "test" ? TEST_URL : preset.replace(/\/$/, "");
        if (!URL_RE.test(url))
            return { error: `${target.envName} の値が、Salesforce のログイン先として正しくありません: ${preset}` };
        err(`[INFO]   ${target.label}のログイン先: ${url}（環境変数 ${target.envName} の指定）`);
        return { url };
    }
    const hint =
        target.hint ??
        (target.tier === "main"
            ? "本番・Developer Edition・Trial など"
            : "Developer Edition・Trial など（※ Salesforce の本番は、main のみ）");
    // 選択肢は、質問の文の中に入れる（VS Code の画面では、この文から選択のダイアログを作る: vscode/src/menu-model.ts の numberedOptions）
    const question = [
        "",
        `  ▶ ${target.label}（${target.tier}）には、どこからログインしますか？`,
        `      [1] ${LOGIN_URL}   ${hint}`,
        `      [2] ${TEST_URL}    Sandbox   ← 安全なおすすめ（本番に影響しません）`,
        "      [3] 組織の URL を入力する   My Domain（例: https://会社名.my.salesforce.com）",
        "  ▶ 番号を選んでください [Enter=2 / 1 / 3 / q=中断]: ",
    ].join("\n");
    for (;;) {
        const ans = await prompts.line(question);
        if (ans === null || ans === "q" || ans === "Q") return { quit: true };
        let url = "";
        if (ans === "" || ans === "2") url = TEST_URL;
        else if (ans === "1") url = LOGIN_URL;
        else if (ans === "3") {
            for (;;) {
                const v = await prompts.text("  組織の URL（q で中断）: ");
                if (v === "quit") return { quit: true };
                url = v.replace(/\/$/, "");
                if (URL_RE.test(url)) break;
                err(
                    `[WARNING] 「${url}」は、Salesforce のログイン先の形式ではありません（https:// で始まり、salesforce.com または force.com のドメインです）。`,
                );
            }
        } else {
            err("  1・2・3 のいずれかを入力してください（Enter は 2）。");
            continue;
        }
        err(`[INFO]   ${target.label}のログイン先: ${url}`);
        return { url };
    }
}
