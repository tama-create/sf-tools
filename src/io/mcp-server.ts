/**
 * `sft mcp` の、外との出入り: 標準入力の行を読み、道具を子のプロセス（`sft <サブコマンド>` を、AI 操作の印つきで）として動かす
 * （設計: doc/design/mcp-design.md）。子は、動かしている sft と同じ入口を、`node` で起動する（シェルを通さない・引数は配列）。
 * AI 操作の印（SF_TOOLS_AI=1）を渡し、答えの表（SF_TOOLS_ANSWERS）は消す（答えが渡らない）。標準出力には、JSON-RPC の行だけを出す
 *
 * @packageDocumentation
 */
import { join } from "node:path";
import type { McpServer, PendingRecord, Plan } from "../core/shared/mcp.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { realTempDeps } from "./temp-dir.ts";

/** 子を動かす関数（実物は box.run。引数の配列で起動する） */
export function makeCall(box: Toolbox, entry: string) {
    const temp = realTempDeps("sft-mcp-");
    return async (plan: Plan, signal: AbortSignal) => {
        let dir: string | null = null;
        try {
            const argv = [...plan.argv];
            if (plan.messageText !== undefined) {
                dir = temp.makeTempDir();
                const file = join(dir, "message.txt");
                box.files.writeText(file, plan.messageText);
                argv.push("-m", file);
            }
            const r = await box.run(process.execPath, [entry, plan.sub, ...argv], {
                env: { SF_TOOLS_AI: "1", SF_TOOLS_ANSWERS: undefined, GITHUB_ACTIONS: undefined },
                timeoutMs: plan.timeoutMs,
                signal,
            });
            return { code: r.code, stdout: r.stdout, stderr: r.stderr, timedOut: r.timedOut };
        } finally {
            if (dir !== null) temp.removeDir(dir);
        }
    };
}

/** 確認待ちの依頼の置き場（プロジェクトの logs/。git 管理外）。書く・消すだけ（読むのは、拡張機能） */
export const PENDING_FILE = "sf-tools/logs/mcp-pending.json";

/** 確認待ちの依頼を、書く・消す（`sft mcp` の本体に渡す） */
export function makePending(box: Toolbox): { save: (record: PendingRecord) => void; clear: () => void } {
    return {
        save: (record) => {
            box.files.makeDir("sf-tools/logs");
            box.files.writeText(PENDING_FILE, `${JSON.stringify(record)}\n`);
        },
        clear: () => box.files.removeFile(PENDING_FILE),
    };
}

/** 標準入力を 1 行ずつ読み、1 行ずつ処理して、標準出力に書く。入力が終わったら、動いている処理を待って返す */
export async function serveMcp(
    server: McpServer,
    stdin: NodeJS.ReadableStream = process.stdin,
    stdout: { write: (s: string) => unknown } = process.stdout,
): Promise<void> {
    const pending = new Set<Promise<void>>();
    let buffered = "";
    const handle = (line: string) => {
        if (line.trim() === "") return;
        const p = server
            .handleLine(line)
            .then((out) => {
                if (out !== null) stdout.write(`${out}\n`);
            })
            .finally(() => pending.delete(p));
        pending.add(p);
    };
    await new Promise<void>((resolve) => {
        stdin.setEncoding?.("utf8");
        stdin.on("data", (chunk: string | Buffer) => {
            buffered += chunk.toString();
            for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
                handle(buffered.slice(0, end).replace(/\r$/, ""));
                buffered = buffered.slice(end + 1);
            }
        });
        stdin.on("end", () => resolve());
    });
    handle(buffered);
    await Promise.all([...pending]);
}
