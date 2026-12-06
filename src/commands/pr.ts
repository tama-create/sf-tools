// sft pr: 次の段階へ PR を出す（出し先を確かめる）。本体は src/core/pr.ts
import { createAsk } from "../core/ai-answers.ts";
import type { Command } from "../core/command.ts";
import { runPr } from "../core/pr.ts";
import { openBrowser } from "../io/open-browser.ts";
import { realPromoteDeps } from "../io/promote-deps.ts";
import { askYesNo } from "../ui/confirm.ts";

export const prCommand: Command = {
  name: "pr",
  summary: "次の段階へ PR を出す（出し先を確かめる）",
  options: [
    { flag: "--create", summary: "ブラウザを開かずに、gh pr create で PR を作る（--title と --body-file が要る）" },
    { flag: "--title <題名>", summary: "PR の題名（--create のときだけ）" },
    { flag: "--body-file <ファイル>", summary: "PR の本文のファイル（--create のときだけ）" },
    { flag: "--status", summary: "判定して next-status.txt を書くだけ（ランチャーが裏で動かす）" },
    { flag: "-v, --verbose", summary: "コマンドの応答をコンソールにも表示する" },
  ],
  users: ["human", "ai"],
  exitCodes: [{ code: 20, summary: "確認待ち（AI 操作で、pr.create の答えがない）" }],
  questions: ["pr.create"],
  menu: { label: "PullRequest", order: 5, description: "次の段階へプルリクエストを出す（出し先を確かめる）", group: 1 },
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
