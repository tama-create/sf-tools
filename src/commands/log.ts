/**
 * sft log: AI の開発サイクル用のデバッグログ（doc/design/sf-log-design.md）。いまは pull（組織から取って要約）・summarize（手元の目録からの要約）・
 * status（読み取りのみ）・auto on|off（このプロジェクトの答え）・start・stop（手動）。取得役（ランチャーの裏）と自動の取り始めは、
 * sft の起動（src/core/log/log-session.ts）が動かす
 *
 * @packageDocumentation
 */

import { runLogAuto } from "../core/log/log-auto.ts";
import { runLogPull } from "../core/log/log-pull.ts";
import { runLogStart, runLogStop } from "../core/log/log-start.ts";
import { runLogStatus } from "../core/log/log-status.ts";
import { runLogSummarize } from "../core/log/log-summarize.ts";
import { createAsk } from "../core/shared/ai-answers.ts";
import type { Command } from "../core/shared/command.ts";
import { folderLock, pidAlive, realLogPullDeps, realLogSummarizeDeps } from "../io/log-deps.ts";
import { askYesNo } from "../ui/confirm.ts";

/** sft log のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const logCommand: Command = {
    name: "log",
    summary: "デバッグログを組織から取り、AI 向けの要約を作る（log pull。組織には書き込まない）",
    options: [
        {
            flag: "pull",
            summary:
                "新しいログを組織から取り（自分のログだけ）、要約（logs/apex/latest.md）を作る（-o ALIAS で組織を指定）",
        },
        {
            flag: "start [-o ALIAS] [--level standard|detail] [--hours N] [-y]",
            summary: "取り始める（TraceFlag を作る・延ばす。-y で確認を省く。AI 操作では、-y は使えず、確認待ち 20）",
        },
        {
            flag: "stop [-o ALIAS]",
            summary: "止める（自分が作った TraceFlag を消す。手元のログは残す。AI 操作では、確認待ち 20）",
        },
        { flag: "summarize", summary: "手元の目録（logs/apex/.index）から、要約（logs/apex/latest.md）を作る" },
        {
            flag: "status",
            summary: "手元の記録と、組織の TraceFlag・ログの本数を表示する（読み取りのみ。-o ALIAS で組織を指定）",
        },
        {
            flag: "auto on|off",
            summary:
                "ランチャーを開くときに自動で取るか（logs/apex/.consent）を変える（-o ALIAS で組織を指定。AI 操作では、確認待ち 20）",
        },
        { flag: "--max N", summary: "pull・summarize: 要約に入れるログの数の上限（既定 50。超えたら新しいほうから）" },
        { flag: "--since 分", summary: "pull・summarize: しおりを使わず、直近 N 分に始まったログを要約する" },
    ],
    audience: "developer",
    users: ["ai", "human"],
    exitCodes: [{ code: 20, summary: "確認待ち（AI 操作で、log.start・log.replace の答えがない）" }],
    questions: ["log.start", "log.replace"],
    run: async (args, box) => {
        const [sub, ...rest] = args;
        if (sub === "status") return runLogStatus(rest, box, { pidAlive });
        if (sub === "auto") return runLogAuto(rest, box, { lock: folderLock() });
        if (sub === "pull") return runLogPull(rest, box, realLogPullDeps(box));
        if (sub === "stop") return runLogStop(rest, box, { lock: folderLock(), pidAlive, pid: process.pid });
        if (sub === "start") {
            let ask: ReturnType<typeof createAsk>;
            try {
                ask = createAsk(box, "log", (q) => askYesNo(box.input, q));
            } catch (e) {
                box.output.err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
                return 1;
            }
            return runLogStart(rest, box, { lock: folderLock(), pidAlive, pid: process.pid }, ask);
        }
        if (sub !== "summarize") {
            box.output.err(
                `[ERROR] サブコマンドを指定してください（pull / start / stop / summarize / status / auto）: ${sub ?? ""}`,
            );
            return 1;
        }
        return runLogSummarize(rest, box, realLogSummarizeDeps(box));
    },
};
