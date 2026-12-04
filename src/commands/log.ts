// sft log: AI の開発サイクル用のデバッグログ（doc/sf-log-design.md）。いまは summarize（手元の目録からの要約）だけ。
// 取得（pull）・start・stop・collect などは、シェル版（sf-log.sh）のまま（doc/rebuild-coverage.md）
import type { Command } from "../core/command.ts";
import { runLogSummarize } from "../core/log-summarize.ts";
import { realLogSummarizeDeps } from "../io/log-deps.ts";

export const logCommand: Command = {
  name: "log",
  summary: "デバッグログの要約を作る（log summarize。手元の目録だけを読む。組織には触れない）",
  options: [
    { flag: "summarize", summary: "手元の目録（logs/apex/.index）から、要約（logs/apex/latest.md）を作る" },
    { flag: "--max N", summary: "要約に入れるログの数の上限（既定 50。超えたら新しいほうから）" },
    { flag: "--since 分", summary: "しおりを使わず、直近 N 分に始まったログを要約する" },
  ],
  users: ["ai", "human"],
  exitCodes: [],
  questions: [],
  run: async (args, box) => {
    const [sub, ...rest] = args;
    if (sub !== "summarize") {
      box.output.err(`[ERROR] サブコマンドを指定してください（summarize）: ${sub ?? ""}`);
      return 1;
    }
    return runLogSummarize(rest, box, realLogSummarizeDeps(box));
  },
};
