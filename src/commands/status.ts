/**
 * sft status: いまの状況（ブランチ・接続先の組織・変更の数・デバッグログの状態）を、JSON で出す。読み取りだけ（何も変えない・通信しない）。
 * VS Code の拡張機能が、開いたときと表示の更新で呼ぶ。
 *
 * 【使い方】
 *   sft status --json
 *
 * 【出力】
 *   標準出力に 1 つの JSON（形は core/daily/status.ts の Status。`v` は形の版）。呼ぶたびに、今のフォルダから読み直す。
 *   git は `--no-optional-locks` で動かす（状況を見るだけで、`.git/index` を書き換えない）
 *
 * @packageDocumentation
 */
import { buildStatus } from "../core/daily/status.ts";
import type { Command } from "../core/shared/command.ts";
import { EXIT } from "../core/shared/exit-codes.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";

const readOrNull = (box: Toolbox, path: string): string | null => {
    try {
        return box.files.exists(path) ? box.files.readText(path) : null;
    } catch {
        return null;
    }
};

/** `sft status` のサブコマンドの定義 */
export const statusCommand: Command = {
    name: "status",
    summary: "いまの状況（ブランチ・組織・変更の数・デバッグログ）を、JSON で出す（読み取りだけ）",
    options: [{ flag: "--json", summary: "JSON で出す（いまは、この形だけ）" }],
    users: ["human", "ai"],
    exitCodes: [],
    questions: [],
    readOnly: true,
    run: async (args, box) => {
        if (args.length !== 1 || args[0] !== "--json") {
            box.output.err("[ERROR] 使い方: sft status --json");
            return EXIT.failure;
        }
        const git = await box
            .run("git", ["--no-optional-locks", "status", "--porcelain=v2", "--branch"])
            .catch(() => null);
        const status = buildStatus({
            gitStatus: git !== null && git.code === 0 ? git.stdout : "",
            sfConfig: readOrNull(box, ".sf/config.json"),
            apexStatus: readOrNull(box, "logs/apex/.status"),
        });
        box.output.out(JSON.stringify(status));
        return EXIT.ok;
    },
};
