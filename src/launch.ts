/**
 * 入口（bin/sft.js）から呼ぶ、起動の最初の手順（doc/design/architecture.md 4.2）:
 *   版を固定したプロジェクトの中なら、そろっているかを確かめて、中の版へ渡す。固定がなければ、自分で動く。
 *
 * 全体の sft と中の版の受け渡しの約束（約束の版 1。凍結する: 4.7）
 *   - 中の版の入口 sf-tools/node_modules/\@tama-create/sf-tools/bin/sft.js を、同じプロセスで読み込む
 *   - 読み込まれた入口は、process.argv の引数で動き、終了コードを process.exitCode に入れてから、読み込みを終える
 *   - 渡す側は、環境変数 SFT_DELEGATED に「約束の版|渡す先の入口」を入れる
 *   - 受けた側は、この環境変数をすぐ消し（子のプロセスが、版の確認を飛ばさないように）、もう一度は渡さない。
 *     宛先が自分でなければ、止まる（同じ所へ、何度も渡さないように）
 *
 * 固定した版が入っていない・違うときは、入れるかを聞き、Y なら npm ci --ignore-scripts で入れる。AI 操作では確認待ち（20）、
 * GitHub Actions では聞かずに止まる。--events のときは、使ってよいコマンドかを先に判定し、出入りを JSON の行にして、最後に結果の行を出す
 * （events-protocol.md）。起動の失敗の文は、伏せ字を通して 1 行で出す。
 *
 * 中の版を直接起動して版が違うとき（Actions・フックの呼び方）は、聞かず・入れずに止まる。
 * 入れ直しても、読み込み済みの古いコードが動き続けるため。
 * `sft mcp` も、聞かずに止まる（標準入力が MCP の通信路で、質問を読むと通信を壊すため）
 *
 * @packageDocumentation
 */
import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "./cli.ts";
import { commands } from "./commands/index.ts";
import { runsWithEvents } from "./core/shared/command.ts";
import { decidePlan, PACKAGE_NAME, type Plan } from "./core/shared/delegate.ts";
import { encodeEvent } from "./core/shared/events.ts";
import { EXIT } from "./core/shared/exit-codes.ts";
import { createLineWriter } from "./core/shared/lines.ts";
import { maskSecrets } from "./core/shared/mask.ts";
import type { Toolbox } from "./core/shared/toolbox.ts";
import { type EventsIo, eventsToolbox, stdioEventsIo } from "./io/events-box.ts";
import { findPinnedProject } from "./io/pinned-project.ts";
import { realToolbox } from "./io/toolbox.ts";
import { askYesNo } from "./ui/confirm.ts";

/** 中の版へ渡したことを、渡した先に知らせる環境変数の名前 */
export const DELEGATED = "SFT_DELEGATED";
const CONTRACT = 1;
const INSTALL_LIMIT_MS = 10 * 60_000;

/** 起動の手順が使う事実と部品（引数・入口の場所・作業フォルダ・環境変数・道具の箱・中の版の読み込み・--events の入出力） */
export type LaunchContext = {
    argv: readonly string[];
    /** 今動いている入口の、実際の場所 */
    selfEntry: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
    box?: Toolbox;
    /** 中の版を読み込んで、終了コードを返す */
    load?: (entry: string) => Promise<number>;
    /** `--events` の行の出入り口（省くと、標準出力・標準入力） */
    events?: EventsIo;
    /** 中の版へ渡した（結果の行は、渡した先が出す）。start が立てる */
    delegated?: boolean;
};

const EVENTS = "--events";

/**
 * `--events`（画面とのやり取りの形。doc/design/events-protocol.md）を使ってよいか。使えないときは、その理由
 * 使えるのは、画面に出す毎日のコマンド（メニューの組が 3 未満と、switch-org）と、読み取りだけのコマンドだけ。
 * GitHub Actions と AI 操作では使えない。管理者向けのコマンドは、秘密の入力・確認が多いので、端末で行う
 */
export function eventsRefusal(argv: readonly string[], env: NodeJS.ProcessEnv): string | null {
    if (env.GITHUB_ACTIONS === "true") return "GitHub Actions 上では、--events を使えません。";
    if (env.SF_TOOLS_AI === "1" || argv.includes("--ai")) return "AI 操作では、--events を使えません。";
    const sub = argv.find((a) => a !== EVENTS);
    if (sub === undefined) return "--events は、サブコマンドと一緒に使います。";
    const command = commands.find((c) => c.name === sub);
    // 組織の切り替え（switch-org。組 3）も通す（runsWithEvents）。ほかの組 3 以上は、端末で動かす
    const allowed = command !== undefined && runsWithEvents(command);
    return allowed ? null : `sft ${sub} は、端末で動かしてください（--events は、画面に出す毎日のコマンドだけ）。`;
}

async function loadEntry(entry: string): Promise<number> {
    // Windows の C:\ のパスは、そのままでは import() に渡せないので、file URL にする
    await import(pathToFileURL(entry).href);
    return Number(process.exitCode ?? EXIT.ok);
}

/** 実際の場所（ジャンクションやリンクをたどる）。なければ、そのまま */
function realPathOf(path: string): string {
    try {
        return realpathSync.native(path);
    } catch {
        return path;
    }
}

/** 同じファイルを指すか。Windows は、パスの大文字・小文字を区別しない */
function samePath(a: string, b: string): boolean {
    const [x, y] = [realPathOf(a), realPathOf(b)];
    return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

function isInside(folder: string, file: string): boolean {
    const way = relative(realPathOf(folder), realPathOf(file));
    return way !== "" && !way.startsWith("..") && !isAbsolute(way);
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function planAt(cwd: string): Promise<Plan> {
    try {
        return decidePlan(await findPinnedProject(cwd));
    } catch (error) {
        return { kind: "broken", reason: messageOf(error) };
    }
}

/** 固定した版を入れる。そろったら null、止まるときは終了コード */
async function install(
    plan: Extract<Plan, { kind: "install" }>,
    context: LaunchContext,
    box: Toolbox,
): Promise<number | null> {
    const { output } = box;
    const fact = `固定した版の ${PACKAGE_NAME} が入っていません（固定: ${plan.locked} / 入っている版: ${plan.installed ?? "なし"}）`;
    const question = `npm ci --prefix "${plan.folder}" で、固定した版を入れますか？`;
    if (context.env.GITHUB_ACTIONS === "true" || isInside(plan.folder, context.selfEntry)) {
        output.err(`[ERROR] ${fact}`);
        return EXIT.failure;
    }
    if (context.argv.find((a) => !a.startsWith("-")) === "mcp") {
        // MCP サーバーは、標準入力が通信路。質問を読むと通信を壊す（または、答えを待って止まる）ので、聞かずに止める
        output.err(`[ERROR] ${fact}`);
        output.err(`${plan.folder} で npm ci --ignore-scripts を実行してから、もう一度起動してください`);
        return EXIT.failure;
    }
    // 新しく作った作業フォルダでは必ず通るので、警告にはしない
    output.err(
        plan.installed === null
            ? `[INFO] このフォルダは初めてなので、このプロジェクトで使う版の sft（${plan.locked}）を入れます。`
            : `[INFO] このプロジェクトで使う sft の版が変わったので、入れ直します（${plan.installed} → ${plan.locked}）。`,
    );
    if (context.argv.includes("--ai") || context.env.SF_TOOLS_AI === "1") {
        // 名前のない質問は、AI からは答えられない（人に頼む合図）
        output.err(`[確認待ち] (名前なし): ${question}`);
        return EXIT.needAnswer;
    }
    const answer = await askYesNo(box.input, question);
    if (answer === "interrupted") return EXIT.interrupted;
    if (answer !== "yes") return EXIT.failure;

    const writers = {
        stdout: createLineWriter((line) => output.err(line)),
        stderr: createLineWriter((line) => output.err(line)),
    };
    const result = await box.run(
        "npm",
        ["ci", "--prefix", plan.folder, "--ignore-scripts", "--no-audit", "--no-fund"],
        {
            timeoutMs: INSTALL_LIMIT_MS,
            onChunk: (chunk, stream) => writers[stream].push(chunk),
        },
    );
    writers.stdout.flush();
    writers.stderr.flush();
    if (result.code !== 0) {
        output.err("[ERROR] npm ci が失敗しました");
        return EXIT.failure;
    }
    return null;
}

async function start(context: LaunchContext, box: Toolbox): Promise<number> {
    // サブコマンドは、--events を知らない（箱の差し替えだけ。ここで除く）
    const argv = context.argv.filter((a) => a !== EVENTS);
    const received = context.env[DELEGATED];
    delete context.env[DELEGATED];
    if (received !== undefined && received !== "") {
        // 約束の版が新しくなっても、宛先が自分なら受ける（新しい版は、足すだけにする: 4.7）
        const target = /^\d+\|(.*)$/s.exec(received)?.[1];
        if (target !== undefined && samePath(target, context.selfEntry)) return main(argv, box);
        box.output.err(
            `[ERROR] 受け渡しの印（${DELEGATED}）の宛先が、この sft ではありません: ${maskSecrets(received)}`,
        );
        return EXIT.failure;
    }

    let plan = await planAt(context.cwd);
    let installedNow = false;
    if (plan.kind === "install") {
        const stopped = await install(plan, context, box);
        if (stopped !== null) return stopped;
        installedNow = true;
        plan = await planAt(context.cwd);
        if (plan.kind === "install") {
            box.output.err("[ERROR] 入れたあとも、固定した版がそろいません");
            return EXIT.failure;
        }
    }
    if (plan.kind === "broken") {
        box.output.err(`[ERROR] ${maskSecrets(plan.reason)}`);
        return EXIT.failure;
    }
    if (plan.kind === "self") return main(argv, box);
    if (samePath(plan.entry, context.selfEntry)) {
        if (!installedNow) return main(argv, box);
        // どう呼ばれても、入れ直した回に、読み込み済みの古いコードは動かさない
        box.output.err("[ERROR] 固定した版を入れ直しました。動いている sft は入れ直す前の版なので、ここで止まります");
        return EXIT.failure;
    }

    if (context.env.SFT_DEBUG === "1") box.output.err(`[受け渡し] ${context.selfEntry} → ${plan.entry}`);
    context.env[DELEGATED] = `${CONTRACT}|${plan.entry}`;
    context.delegated = true;
    return (context.load ?? loadEntry)(plan.entry);
}

/** 起動の最初の手順。固定した版があれば中の版へ渡し、なければ自分で動く。終了コードを返す */
export async function launch(context: LaunchContext): Promise<number> {
    const events = context.argv.includes(EVENTS);
    // 中の版へ渡すと、中の版の launch も、自分の出入り口を作る（標準入力の受け口が 2 つになる）。外側のは、問いが来ても使われない
    // （標準入力は、問われるまで止めてあり、読むのは、問う側だけ）ので、害はない
    const io = events ? (context.events ?? stdioEventsIo()) : null;
    let box = context.box ?? realToolbox();
    if (events && io !== null) box = eventsToolbox(box, io);
    let code: number;
    try {
        const refusal = events ? eventsRefusal(context.argv, context.env) : null;
        if (refusal !== null) {
            box.output.err(`[ERROR] ${refusal}`);
            code = EXIT.failure;
        } else code = await start(context, box);
    } catch (error) {
        // どこで失敗しても、伏せ字にした 1 行で出す（生の文や、呼び出しの経路を出さない）
        box.output.err(`[ERROR] ${maskSecrets(messageOf(error))}`);
        code = EXIT.failure;
    }
    // 結果の行は、最後に 1 回。中の版へ渡したときは、渡した先が出す
    if (io !== null && context.delegated !== true) io.write(encodeEvent({ v: 1, type: "result", code }));
    return code;
}
