// sft hook run <pre-commit|pre-push>: git フックの本体。フック（.git/hooks/）は、これを node で呼ぶだけ。本体は src/core/hook.ts
import type { Command } from "../core/command.ts";
import { EXIT } from "../core/exit-codes.ts";
import { runPreCommit, runPrePush } from "../core/hook.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { readPushRefs } from "../io/push-refs.ts";

export const hookCommand: Command = {
  name: "hook",
  summary: "git フックの本体（フックから呼ばれる）",
  options: [
    { flag: "run pre-commit", summary: "コミット前: ターゲットファイルを検証する" },
    { flag: "run pre-push", summary: "プッシュ前: 保護ブランチへの直接プッシュの拒否・検証・origin と main の取り込み" },
  ],
  users: ["human", "actions"],
  exitCodes: [{ code: 1, summary: "コミット・プッシュを中止する" }],
  questions: [],
  run: async (args, box) => {
    const deps = { capability: () => loadCapabilityTable(box.env), readPushRefs };
    const [sub, which, ...rest] = args.filter((a) => a !== "-v" && a !== "--verbose");
    if (sub !== "run" || rest.length > 0) {
      box.output.err(
        `[ERROR] 使い方: hook run <pre-commit|pre-push>${sub === undefined ? "" : `（知らない指定: ${[sub, which, ...rest].filter((x) => x !== undefined).join(" ")}）`}`,
      );
      return EXIT.failure;
    }
    if (which === "pre-commit") return runPreCommit(box, deps);
    if (which === "pre-push") return runPrePush(box, deps);
    box.output.err(`[ERROR] 知らないフックです: ${which ?? "（なし）"}（pre-commit・pre-push）`);
    return EXIT.failure;
  },
};
