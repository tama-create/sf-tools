/**
 * sft job: 作業用のブランチとジョブフォルダの準備。本体は src/core/daily/job.ts。
 * どこで実行しても、作業フォルダ（~/sft-work。src/io/work-root.ts）へ移ってから動く
 *
 * @packageDocumentation
 */

import { runJob } from "../core/daily/job.ts";
import { createAsk } from "../core/shared/ai-answers.ts";
import type { Command } from "../core/shared/command.ts";
import { realJobDeps } from "../io/job-deps.ts";
import { enterWorkRoot } from "../io/work-root.ts";
import { askYesNo } from "../ui/confirm.ts";

/** sft job のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const jobCommand: Command = {
    name: "job",
    summary:
        "作業用のブランチを main から作り、ジョブフォルダにクローンして、ランチャーを開く（AI 操作では、クローンまで）",
    options: [
        {
            flag: "--name ジョブ名",
            summary:
                "ジョブ名（英数字で始まり、英数字・-・_ の 1〜50 文字。main・staging・develop・admin は不可）。省くと入力する",
        },
        {
            flag: "--project XXXX",
            summary: "プロジェクト名（force-XXXX の XXXX）。省くと、作業フォルダのクローンから選ぶか、入力する",
        },
        {
            flag: "--owner OWNER",
            summary: "GitHub のオーナー。省くと、作業フォルダのクローンか gh の候補から選ぶか、入力する",
        },
    ],
    audience: "developer",
    users: ["human", "ai"],
    exitCodes: [{ code: 20, summary: "確認待ち（AI 操作で、job.resume・job.existing・job.create の答えがない）" }],
    questions: ["job.resume", "job.existing", "job.create"],
    run: async (args, box) => {
        let ask: ReturnType<typeof createAsk>;
        try {
            ask = createAsk(box, "job", (q) => askYesNo(box.input, q));
        } catch (e) {
            box.output.err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            return 1;
        }
        if (!enterWorkRoot(box)) return 1;
        return runJob(args, box, realJobDeps(box), ask);
    },
};
