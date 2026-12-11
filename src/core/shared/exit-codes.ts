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
