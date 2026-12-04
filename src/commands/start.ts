// sft（引数なし・force-* の中）: 組織に接続し、手元の準備（doctor）をして、ランチャーを開く（本体は src/core/start.ts）。
// サブコマンドの表の 1 行ではなく、入口（src/cli.ts）と sft job（クローンのあと）から呼ぶ
import { basename } from "node:path";
import type { Command } from "../core/command.ts";
import { runStart } from "../core/start.ts";
import type { Toolbox } from "../core/toolbox.ts";
import { loginPrompts } from "../ui/prompt.ts";
import { openLauncher } from "./launcher.ts";

export async function openStart(box: Toolbox, commands: readonly Command[]): Promise<number> {
  const doctor = commands.find((c) => c.name === "doctor");
  return runStart(box, {
    folderName: basename(process.cwd()),
    prompts: loginPrompts(box.input),
    doctor: () => (doctor ? doctor.run([], box) : Promise.resolve(0)),
    launcher: () => openLauncher(commands, box),
  });
}
