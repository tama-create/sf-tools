/**
 * sft update-cli: npm・Salesforce CLI・SF-TOOLS・Git の更新（人が単独で動かす。自動では動かさない）。本体は src/core/shared/update-cli.ts
 *
 * @packageDocumentation
 */
import type { Command } from "../core/shared/command.ts";
import { runUpdateCli } from "../core/shared/update-cli.ts";
import { realUpdateCliDeps } from "../io/update-cli-deps.ts";

/** sft update-cli のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const updateCliCommand: Command = {
    name: "update-cli",
    summary:
        "npm・Salesforce CLI・SF-TOOLS（パソコンに入れた sft）・Git（Windows のみ）を最新にする（失敗しても続け、最後に一覧する）",
    options: [{ flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" }],
    audience: "developer",
    users: ["human"],
    exitCodes: [],
    questions: [],
    run: (args, box) => runUpdateCli(args, box, realUpdateCliDeps(box)),
};
