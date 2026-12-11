/**
 * `sft mcp`（AI エージェントとの連携）の、純粋な部分: 道具の定義・引数の検査・JSON-RPC 2.0（MCP）の行の処理
 * （設計: doc/design/mcp-design.md）。子のプロセスの起動は、呼ぶ側（src/io/mcp-server.ts）が渡す関数で行う。
 *
 * 【プロトコル（第 1 版）】標準入出力・1 行に 1 つの JSON。`initialize`・`notifications/initialized`・`ping`・`tools/list`・`tools/call`・
 *   `notifications/cancelled` に答える。ほかのメソッドは -32601。
 *
 * 【道具】`sft` の毎日の操作のうち、AI に許した区分（読むだけ・自分の組織や Git へ書く）だけ。
 *   書く道具は、確認の質問で止まる（終了コード 20）。**答えを渡す引数は、持たない**（人が、拡張機能か端末で答える）。
 *
 * 【守り】引数は、道具ごとの許可リストで検査する（自由な文字列を、そのまま渡さない）。
 *   結果は maskSecrets を通し、上限 20,000 文字で切る。同時に動かす道具は 1 つ（動いている間の呼び出しは「実行中」を返す）
 *
 * @packageDocumentation
 */
import { EXIT } from "./exit-codes.ts";
import { maskSecrets } from "./mask.ts";

/** 対応する MCP の版（新しい順）。知らない版を求められたら、先頭を返す */
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

/** 結果の文字数の上限 */
export const RESULT_LIMIT = 20_000;

const MIN = 60_000;

/** 道具を動かす計画（`sft <sub> <argv...>` を子として動かす） */
export type Plan = {
    sub: string;
    argv: string[];
    timeoutMs: number;
    /** あれば、一時のファイルに書いて `-m <ファイル>` で渡す文（コミットのメッセージ） */
    messageText?: string;
};

type Args = Record<string, unknown>;

/** 道具の定義 */
export type ToolSpec = {
    name: string;
    description: string;
    inputSchema: {
        type: "object";
        properties: Record<string, unknown>;
        required?: string[];
        additionalProperties: false;
    };
    plan: (args: Args) => { ok: true; plan: Plan } | { ok: false; error: string };
};

const none = { type: "object", properties: {}, additionalProperties: false } as const;

/** 引数に、許可していない名前がないか */
function unknownKeys(args: Args, allowed: readonly string[]): string | null {
    const bad = Object.keys(args).find((k) => !allowed.includes(k));
    return bad === undefined ? null : `知らない引数です: ${bad}`;
}

const simple = (sub: string, argv: string[], timeoutMs: number) => (args: Args) => {
    const bad = unknownKeys(args, []);
    return bad === null ? { ok: true as const, plan: { sub, argv, timeoutMs } } : { ok: false as const, error: bad };
};

/** 出す道具（設計 3 章） */
export const TOOLS: readonly ToolSpec[] = [
    {
        name: "sft_status",
        description:
            "いまの状況（ブランチ・接続先の組織・変更の件数・デバッグログの状態）を JSON で返す。読み取りだけ。",
        inputSchema: none,
        plan: simple("status", ["--json"], MIN),
    },
    {
        name: "sft_check",
        description: "ターゲットファイル（deploy-target.txt・remove-target.txt）の構文を確かめる。何も変更しない。",
        inputSchema: none,
        plan: simple("check", [], MIN),
    },
    {
        name: "sft_dryrun",
        description: "接続中の組織へ、リリースの検証（dry-run）を行う。組織には反映しない。",
        inputSchema: none,
        plan: simple("dryrun", ["-n"], 30 * MIN),
    },
    {
        name: "sft_pr_status",
        description: "次に PR を出す段階を判定する（読み取りだけ）。",
        inputSchema: none,
        plan: simple("pr", ["--status"], MIN),
    },
    {
        name: "sft_log_pull",
        description:
            "自分のデバッグログを組織から取り、AI 向けの要約（logs/apex/latest.md）を作る。組織には書き込まない。",
        inputSchema: {
            type: "object",
            properties: {
                max: { type: "integer", minimum: 1, maximum: 200, description: "要約に入れるログの数の上限" },
            },
            additionalProperties: false,
        },
        plan: (args) => {
            const bad = unknownKeys(args, ["max"]);
            if (bad !== null) return { ok: false, error: bad };
            const max = args.max;
            if (max === undefined) return { ok: true, plan: { sub: "log", argv: ["pull"], timeoutMs: 2 * MIN } };
            if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 200)
                return { ok: false, error: "max は、1 以上 200 以下の整数です" };
            return { ok: true, plan: { sub: "log", argv: ["pull", "--max", String(max)], timeoutMs: 2 * MIN } };
        },
    },
    {
        name: "sft_deploy",
        description:
            "接続中の自分用の組織へ、強制リリースする。**確認の質問で止まり、答えは渡せない**（人が、VS Code の拡張機能か端末で答える）。質問の名前と文を返す。",
        inputSchema: none,
        plan: simple("deploy", ["-n"], 30 * MIN),
    },
    {
        name: "sft_push",
        description:
            "変更をコミット・プッシュする。**確認の質問で止まり、答えは渡せない**（人が答える）。message は、コミットのメッセージ（1 行・200 文字まで）。",
        inputSchema: {
            type: "object",
            properties: {
                message: { type: "string", minLength: 1, maxLength: 200, description: "コミットのメッセージ（1 行）" },
            },
            required: ["message"],
            additionalProperties: false,
        },
        plan: (args) => {
            const bad = unknownKeys(args, ["message"]);
            if (bad !== null) return { ok: false, error: bad };
            const m = args.message;
            // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字（改行を含む）を、メッセージに入れさせない
            if (typeof m !== "string" || m.trim() === "" || m.length > 200 || /[\u0000-\u001f\u007f]/.test(m))
                return { ok: false, error: "message は、制御文字（改行を含む）のない、200 文字までの 1 行です" };
            return { ok: true, plan: { sub: "push", argv: [], timeoutMs: 30 * MIN, messageText: `${m.trim()}\n` } };
        },
    },
];

/** 子の結果を、AI に返す文にする（伏せ字・上限・終了コード 20 の案内） */
export function resultText(code: number, stdout: string, stderr: string): string {
    const parts = [stdout.trim(), stderr.trim()].filter((s) => s !== "");
    let text = maskSecrets(parts.join("\n"));
    if (text.length > RESULT_LIMIT)
        text = `${text.slice(0, RESULT_LIMIT)}\n…（${text.length - RESULT_LIMIT} 文字を省きました）`;
    const head =
        code === EXIT.needAnswer
            ? "【確認待ち】この操作は、人の確認が要ります。質問は下のとおりです。AI は答えを渡せません。人に、VS Code の拡張機能の「画面で実行」か端末で、実行してもらってください。\n"
            : "";
    return `${head}${text}\n（終了コード ${code}）`.trim();
}

/** 呼ぶ側が渡す、道具の実行（子のプロセス） */
export type McpDeps = {
    version: string;
    /** force-* の中か（外では、道具を動かさない） */
    inProject: boolean;
    call: (
        plan: Plan,
        signal: AbortSignal,
    ) => Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }>;
};

type Id = string | number | null;

const reply = (id: Id, result: unknown): string => JSON.stringify({ jsonrpc: "2.0", id, result });
const fail = (id: Id, code: number, message: string): string =>
    JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });

/** MCP のサーバー（1 つの接続の状態を持つ） */
export class McpServer {
    private busy = false;
    private readonly running = new Map<string, AbortController>();

    private readonly deps: McpDeps;

    constructor(deps: McpDeps) {
        this.deps = deps;
    }

    /** 1 行を処理して、返す 1 行（通知など、返すものがなければ null） */
    async handleLine(line: string): Promise<string | null> {
        let msg: unknown;
        try {
            msg = JSON.parse(line);
        } catch {
            return fail(null, -32700, "JSON として読めません");
        }
        if (typeof msg !== "object" || msg === null || Array.isArray(msg))
            return fail(null, -32600, "リクエストの形が違います");
        const m = msg as { id?: unknown; method?: unknown; params?: unknown };
        const isRequest = m.id !== undefined;
        const id: Id = typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
        if (typeof m.method !== "string") return isRequest ? fail(id, -32600, "method がありません") : null;
        const params = (typeof m.params === "object" && m.params !== null ? m.params : {}) as Args;
        switch (m.method) {
            case "initialize": {
                const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
                const version = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
                return reply(id, {
                    protocolVersion: version,
                    capabilities: { tools: {} },
                    serverInfo: { name: "sft", version: this.deps.version },
                    instructions:
                        "sf-tools の毎日の操作。書き込みの操作（sft_deploy・sft_push）は、確認の質問で止まり、答えは渡せない。人に頼むこと。",
                });
            }
            case "notifications/initialized":
                return null;
            case "notifications/cancelled": {
                const target = params.requestId;
                if (typeof target === "string" || typeof target === "number") this.running.get(String(target))?.abort();
                return null;
            }
            case "ping":
                return isRequest ? reply(id, {}) : null;
            case "tools/list":
                return reply(id, {
                    tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
                });
            case "tools/call":
                return this.callTool(id, params);
            default:
                return isRequest ? fail(id, -32601, `知らないメソッドです: ${m.method}`) : null;
        }
    }

    private async callTool(id: Id, params: Args): Promise<string> {
        const tool = TOOLS.find((t) => t.name === params.name);
        if (!tool) return fail(id, -32602, `知らない道具です: ${String(params.name)}`);
        const rawArgs = params.arguments ?? {};
        if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))
            return fail(id, -32602, "arguments は、オブジェクトです");
        const planned = tool.plan(rawArgs as Args);
        if (!planned.ok) return fail(id, -32602, planned.error);
        const text = (t: string, isError: boolean) => reply(id, { content: [{ type: "text", text: t }], isError });
        if (!this.deps.inProject)
            return text(
                "force-* のフォルダの中で、sft mcp を動かしてください（いまの場所は、プロジェクトではありません）。",
                true,
            );
        if (this.busy) return text("別の道具が実行中です。終わってから、もう一度呼んでください。", true);
        this.busy = true;
        const controller = new AbortController();
        const key = id === null ? "" : String(id);
        if (key !== "") this.running.set(key, controller);
        try {
            const r = await this.deps.call(planned.plan, controller.signal);
            if (r.timedOut)
                return text(`時間の上限を超えたため、止めました。\n${resultText(r.code, r.stdout, r.stderr)}`, true);
            return text(resultText(r.code, r.stdout, r.stderr), r.code !== EXIT.ok);
        } catch (e) {
            return text(`道具を動かせません: ${maskSecrets(e instanceof Error ? e.message : String(e))}`, true);
        } finally {
            this.busy = false;
            this.running.delete(key);
        }
    }
}
