/**
 * 外のコマンドを動かす場所（doc/design/architecture.md 7.1）。例外は、ブラウザを開く open-browser.ts と、sft pull の pull-deps.ts。
 * 非同期だけを使う（ほかのコマンドの実行中も、デバッグログの取得の繰り返しが動くように: 6.3）。シェルは通さない
 *   - 環境変数 SF_TOOLS_ANSWERS（AI 操作の確認の答え）は、子に渡さない（指定して渡すときを除く）
 *   - 時間切れは終了コード 124（起動するものを決める時間、最大 30 秒は含まない）、中断は 130
 *   - 止めるときは、子の子も止める（Windows は taskkill で木ごと。ほかは ps で子孫を調べて、TERM のあと KILL）。
 *     プロセスのグループは分けない（端末の Ctrl+C が、子にもそのまま届くように）
 *   - 子の子が出力の口を持ったままでも、本体が終われば、少し待って戻る
 *   - まとめた出力（output）は、標準出力と標準エラーを行の単位でつなぐ（行の途中に割り込ませない）
 *
 * @packageDocumentation
 */
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { EXIT } from "../core/shared/exit-codes.ts";
import type { Runner, RunOptions, RunResult } from "../core/shared/toolbox.ts";
import { isUnsafeForCmd } from "../core/shared/windows-shim.ts";
import { envValue, type Resolved, resolveCommand } from "./resolve.ts";

const TIMED_OUT = 124;
/** 止める合図のあと、強制で止めるまで */
const KILL_AFTER_MS = 2_000;
/** 本体が終わったあと、出力の残りを待つ時間 */
const DRAIN_MS = 2_000;

/** 今の環境変数に、追加の指定を重ねる（undefined は、その変数を消す） */
export function mergeEnv(
    base: NodeJS.ProcessEnv,
    extra: RunOptions["env"],
    platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...base };
    for (const [name, value] of Object.entries(extra ?? {})) {
        const same = (key: string) => (platform === "win32" ? key.toLowerCase() === name.toLowerCase() : key === name);
        for (const key of Object.keys(env).filter(same)) delete env[key];
        if (value !== undefined) env[name] = value;
    }
    return env;
}

const systemFile = (env: NodeJS.ProcessEnv, name: string) =>
    join(envValue(env, "SystemRoot") ?? "C:\\Windows", "System32", name);

function start(resolved: Resolved, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
    if (!resolved.viaCmd)
        return spawn(resolved.file, [...resolved.prefixArgs, ...args], { cwd, env, windowsHide: true });

    const unsafe = [resolved.file, ...args].find(isUnsafeForCmd);
    if (unsafe !== undefined) throw new Error(`cmd.exe を通す起動に、渡せない値があります: ${unsafe}`);
    const line = [resolved.file, ...args].map((a) => `"${a}"`).join(" ");
    // cmd.exe は、環境変数（ComSpec）に頼らず、Windows の中のものを完全な場所で指す。
    // NoDefaultCurrentDirectoryInExePath: .cmd の中で名前だけで呼ぶコマンドも、今のフォルダから動かさない
    return spawn(systemFile(env, "cmd.exe"), ["/d", "/s", "/c", `"${line}"`], {
        cwd,
        env: mergeEnv(env, { NoDefaultCurrentDirectoryInExePath: "1" }, "win32"),
        windowsHide: true,
        windowsVerbatimArguments: true,
    });
}

/** macOS・Linux: root の子孫の番号。調べられないときは、空 */
function descendants(root: number): Promise<number[]> {
    return new Promise((done) => {
        const ps = spawn("ps", ["-A", "-o", "pid=,ppid="], { stdio: ["ignore", "pipe", "ignore"] });
        let text = "";
        ps.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            text += chunk;
        });
        ps.on("error", () => done([]));
        ps.on("close", () => {
            const rows = text
                .trim()
                .split("\n")
                .map((row) => row.trim().split(/\s+/).map(Number));
            const found: number[] = [];
            for (let parents = [root]; parents.length > 0;) {
                parents = rows
                    .filter(([, parent]) => parent !== undefined && parents.includes(parent))
                    .map(([pid]) => pid as number);
                found.push(...parents);
            }
            done(found);
        });
    });
}

function signalAll(pids: readonly number[], signal: NodeJS.Signals) {
    for (const pid of pids) {
        try {
            process.kill(pid, signal);
        } catch {
            // もう終わっている
        }
    }
}

function stopTree(child: ChildProcess, env: NodeJS.ProcessEnv): void {
    const pid = child.pid;
    if (pid === undefined) return;
    if (process.platform === "win32") {
        const killer = spawn(systemFile(env, "taskkill.exe"), ["/T", "/F", "/PID", String(pid)], {
            windowsHide: true,
            stdio: "ignore",
        });
        killer.on("error", () => child.kill("SIGKILL"));
        killer.on("close", (code) => {
            if (code !== 0) child.kill("SIGKILL");
        });
        return;
    }
    // 子孫の番号は、親を止める前に調べる（親が先に終わると、たどれなくなる）
    void descendants(pid).then((found) => {
        signalAll(found, "SIGTERM");
        child.kill("SIGTERM");
        // 本体が先に終わっても、残った子孫は KILL する
        setTimeout(() => {
            void descendants(pid).then((later) => {
                signalAll([...found, ...later], "SIGKILL");
                if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            });
        }, KILL_AFTER_MS);
    });
}

/** 外のコマンドを動かす本物（Runner）。非同期だけで、シェルは通さない。時間切れは 124・中断は 130 */
export const run: Runner = async (command, args, options = {}): Promise<RunResult> => {
    const platform = process.platform;
    // AI 操作の答え（SF_TOOLS_ANSWERS）は、この実行だけのもの。子のプロセスには渡さない
    const env = mergeEnv(process.env, { SF_TOOLS_ANSWERS: undefined, ...options.env }, platform);
    const cwd = options.cwd ?? process.cwd();
    const resolved = await resolveCommand(command, {
        platform,
        env,
        cwd,
        allowCmdShell: options.allowCmdShell ?? false,
        nodeOutput: async (script) =>
            (await run(process.execPath, [script], { cwd, env: options.env, timeoutMs: 30_000 })).stdout,
    });

    if (options.signal?.aborted) {
        return { code: EXIT.interrupted, stdout: "", stderr: "", output: "", timedOut: false, aborted: true };
    }

    return new Promise<RunResult>((done, fail) => {
        const child = start(resolved, args, cwd, env);
        const result = { stdout: "", stderr: "", output: "" };
        const partial = { stdout: "", stderr: "" };
        let timedOut = false;
        let aborted = false;
        let stopping = false;
        let finished = false;
        let limit: NodeJS.Timeout | undefined;
        let drain: NodeJS.Timeout | undefined;
        let giveUp: NodeJS.Timeout | undefined;

        const cleanup = () => {
            finished = true;
            clearTimeout(limit);
            clearTimeout(drain);
            clearTimeout(giveUp);
            options.signal?.removeEventListener("abort", onAbort);
        };
        const finish = (exitCode: number | null) => {
            if (finished) return;
            cleanup();
            child.stdout?.destroy();
            child.stderr?.destroy();
            for (const rest of [partial.stdout, partial.stderr]) {
                if (rest === "") continue;
                if (result.output !== "" && !result.output.endsWith("\n")) result.output += "\n";
                result.output += rest;
            }
            const code = timedOut ? TIMED_OUT : aborted ? EXIT.interrupted : (exitCode ?? EXIT.failure);
            done({ code, ...result, timedOut, aborted });
        };
        const stop = () => {
            if (stopping) return;
            stopping = true;
            stopTree(child, env);
            // 止める手段が失敗しても、呼び出し元は必ず戻す
            giveUp = setTimeout(
                () => {
                    child.kill("SIGKILL");
                    finish(null);
                },
                KILL_AFTER_MS + DRAIN_MS * 2,
            );
        };
        const onAbort = () => {
            aborted = true;
            stop();
        };

        for (const stream of ["stdout", "stderr"] as const) {
            // 文字の途中で切れないように、ストリームの側で UTF-8 にする
            child[stream]?.setEncoding("utf8").on("data", (text: string) => {
                result[stream] += text;
                const joined = partial[stream] + text;
                const end = joined.lastIndexOf("\n") + 1;
                result.output += joined.slice(0, end);
                partial[stream] = joined.slice(end);
                options.onChunk?.(text, stream);
            });
        }
        child.on("error", (error) => {
            if (finished) return;
            cleanup();
            fail(new Error(`コマンドを起動できません: ${command}（${error.message}）`));
        });
        child.on("exit", (code) => {
            drain = setTimeout(() => finish(code), DRAIN_MS);
        });
        child.on("close", (code) => finish(code));

        // 子が入力を読まずに終わると、書き込みが失敗する。結果は終了コードで分かるので、ここでは何もしない
        child.stdin?.on("error", () => {});
        child.stdin?.end(options.input ?? "");

        if (options.timeoutMs !== undefined) {
            limit = setTimeout(() => {
                timedOut = true;
                stop();
            }, options.timeoutMs);
        }
        options.signal?.addEventListener("abort", onAbort);
    });
};
