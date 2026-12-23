/**
 * sft status: いまの状況（ブランチ・接続先の組織・変更の数・デバッグログの状態）を、JSON で出す。読み取りだけ（何も変えない・通信しない）。
 * VS Code の拡張機能が、開いたときと表示の更新で呼ぶ。
 *
 * 【使い方】
 *   sft status --json [--after-check]
 *
 * 【出力】
 *   標準出力に 1 つの JSON（形は core/daily/status.ts の Status。`v` は形の版）。呼ぶたびに、今のフォルダから読み直す。
 *   ランチャーの見出しと同じ内容（ログの詳細・ブランチの段階の行・判定が要るか）も含む。段階の行は、sf-tools/logs/next-status.txt を読むだけ
 *   （判定 sft pr --status は動かさない。通信しない）。--after-check は、判定のあとの読み直し（まだ使える結果がなければ、理由を出す）
 *   git は `--no-optional-locks` で動かす（状況を見るだけで、`.git/index` を書き換えない）
 *
 * @packageDocumentation
 */
import { targetsAllEmpty } from "../core/daily/promote-check.ts";
import { buildStatus } from "../core/daily/status.ts";
import { branchList } from "../core/shared/branches.ts";
import type { Command } from "../core/shared/command.ts";
import { EXIT } from "../core/shared/exit-codes.ts";
import { fillUpstream, parseGitStatus, uncommittedTargets } from "../core/shared/launcher-status.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { readVersion } from "../io/package-version.ts";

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
    options: [
        { flag: "--json", summary: "JSON で出す（必須。いまは、この形だけ）" },
        {
            flag: "--after-check",
            summary: "次の PR 先の判定（sft pr --status）のあとに読み直すとき。まだ使える結果がなければ、理由を出す",
        },
    ],
    audience: "auto",
    users: ["human", "ai"],
    exitCodes: [],
    questions: [],
    readOnly: true,
    run: async (args, box) => {
        const afterCheck = args.length === 2 && args[1] === "--after-check";
        if (args[0] !== "--json" || (args.length !== 1 && !afterCheck)) {
            box.output.err("[ERROR] 使い方: sft status --json [--after-check]");
            return EXIT.failure;
        }
        const git = await box
            .run("git", ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "--untracked-files=all"])
            .catch(() => null);
        const gitStatus = await fillUpstream(box, git !== null && git.code === 0 ? git.stdout : "");
        const branch = parseGitStatus(gitStatus).branch;
        const status = buildStatus({
            version: readVersion(),
            gitStatus,
            sfConfig: readOrNull(box, ".sf/config.json"),
            apexStatus: readOrNull(box, "logs/apex/.status"),
            nextStatus: readOrNull(box, "sf-tools/logs/next-status.txt"),
            targetsEmpty: branch === "" ? null : targetsAllEmpty(box, branch),
            uncommitted: uncommittedTargets(gitStatus, branch),
            envBranches: branchList(readOrNull(box, "sf-tools/config/branches.txt")).branches,
            nowMs: box.clock.now().getTime(),
            afterCheck,
        });
        box.output.out(JSON.stringify(status));
        return EXIT.ok;
    },
};
