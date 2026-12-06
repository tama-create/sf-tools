// sft job の外の部品の本物。クローンのあとは、そのフォルダへ移って、sft（引数なし）と同じ起動の準備とランチャーを動かす
// （src/commands/start.ts。サブコマンドの表は、循環を避けるため、動かすときに読み込む）
import { basename, resolve } from "node:path";
import type { JobDeps } from "../core/job.ts";
import type { Toolbox } from "../core/toolbox.ts";
import { chooseNumber, readOrQuit } from "../ui/prompt.ts";

export function realJobDeps(box: Toolbox): JobDeps {
  return {
    prompts: {
      text: async (prompt) => {
        const r = await readOrQuit(box.input, prompt);
        return r.kind === "text" ? r.value : "quit";
      },
      choose: async (title, items) => {
        const r = await chooseNumber(box.input, box.output, title, items);
        return r.kind === "chosen" ? r.index : "quit";
      },
    },
    folderName: basename(process.cwd()),
    cwd: process.cwd(),
    startLauncher: async (repoDir) => {
      try {
        process.chdir(resolve(repoDir));
      } catch {
        box.output.err(`[ERROR] クローン先に移れません: ${repoDir}`);
        return null;
      }
      const [{ commands }, { openStart }] = await Promise.all([import("../commands/index.ts"), import("../commands/start.ts")]);
      return openStart(box, commands);
    },
  };
}
