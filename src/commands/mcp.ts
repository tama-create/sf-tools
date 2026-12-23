/**
 * sft mcp: sft の毎日の操作を、MCP（AI エージェントとの連携）の道具として出す。標準入出力で、1 行に 1 つの JSON-RPC を話す。
 *
 * 【使い方】
 *   sft mcp          （force-* の中で動かす。エージェントの設定に、このコマンドを書く）
 *
 * 【出す道具】
 *   sft_status・sft_check・sft_dryrun・sft_pr_status・sft_log_pull（読むだけ）と、sft_deploy・sft_push（書く。確認の質問で止まる）。
 *   **書く道具の確認に、AI は答えを渡せない**（人が、VS Code の拡張機能の「画面で実行」か端末で答える）
 *
 * 【補足】
 *   - 標準出力には、JSON-RPC の行だけを出す。設計は doc/design/mcp-design.md
 *   - GitHub Actions 上では動かさない
 *
 * @packageDocumentation
 */
import { basename } from "node:path";
import type { Command } from "../core/shared/command.ts";
import { EXIT } from "../core/shared/exit-codes.ts";
import { McpServer } from "../core/shared/mcp.ts";
import { makeCall, makePending, serveMcp } from "../io/mcp-server.ts";
import { readVersion } from "../io/package-version.ts";

/** `sft mcp` のサブコマンドの定義 */
export const mcpCommand: Command = {
    name: "mcp",
    summary: "sft の毎日の操作を、MCP（AI エージェントとの連携）の道具として出す（標準入出力）",
    options: [],
    audience: "auto",
    users: ["ai", "human"],
    exitCodes: [],
    questions: [],
    run: async (args, box) => {
        if (args.length > 0) {
            box.output.err("[ERROR] 使い方: sft mcp（引数はありません）");
            return EXIT.failure;
        }
        if (box.env("GITHUB_ACTIONS") === "true") {
            box.output.err("[ERROR] GitHub Actions 上では、sft mcp を動かせません。");
            return EXIT.failure;
        }
        const entry = process.argv[1];
        if (entry === undefined) {
            box.output.err("[ERROR] sft の入口の場所を取れません。");
            return EXIT.failure;
        }
        const server = new McpServer({
            version: readVersion(),
            inProject: basename(process.cwd()).startsWith("force-"),
            call: makeCall(box, entry),
            pending: makePending(box),
        });
        try {
            await serveMcp(server);
        } finally {
            server.close();
        }
        return EXIT.ok;
    },
};
