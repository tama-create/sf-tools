/**
 * sft dryrun: 組織への検証（dry-run）を動かす（release に、引数をそのまま渡す。release の既定が検証モード）
 *
 * @packageDocumentation
 */

import { runRelease } from "../core/daily/release.ts";
import type { Command } from "../core/shared/command.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { askYesNo } from "../ui/confirm.ts";

/** sft dryrun のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const dryrunCommand: Command = {
    name: "dryrun",
    summary: "組織への検証（dry-run）を動かす。-r を付けると、実際に反映する",
    options: [
        { flag: "-n, --no-open", summary: "ブラウザを開かない" },
        { flag: "-t, --target ALIAS", summary: "接続先組織のエイリアス" },
        {
            flag: "release のオプション",
            summary: "そのまま release に渡す（-j・-f・-r など）。不明なものは release が中断する",
        },
    ],
    audience: "developer",
    users: ["human", "ai"],
    exitCodes: [{ code: 20, summary: "確認待ち（-r を付けたとき、AI 操作で）" }],
    questions: [],
    menu: { label: "Dryrun", order: 3, description: "現在接続中の組織へリリース検証", group: 1, confirm: true },
    run: (args, box) =>
        runRelease(args, box, {
            loadCapability: () => loadCapabilityTable(box.env),
            confirm: (q) => askYesNo(box.input, q),
        }),
};
