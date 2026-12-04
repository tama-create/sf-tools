// sft project: プロジェクトの作成と保守（管理者向け）。いまは update-workflows だけ（本体は src/core/update-workflows.ts）。
// create・add-tier・remove-tier・reconnect・status・verify・update-secret・upgrade は、シェル版（sf-project.sh など）のまま
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { createAsk } from "../core/ai-answers.ts";
import type { Command } from "../core/command.ts";
import { runUpdateWorkflows } from "../core/update-workflows.ts";
import { askYesNo } from "../ui/confirm.ts";

export const projectCommand: Command = {
  name: "project",
  summary: "プロジェクトの保守（管理者向け）。いまは update-workflows（ワークフローを雛形に合わせる）だけ",
  options: [
    { flag: "update-workflows", summary: "違いを表示し、確認のうえ、雛形で上書きする（コミット・プッシュはしない）" },
    { flag: "update-workflows --check", summary: "違いがあるかだけを調べる（警告・確認なし。違えば 1）" },
    { flag: "update-workflows --remove <ファイル名>", summary: "雛形から廃止されたワークフローを削除する" },
  ],
  users: ["human"],
  exitCodes: [{ code: 1, summary: "中断、または --check で違いあり" }],
  questions: [],
  run: async (args, box) => {
    const [sub, ...rest] = args;
    if (sub !== "update-workflows") {
      box.output.err(`[ERROR] サブコマンドを指定してください（update-workflows）: ${sub ?? ""}`);
      return 1;
    }
    let ask: ReturnType<typeof createAsk>;
    try {
      ask = createAsk(box, "project", (q) => askYesNo(box.input, q));
    } catch (e) {
      box.output.err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
    const templateDir =
      box.env("SF_TOOLS_WORKFLOW_TEMPLATE_DIR") || fileURLToPath(new URL("../../templates/.github/workflows", import.meta.url));
    return runUpdateWorkflows(rest, box, { templateDir, folderName: basename(process.cwd()) }, ask);
  },
};
