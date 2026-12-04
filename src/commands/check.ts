// sft check: ターゲットファイル（deploy-target.txt・remove-target.txt）の構文を確かめる（シェル版の sf-check.sh の移し先）。
// 検証の本体は src/core/check-targets.ts。ここは、引数から、確かめるファイルを決める
import { checkTargets } from "../core/check-targets.ts";
import type { Command } from "../core/command.ts";
import { EXIT } from "../core/exit-codes.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";

const BRANCH_NAME_FILE = "sf-tools/release/branch_name.txt";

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
  users: ["human", "ai", "actions"],
  exitCodes: [{ code: 1, summary: "エラーがある（書式・パス・可否の ng）" }],
  questions: [],
  run: async (args, box) => {
    const paths: string[] = [];
    for (const a of args) {
      if (a === "-v" || a === "--verbose") continue;
      if (a.startsWith("-")) {
        box.output.err(`[ERROR] 不明なオプションです: ${a}`);
        return EXIT.failure;
      }
      paths.push(a);
    }
    let deploy: string;
    let remove: string;
    if (paths.length >= 1) {
      deploy = paths[0] as string;
      remove = paths[1] ?? "";
    } else {
      if (!box.files.exists(BRANCH_NAME_FILE)) {
        box.output.err(
          `[WARNING] ブランチ情報ファイル（${BRANCH_NAME_FILE}）がありません。ターゲットファイルの構文チェックを、スキップしました。`,
        );
        return EXIT.ok;
      }
      const branch = box.files.readText(BRANCH_NAME_FILE).replace(/[\r\n]/g, "");
      deploy = `sf-tools/release/${branch}/deploy-target.txt`;
      remove = `sf-tools/release/${branch}/remove-target.txt`;
    }
    return checkTargets(box, deploy, remove, loadCapabilityTable(box.env)) > 0 ? EXIT.failure : EXIT.ok;
  },
};
