/**
 * ブラウザで URL を開く。開けなくても、呼び出し側が URL を表示するため、失敗は黙って返す。
 * URL は、sf-tools が作った https:// の形だけを渡す（利用者の入力を、そのまま渡さない）
 *
 * @packageDocumentation
 */
import { spawn } from "node:child_process";

/** ブラウザで URL を開く。失敗は黙って返す（呼び出し側が URL を表示する） */
export async function openBrowser(url: string): Promise<void> {
    // 子プロセスは shell を通さず、引数の配列で起動する（Windows の rundll32 も）ので、& を含む URL（PAT の作成画面など）も渡せる。空白・制御文字・引用符は断る
    if (!/^https:\/\/[^\s"<>]+$/.test(url) || [...url].some((c) => c.charCodeAt(0) < 32)) return;
    const [command, args]: [string, string[]] =
        process.platform === "darwin"
            ? ["open", [url]]
            : process.platform === "win32"
              ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
              : ["xdg-open", [url]];
    await new Promise<void>((resolve) => {
        const env = { ...process.env, SF_TOOLS_ANSWERS: undefined }; // AI 操作の答えは、子に渡さない
        const child = spawn(command, args, { stdio: "ignore", detached: true, env });
        child.on("error", () => resolve());
        child.on("spawn", () => {
            child.unref();
            resolve();
        });
    });
}
