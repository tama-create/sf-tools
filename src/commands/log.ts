// sft log: AI の開発サイクル用のデバッグログ（doc/sf-log-design.md）。いまは pull（組織から取って要約）・summarize（手元の目録からの要約）・
// status（読み取りのみ）・auto on|off（このプロジェクトの答え）だけ。start・stop・取得役などは、シェル版（sf-log.sh）のまま（doc/rebuild-coverage.md）
import type { Command } from "../core/command.ts";
import { runLogAuto } from "../core/log-auto.ts";
import { runLogPull } from "../core/log-pull.ts";
import { runLogStatus } from "../core/log-status.ts";
import { runLogSummarize } from "../core/log-summarize.ts";
import { realLogPullDeps, realLogSummarizeDeps } from "../io/log-deps.ts";

export const logCommand: Command = {
  name: "log",
  summary: "デバッグログを組織から取り、AI 向けの要約を作る（log pull。組織には書き込まない）",
  options: [
    { flag: "pull", summary: "新しいログを組織から取り（自分のログだけ）、要約（logs/apex/latest.md）を作る（-o ALIAS で組織を指定）" },
    { flag: "summarize", summary: "手元の目録（logs/apex/.index）から、要約（logs/apex/latest.md）を作る" },
    { flag: "status", summary: "手元の記録と、組織の TraceFlag・ログの本数を表示する（読み取りのみ。-o ALIAS で組織を指定）" },
    { flag: "auto on|off", summary: "sf-start のときに自動で取るか（logs/apex/.consent）を変える（-o ALIAS で組織を指定）" },
    { flag: "--max N", summary: "要約に入れるログの数の上限（既定 50。超えたら新しいほうから）" },
    { flag: "--since 分", summary: "しおりを使わず、直近 N 分に始まったログを要約する" },
  ],
  users: ["ai", "human"],
  exitCodes: [],
  questions: [],
  run: async (args, box) => {
    const [sub, ...rest] = args;
    if (sub === "status") return runLogStatus(rest, box);
    if (sub === "auto") return runLogAuto(rest, box);
    if (sub === "pull") return runLogPull(rest, box, realLogPullDeps(box));
    if (sub !== "summarize") {
      box.output.err(`[ERROR] サブコマンドを指定してください（pull / summarize / status / auto）: ${sub ?? ""}`);
      return 1;
    }
    return runLogSummarize(rest, box, realLogSummarizeDeps(box));
  },
};
