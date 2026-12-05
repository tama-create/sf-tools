// 一時フォルダの本物（作る・消す）。テストは、偽物を渡す
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * フォルダを消す。Windows では、ウイルス対策・インデクサー・終わったばかりの子プロセスが、フォルダをつかんでいて、EPERM・EBUSY で
 * 消せないことがある（ときどき起きる）ため、再試行する（maxRetries・retryDelay）。それでも消せなければ、止めずに、消せなかった場所を
 * 警告に出す（中に、アクセストークンなどが残ることがある。手で消してもらう）。呼ぶ側の処理を、後始末の失敗で、失敗にしない
 */
export function removeTree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "";
    process.stderr.write(
      `[WARNING] 一時フォルダを消せませんでした（${code}）。中に、秘密の値が残っているかもしれません。手で消してください: ${path}\n`,
    );
  }
}

export function realTempDeps(prefix: string): { makeTempDir: () => string; removeDir: (path: string) => void } {
  return {
    makeTempDir: () => mkdtempSync(join(process.env.TMPDIR || tmpdir(), prefix)),
    removeDir: removeTree,
  };
}
