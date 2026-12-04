// sft job の外の部品の本物。ランチャーは、sft（引数なし）の移植まで、シェル版の sf-start.sh を、クローン先で動かす
// （場所は $HOME/sf-tools/bin/ に固定。SF_START_SH で差し替えられる。対話のため、入出力は端末につなぐ）
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { JobDeps } from "../core/job.ts";

export function realJobDeps(): JobDeps {
  return {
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
