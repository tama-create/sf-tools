// sft ci <手順>: GitHub Actions のワークフローから呼ぶ手順（doc/rebuild-design.md 4.6）。
// yml の中のシェルを、ここに移していく。引数と終了コードは、版をまたいで凍結する（4.7）

import { runCheckBranch } from "../core/ci-check-branch.ts";
import type { Command } from "../core/command.ts";
import { EXIT } from "../core/exit-codes.ts";
import { runPromoteCheck } from "../core/promote-check.ts";
import { realPromoteDeps } from "../io/promote-deps.ts";

const STEPS = ["promote-check", "check-branch"] as const;

export const ciCommand: Command = {
  name: "ci",
  summary: "GitHub Actions から呼ぶ手順（promote-check など）",
  options: [
    { flag: "check-branch", summary: "wf-validate の対象ファイル確認（環境変数 HEAD_REF・BASE_REF・GITHUB_OUTPUT）" },
    {
      flag: "promote-check --pr <番号> [--only sequence|stack] [--json]",
      summary: "一方通行のリリース（develop → staging → main）を確かめる",
    },
    { flag: "promote-check --plan [--json]", summary: "手元のブランチの、次に出してよい段階を計算する" },
  ],
  users: ["actions", "human", "ai"],
  exitCodes: [
    { code: 1, summary: "promote-check: 一方通行の決まりを破っている" },
    { code: 1, summary: "check-branch: main を取得できない（段階を判定できない）" },
    { code: 2, summary: "promote-check: 判断できない（前提を満たさない）" },
  ],
  questions: [],
  run: async (args, box) => {
    const [step, ...rest] = args;
    if (step === "check-branch") return runCheckBranch(box);
    if (step === "promote-check") return runPromoteCheck(rest, box, realPromoteDeps(box));
    box.output.err(`[ERROR] 知らない手順: ${step ?? "（なし）"}（${STEPS.join("・")}）`);
    return EXIT.failure;
  },
};
