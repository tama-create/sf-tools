/**
 * sft release: ターゲットファイルから、組織へ検証（既定）またはリリースする（Actions の wf-release・wf-validate と、sft deploy・dryrun が呼ぶ内部のコマンド）。
 * 本体と安全ガードは src/core/daily/release.ts
 *
 * @packageDocumentation
 */

import { runRelease } from "../core/daily/release.ts";
import type { Command } from "../core/shared/command.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { askYesNo } from "../ui/confirm.ts";

/** sft release のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const releaseCommand: Command = {
    name: "release",
    summary: "ターゲットファイルから、組織へ検証（既定）またはリリースする",
    options: [
        { flag: "--validate, --dry-run", summary: "検証モード（既定）" },
        { flag: "-r, --release", summary: "実際に組織へリリースする" },
        { flag: "-n, --no-open", summary: "デプロイ状況の画面を、ブラウザで開かない" },
        { flag: "-f, --force", summary: "コンフリクト検知を無効にして上書きする（--ignore-conflicts）" },
        { flag: "-t, --target ALIAS", summary: "接続先組織のエイリアス" },
        { flag: "-j, --json", summary: "sf のコマンドに --json を付ける" },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
    ],
    audience: "auto",
    users: ["actions", "human"],
    exitCodes: [{ code: 20, summary: "確認待ち（AI 操作で、リリースの確認が要る）" }],
    questions: [], // 確認に名前はない（最後の守りなので、AI 操作では答えを受け付けず、20 で止まる）
    run: (args, box) =>
        runRelease(args, box, {
            loadCapability: () => loadCapabilityTable(box.env),
            confirm: (q) => askYesNo(box.input, q),
        }),
};
