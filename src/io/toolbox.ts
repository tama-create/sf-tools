// 本物の道具の箱（doc/rebuild-design.md 7.2）
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Toolbox } from "../core/toolbox.ts";
import { terminalInput } from "./keys.ts";
import { run } from "./run.ts";

export function realToolbox(): Toolbox {
  return {
    run,
    env: (name) => process.env[name],
    // ログは書いた順を保つため、同期で書く（同期にしてはいけないのは、コマンドの起動: 6.3）
    files: {
      readText: (path) => readFileSync(path, "utf8"),
      writeText: (path, text) => writeFileSync(path, text, "utf8"),
      appendText: (path, text) => appendFileSync(path, text, "utf8"),
      exists: (path) => existsSync(path),
      makeDir: (path) => {
        mkdirSync(path, { recursive: true });
      },
      removeFile: (path) => {
        rmSync(path, { force: true });
      },
      listDir: (path) => {
        try {
          return readdirSync(path);
        } catch {
          return [];
        }
      },
    },
    clock: { now: () => new Date(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    output: {
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    },
    input: terminalInput(),
  };
}
