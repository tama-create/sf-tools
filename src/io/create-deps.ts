// sft project create の外の部品の本物（入力の画面・作業フォルダ・雛形の場所・ブラウザ・PID・版・ファイルの権限）。
// テストは、偽物を渡す（src/core/project-create.ts）
import { chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ProjectCreateDeps } from "../core/project-create.ts";
import type { Toolbox } from "../core/toolbox.ts";
import { readSecretValue } from "../ui/prompt.ts";
import { realDoctorDeps } from "./doctor-deps.ts";
import { pidAlive } from "./log-deps.ts";
import { openBrowser } from "./open-browser.ts";
import { readVersion } from "./package-version.ts";
import { realUpdateSecretDeps } from "./update-secret-deps.ts";

export function realCreateDeps(box: Toolbox, workflowTemplateDir: string): ProjectCreateDeps {
  const base = realUpdateSecretDeps(box);
  return {
    ...base,
    prompts: {
      ...base.prompts,
      // 合わないキーは聞き直す。q・入力の終わりは中断
      key: async (prompt, valid) => {
        for (;;) {
          const k = await box.input.readKey(prompt);
          if (k === null || k === "q" || k === "Q") return "quit";
          if (valid.test(k)) return k;
        }
      },
      secret: async (prompt) => {
        const r = await readSecretValue(box.input, prompt);
        return r.kind === "secret" ? r.value : "quit";
      },
      enter: async (prompt) => {
        const v = await box.input.readLine(prompt);
        return v !== null && !/^[qQ]$/.test(v);
      },
    },
    cwd: process.cwd(),
    templatesDir: fileURLToPath(new URL("../../templates", import.meta.url)),
    gitmessageFile: fileURLToPath(new URL("../../config/install/gitmessage", import.meta.url)),
    workflowTemplateDir,
    doctor: realDoctorDeps(box),
    openBrowser,
    pid: process.pid,
    pidAlive,
    interactive: process.stdin.isTTY === true,
    version: readVersion(),
    restrict: (path) => {
      if (process.platform !== "win32") chmodSync(path, 0o600);
    },
  };
}
