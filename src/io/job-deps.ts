// sft job の外の部品の本物。ランチャーは、sft（引数なし）の移植まで、シェル版の sf-start.sh を、クローン先で動かす
// （場所は $HOME/sf-tools/bin/ に固定。SF_START_SH で差し替えられる。対話のため、入出力は端末につなぐ）
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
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
    startLauncher: (repoDir) => {
      const script = process.env.SF_START_SH || join(homedir(), "sf-tools", "bin", "sf-start.sh");
      if (!existsSync(script)) {
        process.stderr.write(`[ERROR] sf-start.sh が見つかりません: ${script}\n`);
        return Promise.resolve(null);
      }
      return new Promise((done) => {
        const child = spawn("bash", [script], { cwd: resolve(repoDir), stdio: "inherit", env: { ...process.env, SF_INIT_MODE: "1" } });
        child.on("error", () => done(null));
        child.on("close", (code) => done(code ?? 1));
      });
    },
  };
}
