// 外のコマンドを動かす、ただ 1 つの場所（doc/rebuild-design.md 7.1）。
// 非同期だけを使う（ほかのコマンドの実行中も、デバッグログの取得の繰り返しが動くように: 6.3）。シェルは通さない
//   - 時間切れは終了コード 124、中断は 130。子の子も、できる範囲で止める
//     （Windows は taskkill で木ごと、ほかは直接の子まで。今のシェル版の run_with_timeout と同じ範囲）
//   - 子の子が出力の口を持ったままでも、本体が終われば、少し待って戻る
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { EXIT } from "../core/exit-codes.ts";
import type { Runner, RunOptions, RunResult } from "../core/toolbox.ts";
import { isUnsafeForCmd } from "../core/windows-shim.ts";
import { envValue, type Resolved, resolveCommand } from "./resolve.ts";

const TIMED_OUT = 124;
/** 止める合図のあと、強制で止めるまで */
const KILL_AFTER_MS = 2_000;
/** 本体が終わったあと、出力の残りを待つ時間 */
const DRAIN_MS = 2_000;

export function mergeEnv(base: NodeJS.ProcessEnv, extra: RunOptions["env"], platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const [name, value] of Object.entries(extra ?? {})) {
    const same = (key: string) => (platform === "win32" ? key.toLowerCase() === name.toLowerCase() : key === name);
    for (const key of Object.keys(env).filter(same)) delete env[key];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function start(resolved: Resolved, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  if (!resolved.viaCmd) return spawn(resolved.file, [...resolved.prefixArgs, ...args], { cwd, env, windowsHide: true });

  const unsafe = [resolved.file, ...args].find(isUnsafeForCmd);
  if (unsafe !== undefined) throw new Error(`cmd.exe を通す起動に、渡せない文字があります: ${unsafe}`);
  const line = [resolved.file, ...args].map((a) => `"${a}"`).join(" ");
  const shell = envValue(env, "ComSpec") ?? "cmd.exe";
  return spawn(shell, ["/d", "/s", "/c", `"${line}"`], { cwd, env, windowsHide: true, windowsVerbatimArguments: true });
}

function stopTree(child: ChildProcess, env: NodeJS.ProcessEnv): NodeJS.Timeout | undefined {
  const pid = child.pid;
  if (pid === undefined) return undefined;
  if (process.platform === "win32") {
    const taskkill = join(envValue(env, "SystemRoot") ?? "C:\\Windows", "System32", "taskkill.exe");
    spawn(taskkill, ["/T", "/F", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill("SIGKILL"));
    return undefined;
  }
  // 直接の子を先に止める（親が先に終わると、子を親の番号で探せなくなる）。pkill がなくても、本体は止める
  const stop = (signal: "TERM" | "KILL") => {
    const own = () => child.kill(`SIG${signal}`);
    const killer = spawn("pkill", [`-${signal}`, "-P", String(pid)], { stdio: "ignore" });
    killer.on("error", own);
    killer.on("close", own);
  };
  stop("TERM");
  return setTimeout(() => stop("KILL"), KILL_AFTER_MS);
}

export const run: Runner = async (command, args, options = {}): Promise<RunResult> => {
  const platform = process.platform;
  const env = mergeEnv(process.env, options.env, platform);
  const cwd = options.cwd ?? process.cwd();
  const resolved = await resolveCommand(command, {
    platform,
    env,
    cwd,
    allowCmdShell: options.allowCmdShell ?? false,
    nodeOutput: async (script) => (await run(process.execPath, [script], { cwd, env: options.env, timeoutMs: 30_000 })).stdout,
  });

  if (options.signal?.aborted) {
    return { code: EXIT.interrupted, stdout: "", stderr: "", output: "", timedOut: false, aborted: true };
  }

  return new Promise<RunResult>((done, fail) => {
    const child = start(resolved, args, cwd, env);
    const result = { stdout: "", stderr: "", output: "" };
    let timedOut = false;
    let aborted = false;
    let finished = false;
    let limit: NodeJS.Timeout | undefined;
    let force: NodeJS.Timeout | undefined;
    let drain: NodeJS.Timeout | undefined;

    const cleanup = () => {
      finished = true;
      clearTimeout(limit);
      clearTimeout(force);
      clearTimeout(drain);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (exitCode: number | null) => {
      if (finished) return;
      cleanup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      const code = timedOut ? TIMED_OUT : aborted ? EXIT.interrupted : (exitCode ?? EXIT.failure);
      done({ code, ...result, timedOut, aborted });
    };
    const onAbort = () => {
      aborted = true;
      force = stopTree(child, env);
    };

    for (const stream of ["stdout", "stderr"] as const) {
      // 文字の途中で切れないように、ストリームの側で UTF-8 にする
      child[stream]?.setEncoding("utf8").on("data", (text: string) => {
        result[stream] += text;
        result.output += text;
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
        force = stopTree(child, env);
      }, options.timeoutMs);
    }
    options.signal?.addEventListener("abort", onAbort);
  });
};
