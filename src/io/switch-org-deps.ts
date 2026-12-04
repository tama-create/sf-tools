// sft switch-org の外の部品の本物。ログインのやり直しは、sft（引数なし）の移植まで、シェル版の sf-start.sh を FORCE_RELOGIN=1 で動かす
// （場所は sf-hook.sh と同じく $HOME/sf-tools/bin/ に固定。SF_START_SH で差し替えられる。対話のため、入出力は端末につなぐ）
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { SwitchOrgDeps } from "../core/switch-org.ts";

export function realSwitchOrgDeps(): SwitchOrgDeps {
  return {
    folderName: basename(process.cwd()),
    relogin: (args) => {
      const script = process.env.SF_START_SH || join(homedir(), "sf-tools", "bin", "sf-start.sh");
      if (!existsSync(script)) {
        process.stderr.write(`[ERROR] sf-start.sh が見つかりません: ${script}\n`);
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        const child = spawn("bash", [script, ...args], { stdio: "inherit", env: { ...process.env, FORCE_RELOGIN: "1" } });
        child.on("error", () => resolve(null));
        child.on("close", (code) => resolve(code ?? 1));
      });
    },
  };
}
