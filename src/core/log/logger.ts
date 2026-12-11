/**
 * ログと、ログに残すコマンドの実行（今の lib/common.sh の log・run を引き継ぐ）。
 *   - 成否は、終了コードだけで決める。ただし、出力に「変更なし」の印があれば、終了コードより優先して「変更なし」
 *   - コマンドの出力は [OUT] の行でログに残す。失敗は、同じフォルダの error.log にも追記し、道具の版を 1 回だけ書く
 *   - 伏せ字は、コマンドの行にも出力にもかける（今のシェル版はコマンドの行だけ。漏れを減らすために広げた）
 * 出入りは道具の箱を使う（core は Node 専用の機能を使わない）
 *
 * @packageDocumentation
 */
import { createLineWriter } from "../shared/lines.ts";
import { maskSecrets } from "../shared/mask.ts";
import type { RunOptions, RunResult, Toolbox } from "../shared/toolbox.ts";
import { fileLine, type LogLevel, prefixLines, screenLines, stripTermCodes, timestamp } from "./log-format.ts";

export type LoggerOptions = {
    /** ログファイルのパス（例: sf-tools/logs/deploy.log） */
    file: string;
    /** コマンドの行に出す名前（例: sft deploy） */
    name: string;
    /** new: 始めに空にする / append: 追記 */
    mode: "new" | "append";
    /** コマンドの出力を、画面にも出す */
    verbose?: boolean;
    color?: boolean;
    /** 失敗したときにログへ 1 行書く、道具の版 */
    toolVersions?: () => Promise<string>;
};

export type CommandStatus = "ok" | "noChange" | "failed";

export type LoggedRunOptions = RunOptions & {
    /** false: 出力をログに残さない（秘密の値を含む応答を読むとき） */
    logOutput?: boolean;
};

export type Logger = {
    log: (level: LogLevel, message: string) => void;
    run: (
        command: string,
        args: readonly string[],
        options?: LoggedRunOptions,
    ) => Promise<RunResult & { status: CommandStatus }>;
};

const noChangeMarks = ["NothingToDeploy", "No local changes to deploy"];

export function createLogger(box: Toolbox, options: LoggerOptions): Logger {
    const folder = options.file.replace(/[^\\/]*$/, "");
    if (folder !== "") box.files.makeDir(folder);
    if (options.mode === "new") box.files.writeText(options.file, "");
    let versionsWritten = false;

    const now = () => timestamp(box.clock.now());
    const log = (level: LogLevel, message: string) => {
        const safe = maskSecrets(message);
        box.files.appendText(options.file, fileLine(now(), level, safe));
        for (const line of screenLines(level, safe, options.color ?? false)) box.output.err(line);
    };

    const writeVersions = async () => {
        if (versionsWritten || !options.toolVersions) return;
        versionsWritten = true;
        // 版の確認に失敗しても、もとの失敗の記録は残す
        const line = await options.toolVersions().catch(() => "不明");
        box.files.appendText(options.file, `[${now()}] [ENV] ${line}\n`);
    };

    const run: Logger["run"] = async (command, args, runOptions = {}) => {
        const { logOutput = true, ...rest } = runOptions;
        const shown = maskSecrets([command, ...args].join(" "));
        log("CMD", `[${options.name}] ${shown}`);

        // 画面へは、行がそろってから、伏せ字にして出す。標準出力と標準エラーは別々にまとめる。
        // 出力をログに残さない指定（秘密を含む応答）は、--verbose でも画面に出さない
        const screen = options.verbose && logOutput;
        const writers = {
            stdout: createLineWriter((line) => box.output.err(line)),
            stderr: createLineWriter((line) => box.output.err(line)),
        };

        let result: RunResult;
        try {
            result = await box.run(
                command,
                args,
                screen ? { ...rest, onChunk: (text, stream) => writers[stream].push(text) } : rest,
            );
        } catch (error) {
            log("ERROR", error instanceof Error ? error.message : String(error));
            await writeVersions();
            throw error;
        }
        writers.stdout.flush();
        writers.stderr.flush();

        // 時間切れ・中断は、出力に「変更なし」の印があっても、失敗
        const stopped = result.timedOut || result.aborted;
        const noChange = !stopped && noChangeMarks.some((mark) => result.output.includes(mark));
        const status: CommandStatus = noChange ? "noChange" : result.code === 0 ? "ok" : "failed";
        if (noChange)
            log(
                "WARNING",
                "組織との差分が検出されませんでした (NothingToDeploy)。ローカルのソースはすでに組織と一致しています。",
            );

        const clean = logOutput ? maskSecrets(stripTermCodes(result.output)) : "";
        const ts = now();
        box.files.appendText(options.file, prefixLines(`[${ts}] [OUT] `, clean));
        if (status === "failed") {
            const header = `====== [${ts}] ERROR: [${options.name}] ${shown} ======\n`;
            box.files.appendText(`${folder}error.log`, header + prefixLines("  ", clean));
            await writeVersions();
        }
        return { ...result, status };
    };

    return { log, run };
}
