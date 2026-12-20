// tests/e2e/run-core.ts - e2e の通し検証（run.ts）の土台: 確認の記録（chk）・sft のコマンドの実行（出力のファイル・経過の表示・上限時間）・経過時間
// 外との出入りは、ctx で受け取る（テストで偽物にするため）。
//
// 守るもの:
//   ・テスト用の作業フォルダ（{E2E_HOME_ROOT}/{E2E_OWNER}/e2e-…）の外では、sft のコマンドを実行しない
//   ・実行前のガード（guardOk）を通っていなければ、何も実行しない
//   ・失敗したときに表示する出力の末尾は、鍵一式の値を伏せる（report.ts の formatFileTail）
import { delimiter } from "node:path";
import type { Runner } from "../../src/core/shared/toolbox.ts";
import { type Env, isTargetProject, maskLine, nativePath } from "./guards.ts";
import { formatFileTail } from "./report.ts";

const NL = String.fromCharCode(10);
const CR = String.fromCharCode(13);

/** 終了シグナルを受けて、後始末に入っているか（onTermination が立てる） */
let terminating = false;

export type Log = (level: string, text: string) => void;

// ------------------------------------------------------------------------------
// 確認の記録
// ------------------------------------------------------------------------------

/** 確認（chk）の記録。失敗しても、全体は止まらない（続きの手順を進められるかは、戻り値で判断する） */
export class Checker {
    pass = 0;
    fail = 0;
    private readonly log: Log;
    constructor(log: Log) {
        this.log = log;
    }

    /** 確認を 1 つ行う。fn が true（または、例外なしで真）なら PASS。例外は、FAIL として記録する。戻り値は、PASS か */
    async chk(desc: string, fn: () => boolean | Promise<boolean>): Promise<boolean> {
        // 終了シグナルを受けたあとは、新しい確認（実環境への操作）を始めない。後始末と並行して、書き込みが進まないようにする
        if (terminating) {
            this.log("WARNING", `  （中断中のため、省略: ${desc}）`);
            this.fail++;
            return false;
        }
        let ok = false;
        try {
            ok = await fn();
        } catch (e) {
            this.log("WARNING", `    （例外: ${e instanceof Error ? e.message : String(e)}）`);
        }
        if (ok) {
            this.log("SUCCESS", `  [PASS] ${desc}`);
            this.pass++;
            return true;
        }
        this.log("ERROR", `  [FAIL] ${desc}`);
        this.fail++;
        return false;
    }
}

// ------------------------------------------------------------------------------
// 経過時間
// ------------------------------------------------------------------------------

/** 「N 分 M 秒」 */
export function formatElapsed(ms: number): string {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

// ------------------------------------------------------------------------------
// sft のコマンドの実行
// ------------------------------------------------------------------------------

export type ExecCtx = {
    run: Runner;
    /** 実行前のガードを通ったあとの環境（GITHUB_ACTIONS・CI は外してある） */
    env: Env;
    log: Log;
    sleep: (ms: number) => Promise<void>;
    /** 現在の時刻（ミリ秒） */
    now: () => number;
    guardOk: boolean;
    /** 実行するもの（例: ["node", "/path/sft.js"]）。先頭が、コマンド */
    sft: readonly string[];
    /** 差し替えのコマンドを置いたフォルダ（PATH の先頭に置く） */
    shimDir: string;
    /** 一時フォルダ（出力のファイルを置く） */
    tmp: string;
    /** フォルダがあるか（なければ、実行しない） */
    isDir: (path: string) => boolean;
    writeFile: (path: string, text: string) => void;
    appendFile: (path: string, text: string) => void;
    readFile: (path: string) => string | null;
    platform?: string;
    /** どの sft の実行にも足す環境変数（差し替えの場所・認証 URL のファイルなど。値は、鍵一式の値を直接は入れない） */
    extraEnv?: Record<string, string>;
};

export type ExecOptions = {
    /** 標準入力（質問への答え。各行の末尾に改行） */
    input?: string;
    /** 出力を、画面にも流す（長い対話の様子を見せるため。鍵一式の値は、流さない設計の sft の出力のまま） */
    tee?: boolean;
    /** 追加の環境変数（undefined は、その変数を消す） */
    env?: Record<string, string | undefined>;
    /** この実行だけの上限（秒）。省くと E2E_CMD_TIMEOUT（既定 1200） */
    timeoutSec?: number;
};

/** 実行できるフォルダか（テスト用の作業フォルダの中だけ） */
export function insideTestWork(env: Env, dir: string): boolean {
    const root = env.E2E_HOME_ROOT ?? "";
    const owner = env.E2E_OWNER ?? "";
    if (root === "" || owner === "") return false;
    const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");
    const prefix = `${norm(root)}/${owner}/`;
    const d = norm(dir);
    if (!d.startsWith(prefix)) return false;
    const first = d.slice(prefix.length).split("/")[0] ?? "";
    return isTargetProject(first);
}

const positive = (v: string | undefined, fallback: number): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * sft のコマンドを、フォルダ dir で実行し、終了コードを返す。出力は ${tmp}/${label}.out に残す。
 * 長い処理が、止まったのか、動いているのか分かるように、E2E_HEARTBEAT_SEC 秒（既定 30）おきに、経過時間を表示する。
 * E2E_CMD_TIMEOUT 秒（既定 1200）を超えたら、打ち切る（終了コード 124）。dir がなければ 125（実行しない）
 */
/** 実行中の sft（中断の後始末が、同じフォルダで同時に動かないように、終わりを待つ） */
const inflight = new Set<Promise<unknown>>();

/** 実行中の sft が、すべて終わるまで待つ */
export async function settled(): Promise<void> {
    while (inflight.size > 0) await Promise.allSettled([...inflight]);
}

export async function execSft(
    ctx: ExecCtx,
    label: string,
    dir: string,
    args: readonly string[],
    options: ExecOptions = {},
): Promise<number> {
    if (!ctx.guardOk) throw new Error("実行前のガードを通っていないため、sft を実行できません。");
    if (!insideTestWork(ctx.env, dir)) throw new Error(`テスト用の作業フォルダの外では、実行できません: ${dir}`);
    if (!ctx.isDir(dir)) {
        ctx.log("ERROR", `  ${label}: フォルダがありません: ${dir}`);
        return 125;
    }
    const outFile = `${ctx.tmp}/${label}.out`;
    ctx.writeFile(outFile, "");
    const hbMs = positive(ctx.env.E2E_HEARTBEAT_SEC, 30) * 1000;
    const timeoutMs = (options.timeoutSec ?? positive(ctx.env.E2E_CMD_TIMEOUT, 1200)) * 1000;
    const [cmd, ...prefix] = ctx.sft;
    if (cmd === undefined) throw new Error("実行する sft が指定されていません。");
    ctx.log("INFO", `  実行: sft ${args.join(" ")}（出力: ${outFile}。上限 ${timeoutMs / 1000} 秒）`);
    const basePath = ctx.env.PATH ?? ctx.env.Path ?? "";
    const start = ctx.now();
    let pending = ""; // tee のための、改行まで届いていない行
    const running = ctx.run(cmd, [...prefix, ...args], {
        cwd: nativePath(dir, ctx.platform),
        ...(options.input === undefined ? {} : { input: options.input }),
        timeoutMs,
        env: {
            PATH: `${ctx.shimDir}${delimiter}${basePath}`,
            Path: `${ctx.shimDir}${delimiter}${basePath}`,
            SF_LAUNCHER_ACTIVE: "1", // 対話のメニュー（ランチャー）を起動しない
            SFT_WORK_DIR: nativePath(dir, ctx.platform), // sft job・project create が、本物の ~/sft-work を使わないように
            ...ctx.extraEnv,
            ...options.env,
        },
        onChunk: (text) => {
            ctx.appendFile(outFile, text);
            if (options.tee === false) return;
            // 既定は、画面にも流す（動いている様子を見せる）。鍵一式の値は、行ごとに伏せてから出す（Actions のログは、公開される）。
            // 値が、チャンクの境目で分かれても漏れないよう、改行までを受けてから出す（改行のない残りは、次を受けるか、終わるまで待つ）
            pending += text;
            const cut = pending.lastIndexOf(NL);
            if (cut < 0) return;
            const complete = pending.slice(0, cut + 1);
            pending = pending.slice(cut + 1);
            process.stderr.write(maskText(complete, ctx.env));
        },
    });
    inflight.add(running);
    const done = () => inflight.delete(running);
    running.then(done, done);
    let result: Awaited<typeof running> | null = null;
    while (result === null) {
        result = await Promise.race([running, ctx.sleep(hbMs).then(() => null)]);
        if (result === null)
            ctx.log("INFO", `    … 実行中: ${label}（経過 ${Math.floor((ctx.now() - start) / 1000)} 秒）`);
    }
    if (options.tee !== false && pending !== "") process.stderr.write(maskText(pending, ctx.env)); // 改行のない最後の残り
    return result.code;
}

/** 複数行の文字列を、行ごとに、鍵一式の値を伏せる（改行は保つ） */
export function maskText(text: string, env: Env): string {
    return text
        .split(NL)
        .map((l) => (l.endsWith(CR) ? `${maskLine(l.slice(0, -1), env)}${CR}` : maskLine(l, env)))
        .join(NL);
}

/** 失敗したときの、出力の末尾の表示（鍵一式の値は伏せる）。表示だけで、戻り値はない */
export function showFileTail(ctx: Pick<ExecCtx, "env" | "log" | "readFile">, file: string, label: string): void {
    const n = positive(ctx.env.E2E_FAIL_LOG_LINES, 40);
    ctx.log("WARNING", `${label}: 出力の末尾（${n} 行）:`);
    const text = ctx.readFile(file);
    const lines = text === null ? [] : formatFileTail(text, n, ctx.env);
    if (lines.length === 0) {
        ctx.log("WARNING", "  （出力がありません）");
        return;
    }
    for (const l of lines) ctx.log("WARNING", `    ${l}`);
}

/** 成功（終了コード 0）することを確かめる。失敗したら、出力の末尾を表示して false */
export async function runOk(
    ctx: ExecCtx,
    label: string,
    dir: string,
    args: readonly string[],
    options: ExecOptions = {},
): Promise<boolean> {
    const code = await execSft(ctx, label, dir, args, options);
    if (code === 0) return true;
    ctx.log(
        "ERROR",
        `  ${label}: 終了コード ${code}${code === 124 ? "（時間切れ: E2E_CMD_TIMEOUT 秒を超えたため、打ち切りました）" : ""}`,
    );
    showFileTail(ctx, `${ctx.tmp}/${label}.out`, label);
    return false;
}

/**
 * 拒否されること（終了コードが 0 以外）を確かめる。拒否されれば true、成功してしまったら false。
 * 125（フォルダがない）・126・127（起動できない）は、拒否ではなく、実行の失敗として、false
 */
export async function runRefused(
    ctx: ExecCtx,
    label: string,
    dir: string,
    args: readonly string[],
    options: ExecOptions = {},
): Promise<boolean> {
    const code = await execSft(ctx, label, dir, args, options);
    if (code === 0) {
        ctx.log("ERROR", `  ${label}: 拒否されるはずが、成功しました`);
        return false;
    }
    if (code >= 125 && code <= 127) {
        ctx.log("ERROR", `  ${label}: 拒否ではなく、実行そのものに失敗しました（終了コード ${code}）`);
        return false;
    }
    return true;
}

/**
 * 条件が満たされるまで、pollMs おきに確かめる（上限 timeoutMs）。満たされれば true。
 * 例: sft job が背景で動かす sf-tools の準備（フック設置・npm install）の完了待ち
 */
export async function waitUntil(
    ctx: Pick<ExecCtx, "sleep">,
    check: () => boolean | Promise<boolean>,
    timeoutMs: number,
    pollMs: number,
): Promise<boolean> {
    let waited = 0;
    while (waited < timeoutMs) {
        if (await check()) return true;
        await ctx.sleep(pollMs);
        waited += pollMs;
    }
    return false;
}

/** 終了シグナルを受ける側の最小の形（process と同じ。テストで差し替える） */
export type SignalSource = {
    on(signal: "SIGINT" | "SIGTERM" | "SIGHUP", listener: () => void): unknown;
    off(signal: "SIGINT" | "SIGTERM" | "SIGHUP", listener: () => void): unknown;
};

/**
 * Ctrl-C（SIGINT）・SIGTERM・SIGHUP（Actions のキャンセル・端末を閉じる）を受けたとき、後始末（cleanup）を行ってから終了する（終了コード 130）。
 * 受けなければ、finally が動かず、書き込んだもの（main の branches.txt・Secret・組織の Apex・sf のエイリアス・認証 URL の一時ファイル）が、戻らないため。
 * 後始末が失敗・例外でも、必ず終了する。2 回目のシグナルは、後始末の途中として無視する。戻り値は、受けるのをやめる関数
 */
export function onTermination(
    cleanup: () => Promise<void>,
    log: Log,
    source: SignalSource = process,
    exit: (code: number) => void = (c) => process.exit(c),
): () => void {
    let running = false;
    terminating = false;
    const handler = (signal: string) => (): void => {
        if (running) return;
        running = true;
        terminating = true;
        log("WARNING", `${signal} を受けました。書き込んだものを元に戻してから、終了します...`);
        cleanup()
            .catch((e) => log("ERROR", `後始末で例外: ${e instanceof Error ? e.message : String(e)}`))
            .finally(() => exit(130));
    };
    const pairs = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((sig) => [sig, handler(sig)] as const);
    for (const [sig, fn] of pairs) source.on(sig, fn);
    return () => {
        for (const [sig, fn] of pairs) source.off(sig, fn);
        terminating = false;
    };
}
