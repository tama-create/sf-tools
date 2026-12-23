/**
 * sft pr: 次の段階へ PR を出す（出し先を確かめる）。本体は src/core/daily/pr.ts
 * ランチャーの項目にはしない（PR は、Push の最後に出す。Push 済みで PR だけ出し直したいときに、このコマンドを使う）
 *
 * @packageDocumentation
 */

import { runPr } from "../core/daily/pr.ts";
import { createAsk } from "../core/shared/ai-answers.ts";
import type { Command } from "../core/shared/command.ts";
import { openBrowser } from "../io/open-browser.ts";
import { realPromoteDeps } from "../io/promote-deps.ts";
import { askYesNo } from "../ui/confirm.ts";

/** sft pr のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const prCommand: Command = {
    name: "pr",
    summary: "次の段階へ PR を出す（出し先を確かめる）",
    options: [
        { flag: "--create", summary: "ブラウザを開かずに、gh pr create で PR を作る（--title と --body-file が要る）" },
        { flag: "--title <題名>", summary: "PR の題名（--create のときだけ）" },
        { flag: "--body-file <ファイル>", summary: "PR の本文のファイル（--create のときだけ）" },
        {
            flag: "--auto",
            summary:
                "出し先を確かめて聞き、Y なら gh で PR を作る（題名はブランチ名・本文はコミットの一覧。gh が使えなければ、ブラウザで PR 作成の画面を開く。sft push の最後に呼ばれる）",
        },
        { flag: "--status", summary: "判定して next-status.txt を書くだけ（ランチャーが裏で動かす）" },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
    ],
    audience: "developer",
    users: ["human", "ai"],
    exitCodes: [{ code: 20, summary: "確認待ち（AI 操作で、pr.create の答えがない）" }],
    questions: ["pr.create"],
    run: async (args, box) => {
        let ask: ReturnType<typeof createAsk>;
        try {
            ask = createAsk(box, "pr", (q) => askYesNo(box.input, q));
        } catch (e) {
            box.output.err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            return 1;
        }
        return runPr(args, box, { promote: realPromoteDeps(box), openBrowser }, ask);
    },
};
