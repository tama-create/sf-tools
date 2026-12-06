// sft push: カレント配下をコミットしてプッシュする（本体は src/core/push.ts）
import type { Command } from "../core/command.ts";
import { runPush } from "../core/push.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { realTempDeps } from "../io/temp-dir.ts";

export const pushCommand: Command = {
  name: "push",
  summary: "カレント配下をコミットしてプッシュする",
  options: [
    { flag: "-m, --message FILE", summary: "VS Code を開かず、FILE の内容をコミットのメッセージにする（AI 操作で使う）" },
    { flag: "-v, --verbose", summary: "コマンドの応答をコンソールにも表示する" },
  ],
  users: ["human", "ai"],
  exitCodes: [{ code: 20, summary: "確認待ち（AI 操作で、-m がない）" }],
  questions: ["push.message"],
  menu: { label: "Push", order: 4, description: "変更をコミット & プッシュ", group: 1 },
  run: (args, box) => runPush(args, box, { ...realTempDeps("sf-push-"), capability: () => loadCapabilityTable(box.env) }),
};
