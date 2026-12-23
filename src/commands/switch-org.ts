/**
 * sft switch-org: 接続する組織の切り替え。本体は src/core/daily/switch-org.ts
 *
 * @packageDocumentation
 */

import { runSwitchOrg } from "../core/daily/switch-org.ts";
import type { Command } from "../core/shared/command.ts";
import { realSwitchOrgDeps } from "../io/switch-org-deps.ts";

/** sft switch-org のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const switchOrgCommand: Command = {
    name: "switch-org",
    summary:
        "接続する組織を切り替える（接続設定を消して、ログインからやり直す。失敗して新しい接続設定が書かれていなければ、元に戻す）",
    options: [{ flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" }],
    audience: "developer",
    users: ["human"],
    exitCodes: [],
    questions: [],
    menu: { label: "SwitchOrg", order: 7, description: "接続組織を切り替える", group: 3, confirm: true },
    run: (args, box) => runSwitchOrg(args, box, realSwitchOrgDeps(box)),
};
