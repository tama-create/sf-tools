/**
 * sft deploy: 現在の開発物を、接続先の組織へ強制リリースする（個人用の Sandbox・Developer Edition・Scratch Org 用）。本体は src/core/daily/deploy.ts
 *
 * @packageDocumentation
 */

import { runDeploy } from "../core/daily/deploy.ts";
import { createAsk } from "../core/shared/ai-answers.ts";
import type { Command } from "../core/shared/command.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { askYesNo } from "../ui/confirm.ts";

/** sft deploy のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const deployCommand: Command = {
    name: "deploy",
    summary: "現在の開発物を、接続先の組織へ強制リリースする（個人用の組織）",
    options: [
        { flag: "-n, --no-open", summary: "ブラウザを開かない" },
        { flag: "-t, --target ALIAS", summary: "接続先組織のエイリアス" },
        { flag: "-j, --json", summary: "sf のコマンドに --json を付ける" },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
        { flag: "-f, --force, -r, --release", summary: "受け付けるだけ（deploy は、いつも上書きでリリースする）" },
    ],
    audience: "developer",
    users: ["human", "ai"],
    exitCodes: [{ code: 20, summary: "確認待ち（AI 操作で、deploy.force の答えがない）" }],
    questions: ["deploy.force"],
    menu: { label: "Deploy", order: 4, description: "現在接続中の組織へリリース", group: 1, confirm: true },
    run: async (args, box) => {
        const human = (q: string) => askYesNo(box.input, q);
        let ask: ReturnType<typeof createAsk>;
        try {
            ask = createAsk(box, "deploy", human);
        } catch (e) {
            box.output.err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            return 1;
        }
        return runDeploy(args, box, { loadCapability: () => loadCapabilityTable(box.env), confirm: human }, ask);
    },
};
