/**
 * sft pull: 組織で自分が作った部品を、手元のジョブのブランチに取り込み、deploy-target.txt に追記する（本体は src/core/daily/pull.ts）
 *
 * @packageDocumentation
 */
import { runPull } from "../core/daily/pull.ts";
import type { Command } from "../core/shared/command.ts";
import { realPullDeps } from "../io/pull-deps.ts";

/** sft pull のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const pullCommand: Command = {
    name: "pull",
    summary: "組織で自分が作った部品を取り込み、deploy-target.txt に追記する",
    options: [
        {
            flag: "--since 日時",
            summary:
                "対象にする期間の始まり（例: 2026-12-01）。省くと、sft job でジョブを始めた日時（記録がなければ、人は直近 3 日分）",
        },
        { flag: "--type 種類", summary: "その種類だけを、日時で絞らずに調べる（期間より前のものは、未選択で並ぶ）" },
        { flag: "--dry-run", summary: "候補の一覧を出すだけで、手元を変えない" },
        { flag: "--org エイリアス", summary: "接続先の組織（省くと、今の接続先）" },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
    ],
    audience: "developer",
    users: ["human", "ai"],
    exitCodes: [
        { code: 6, summary: "衝突（手元では別の場所にある・手元で消したため、取り込まなかった部品がある）" },
        { code: 20, summary: "確認待ち（AI 操作で、pull.select の答えがない）" },
    ],
    questions: ["pull.select"],
    menu: { label: "Pull", order: 1, description: "組織で作った部品を取り込む", group: 0 },
    run: async (args, box) => {
        let deps: ReturnType<typeof realPullDeps>;
        try {
            deps = realPullDeps(box);
        } catch (e) {
            box.output.err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            return 1;
        }
        return runPull(args, box, deps);
    },
};
