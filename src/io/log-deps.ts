// sft log の外の部品の本物（lib/apexlog.js の場所）。テストは、偽物を渡す（src/core/log-summarize.ts）
import { fileURLToPath } from "node:url";
import type { LogSummarizeDeps } from "../core/log-summarize.ts";
import type { Toolbox } from "../core/toolbox.ts";

export function realLogSummarizeDeps(box: Toolbox): LogSummarizeDeps {
  return { apexlogJs: box.env("SF_APEXLOG_JS") || fileURLToPath(new URL("../../lib/apexlog.js", import.meta.url)) };
}
