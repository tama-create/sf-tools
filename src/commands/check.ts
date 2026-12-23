/**
 * sft check: ターゲットファイル（deploy-target.txt・remove-target.txt）の構文を確かめる。
 * 本体は src/core/daily/check.ts（検証は check-targets.ts）
 *
 * @packageDocumentation
 */
import { runCheck } from "../core/daily/check.ts";
import type { Command } from "../core/shared/command.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";

/** sft check のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const checkCommand: Command = {
    name: "check",
    summary: "ターゲットファイルの構文を確かめる",
    options: [
        {
            flag: "[deploy-target.txt のパス] [remove-target.txt のパス]",
            summary: "確かめるファイル。省くと、branch_name.txt のブランチのものを確かめる",
        },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
    ],
    audience: "developer",
    users: ["human", "ai", "actions"],
    exitCodes: [{ code: 1, summary: "エラーがある（書式・パス・可否の ng）" }],
    questions: [],
    menu: { label: "Check", order: 2, description: "ターゲットファイルの構文チェック", group: 1 },
    run: async (args, box) => runCheck(args, box, loadCapabilityTable(box.env)),
};
