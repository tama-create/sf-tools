// 一時フォルダの本物（作る・消す）。テストは、偽物を渡す
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function realTempDeps(prefix: string): { makeTempDir: () => string; removeDir: (path: string) => void } {
  return {
    makeTempDir: () => mkdtempSync(join(process.env.TMPDIR || tmpdir(), prefix)),
    removeDir: (path) => rmSync(path, { recursive: true, force: true }),
  };
}
