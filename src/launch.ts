/**
 * 入口（bin/sft.js）から呼ぶ、起動の最初の手順（doc/design/rebuild-design.md 4.2）:
 *   版を固定したプロジェクトの中なら、そろっているかを確かめて、中の版へ渡す。固定がなければ、自分で動く。
 *
 * 全体の sft と中の版の受け渡しの約束（約束の版 1。凍結する: 4.7）
 *   - 中の版の入口 sf-tools/node_modules/\@tama-create/sf-tools/bin/sft.js を、同じプロセスで読み込む
 *   - 読み込まれた入口は、process.argv の引数で動き、終了コードを process.exitCode に入れてから、読み込みを終える
 *   - 渡す側は、環境変数 SFT_DELEGATED に「約束の版|渡す先の入口」を入れる
 *   - 受けた側は、この環境変数をすぐ消し（子のプロセスが、版の確認を飛ばさないように）、もう一度は渡さない。
 *     宛先が自分でなければ、止まる（同じ所へ、何度も渡さないように）
 *
 * 中の版を直接起動して版が違うとき（Actions・フックの呼び方）は、聞かず・入れずに止まる。
 * 入れ直しても、読み込み済みの古いコードが動き続けるため
 *
 * @packageDocumentation
 */
import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "./cli.ts";
import { decidePlan, PACKAGE_NAME, type Plan } from "./core/shared/delegate.ts";
import { EXIT } from "./core/shared/exit-codes.ts";
import { createLineWriter } from "./core/shared/lines.ts";
import { maskSecrets } from "./core/shared/mask.ts";
import type { Toolbox } from "./core/shared/toolbox.ts";
import { findPinnedProject } from "./io/pinned-project.ts";
import { realToolbox } from "./io/toolbox.ts";
import { askYesNo } from "./ui/confirm.ts";

export const DELEGATED = "SFT_DELEGATED";
const CONTRACT = 1;
const INSTALL_LIMIT_MS = 10 * 60_000;

export type LaunchContext = {
    argv: readonly string[];
    /** 今動いている入口の、実際の場所 */
    selfEntry: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
    box?: Toolbox;
    /** 中の版を読み込んで、終了コードを返す */
    load?: (entry: string) => Promise<number>;
};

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
    output.err(`[WARNING] ${fact}`);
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
    const received = context.env[DELEGATED];
    delete context.env[DELEGATED];
    if (received !== undefined && received !== "") {
        // 約束の版が新しくなっても、宛先が自分なら受ける（新しい版は、足すだけにする: 4.7）
        const target = /^\d+\|(.*)$/s.exec(received)?.[1];
        if (target !== undefined && samePath(target, context.selfEntry)) return main(context.argv, box);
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
    if (plan.kind === "self") return main(context.argv, box);
    if (samePath(plan.entry, context.selfEntry)) {
        if (!installedNow) return main(context.argv, box);
        // どう呼ばれても、入れ直した回に、読み込み済みの古いコードは動かさない
        box.output.err("[ERROR] 固定した版を入れ直しました。動いている sft は入れ直す前の版なので、ここで止まります");
        return EXIT.failure;
    }

    if (context.env.SFT_DEBUG === "1") box.output.err(`[受け渡し] ${context.selfEntry} → ${plan.entry}`);
    context.env[DELEGATED] = `${CONTRACT}|${plan.entry}`;
    return (context.load ?? loadEntry)(plan.entry);
}

export async function launch(context: LaunchContext): Promise<number> {
    const box = context.box ?? realToolbox();
    try {
        return await start(context, box);
    } catch (error) {
        // どこで失敗しても、伏せ字にした 1 行で出す（生の文や、呼び出しの経路を出さない）
        box.output.err(`[ERROR] ${maskSecrets(messageOf(error))}`);
        return EXIT.failure;
    }
}
