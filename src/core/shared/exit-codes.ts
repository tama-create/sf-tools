/**
 * 全体で共通の終了コード（doc/design/rebuild-design.md 5.1）。
 * ほかの意味のあるコードは、コマンドごとに、サブコマンドの定義（command.ts の exitCodes）に書く
 *
 * @packageDocumentation
 */
export const EXIT = {
    /** 成功 */
    ok: 0,
    /** 失敗 */
    failure: 1,
    /** AI 操作の確認待ち */
    needAnswer: 20,
    /** Ctrl+C での中断 */
    interrupted: 130,
} as const;

/**
 * 共通の終了コードの説明（文書の生成に使う。`EXIT` のすべての名前に、説明が要る）。
 * 値の順は、数の小さい順
 */
export const EXIT_SUMMARY: Readonly<Record<keyof typeof EXIT, string>> = {
    ok: "成功",
    failure: "失敗",
    needAnswer: "AI 操作の確認待ち（質問に答えて、もう一度実行する）",
    interrupted: "Ctrl+C での中断",
};
