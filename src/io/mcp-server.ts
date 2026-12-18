/**
 * `sft mcp` の、外との出入り: 標準入力の行を読み、道具を子のプロセス（`sft <サブコマンド>` を、AI 操作の印つきで）として動かす
 * （設計: doc/design/mcp-design.md）。子は、動かしている sft と同じ入口を、`node` で起動する（シェルを通さない・引数は配列）。
 * AI 操作の印（SF_TOOLS_AI=1）を渡し、答えの表（SF_TOOLS_ANSWERS）は消す（答えが渡らない）。GITHUB_ACTIONS も消す（子が Actions の上の扱いに
 * ならないように）。標準出力には、JSON-RPC の行だけを出す。
 * 確認待ちの依頼は sf-tools/logs/mcp-pending.json に書き、消すのは自分の印の記録だけ（拡張機能が読む）
 *
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import type { McpServer, PendingRecord, Plan } from "../core/shared/mcp.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";

/** 子を動かす関数（実物は box.run。引数の配列で起動する） */
export function makeCall(box: Toolbox, entry: string) {
    return async (plan: Plan, signal: AbortSignal) => {
        const r = await box.run(process.execPath, [entry, plan.sub, ...plan.argv], {
            env: { SF_TOOLS_AI: "1", SF_TOOLS_ANSWERS: undefined, GITHUB_ACTIONS: undefined },
            timeoutMs: plan.timeoutMs,
            signal,
        });
        return { code: r.code, stdout: r.stdout, stderr: r.stderr, timedOut: r.timedOut };
    };
}

/** 確認待ちの依頼の置き場（プロジェクトの logs/。git 管理外）。書く・消すだけ（読むのは、拡張機能） */
export const PENDING_FILE = "sf-tools/logs/mcp-pending.json";

/**
 * 確認待ちの依頼を、書く・消す（`sft mcp` の本体に渡す）。
 * 同じ force-* で複数の `sft mcp` が動くことがあるので、書くときに印（owner）を付け、消すのは、自分の印の記録だけにする
 * （ほかの `sft mcp` の依頼を消さない。印のない古い記録は、拡張機能が 15 分で無視するので、消さない）
 */
export function makePending(
    box: Toolbox,
    owner: string = randomUUID(),
): { save: (record: PendingRecord) => void; clear: () => void } {
    return {
        save: (record) => {
            box.files.makeDir("sf-tools/logs");
            box.files.writeText(PENDING_FILE, `${JSON.stringify({ ...record, owner })}\n`);
        },
        clear: () => {
            if (!box.files.exists(PENDING_FILE)) return;
            let mine = false;
            try {
                mine = (JSON.parse(box.files.readText(PENDING_FILE)) as { owner?: unknown }).owner === owner;
            } catch {
                // 読めない記録は、自分のものと分からないので、消さない
            }
            if (mine) box.files.removeFile(PENDING_FILE);
        },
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
