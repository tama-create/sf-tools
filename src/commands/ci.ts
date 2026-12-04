// sft ci <手順>: GitHub Actions のワークフローから呼ぶ手順（doc/rebuild-design.md 4.6）。
// yml の中のシェルを、ここに移していく。引数と終了コードは、版をまたいで凍結する（4.7）

import { runCheckBranch } from "../core/ci-check-branch.ts";
import { runReleaseInfo, runReleaseMark, runReleaseRun, runSlackRelease } from "../core/ci-release-steps.ts";
import type { Command } from "../core/command.ts";
import { EXIT } from "../core/exit-codes.ts";
import { runPromoteCheck } from "../core/promote-check.ts";
import type { ReleaseDeps } from "../core/release.ts";
import type { Toolbox } from "../core/toolbox.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { realPromoteDeps } from "../io/promote-deps.ts";
import { askYesNo } from "../ui/confirm.ts";

const releaseDeps = (box: Toolbox): ReleaseDeps => ({
  loadCapability: () => loadCapabilityTable(box.env),
  confirm: (q) => askYesNo(box.input, q),
});

const STEPS = ["promote-check", "check-branch", "release-info", "release-run", "release-mark", "slack-release"] as const;

export const ciCommand: Command = {
  name: "ci",
  summary: "GitHub Actions から呼ぶ手順（promote-check など）",
  options: [
    { flag: "release-info", summary: "wf-release のリリース先の確認（BASE_REF・PR_TITLE_RAW・PR_NUMBER_RAW）" },
    { flag: "release-run", summary: "wf-release のリリース実行（SOURCE_BRANCH・BASE_REF）" },
    { flag: "release-mark", summary: "リリースの印（commit status）を付ける（REPOSITORY・HEAD_SHA・BASE_REF・PR_NUMBER・RUN_ID）" },
    { flag: "slack-release", summary: "Slack にリリースの結果を通知する（失敗しても、ステップは失敗にしない）" },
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
    if (step === "release-info") return runReleaseInfo(box);
    if (step === "release-mark") return runReleaseMark(box);
    if (step === "slack-release") return runSlackRelease(box);
    if (step === "release-run") return runReleaseRun(box, releaseDeps(box));
    if (step === "promote-check") return runPromoteCheck(rest, box, realPromoteDeps(box));
    box.output.err(`[ERROR] 知らない手順: ${step ?? "（なし）"}（${STEPS.join("・")}）`);
    return EXIT.failure;
  },
};
