/**
 * 入口（bin/sft.js）から呼ぶ、起動の最初の手順（doc/design/architecture.md 4.2）:
 *   版を固定したプロジェクトの中なら、そろっているかを確かめて、中の版へ渡す。固定がなければ、自分で動く。
 *   その前に、管理者専用の保守のコマンドは、どこで実行しても、管理者用のフォルダ（作業フォルダ/admin/force-XXXX）へ移る
 *   （場所の決め方は core/project/admin-place.ts。なければ、確かめてから作る: admin-folder-make.ts。中の版は、移った先のものになる）。
 *   変更するコマンドなら、移ったあと、フォルダを最新の main にそろえてから、版をそろえる（admin-folder-sync.ts）。
 *   引数なしの sft なら、main の版が今のブランチと違うときに、main を取り込んでから、版をそろえる（core/daily/work-branch-sync.ts。
 *   GitHub Actions・AI 操作・中の版を直接起動したときは、しない）。渡す側でするので、フォルダの中の版が古くても、全体の sft が新しければ、そろう。
 *
 * 全体の sft と中の版の受け渡しの約束（約束の版 1。凍結する: 4.7）
 *   - 中の版の入口 sf-tools/node_modules/\@tama-create/sf-tools/bin/sft.js を、同じプロセスで読み込む
 *   - 読み込まれた入口は、process.argv の引数で動き、終了コードを process.exitCode に入れてから、読み込みを終える
 *   - 渡す側は、環境変数 SFT_DELEGATED に「約束の版|渡す先の入口」を入れる
 *   - 受けた側は、この環境変数をすぐ消し（子のプロセスが、版の確認を飛ばさないように）、もう一度は渡さない。
 *     宛先が自分でなければ、止まる（同じ所へ、何度も渡さないように）
 *
 * 固定した版が入っていない・違うときは、人が使うときは、聞かずに npm ci --ignore-scripts で入れる（入れないと先へ進めないため。
 * 入るのは、npm の公式の置き場の、このパッケージの版だけ: core/shared/delegate.ts が、ほかの指定を止める）。AI 操作では確認待ち（20）、
 * GitHub Actions では聞かずに止まる。--events のときは、使ってよいコマンドかを先に判定し、出入りを JSON の行にして、最後に結果の行を出す
 * （events-protocol.md）。起動の失敗の文は、伏せ字を通して 1 行で出す。
 *
 * 例外: 版と使い方の表示（-v・--version・version・-h・--help・<コマンド> --help）は、見るだけなので、人が使うときは、何も入れない。
 * 固定した版が入っていなければ、その旨を知らせて、今動いている版で表示する。
 *
 * 例外: sft project upgrade --rollback は、固定した版に渡さず、今動いている版で動く（固定した版が壊れていても、戻せるように）。
 *
 * 中の版を直接起動して版が違うとき（Actions・フックの呼び方）は、聞かず・入れずに止まる（Actions 以外では、sft を一度実行する案内を添える）。
 * 入れ直しても、読み込み済みの古いコードが動き続けるため。
 * `sft mcp` も、聞かずに止まる（標準入力が MCP の通信路で、質問を読むと通信を壊すため）
 *
 * @packageDocumentation
 */
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "./cli.ts";
import { commands } from "./commands/index.ts";
import { syncWorkBranch } from "./core/daily/work-branch-sync.ts";
import { makeAdminFolder } from "./core/project/admin-folder-make.ts";
import { syncAdminFolder } from "./core/project/admin-folder-sync.ts";
import { type AdminFolder, adminPlace, inAdmin, readsOnly } from "./core/project/admin-place.ts";
import { runsWithEvents } from "./core/shared/command.ts";
import { decidePlan, PACKAGE_NAME, type Plan } from "./core/shared/delegate.ts";
import { encodeEvent } from "./core/shared/events.ts";
import { EXIT } from "./core/shared/exit-codes.ts";
import { installPinned } from "./core/shared/install-pinned.ts";
import { maskSecrets } from "./core/shared/mask.ts";
import type { Toolbox } from "./core/shared/toolbox.ts";
import { type EventsIo, eventsToolbox, stdioEventsIo } from "./io/events-box.ts";
import { readVersion } from "./io/package-version.ts";
import { findPinnedProject } from "./io/pinned-project.ts";
import { realToolbox } from "./io/toolbox.ts";
import { slashPath, workRootPath } from "./io/work-root.ts";
import { askYesNo } from "./ui/confirm.ts";
import { chooseNumber } from "./ui/prompt.ts";

/** 中の版へ渡したことを、渡した先に知らせる環境変数の名前 */
export const DELEGATED = "SFT_DELEGATED";
const CONTRACT = 1;

/** 起動の手順が使う事実と部品（引数・入口の場所・作業フォルダ・環境変数・道具の箱・中の版の読み込み・--events の入出力） */
export type LaunchContext = {
    argv: readonly string[];
    /** 今動いている入口の、実際の場所 */
    selfEntry: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
    box?: Toolbox;
    /** 今いるフォルダを変える（省くと、process.chdir） */
    chdir?: (dir: string) => void;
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

/** 版か使い方を見るだけの呼び方か */
function showsOnly(argv: readonly string[]): boolean {
    const [sub, next] = argv;
    const help = (a: string | undefined) => a === "-h" || a === "--help";
    return help(sub) || help(next) || sub === "-v" || sub === "--version" || sub === "version";
}

/** 固定した版を入れる。そろったら null、止まるときは終了コード */
async function install(
    plan: Extract<Plan, { kind: "install" }>,
    context: LaunchContext,
    box: Toolbox,
): Promise<number | null> {
    const { output } = box;
    const fact = `固定した版の ${PACKAGE_NAME} が入っていません（固定: ${plan.locked} / 入っている版: ${plan.installed ?? "なし"}）`;
    if (context.env.GITHUB_ACTIONS === "true" || isInside(plan.folder, context.selfEntry)) {
        output.err(`[ERROR] ${fact}`);
        // Git のフックなど、中の版を直接起動したとき: 全体の sft を一度動かせば、そろう
        if (context.env.GITHUB_ACTIONS !== "true")
            output.err("このフォルダで sft を一度実行すると、固定した版が入ります。そのあと、もう一度操作してください");
        return EXIT.failure;
    }
    if (context.argv.find((a) => !a.startsWith("-")) === "mcp") {
        // MCP サーバーは、標準入力が通信路。質問を読むと通信を壊す（または、答えを待って止まる）ので、聞かずに止める
        output.err(`[ERROR] ${fact}`);
        output.err(`${plan.folder} で npm ci --ignore-scripts を実行してから、もう一度起動してください`);
        return EXIT.failure;
    }
    if (context.argv.includes("--ai") || context.env.SF_TOOLS_AI === "1") {
        // 名前のない質問は、AI からは答えられない（人に頼む合図）
        output.err(`[WARNING] ${fact}`);
        output.err(`[確認待ち] (名前なし): npm ci --prefix "${plan.folder}" で、固定した版を入れますか？`);
        return EXIT.needAnswer;
    }
    return (await installPinned(plan, box)) ? null : EXIT.failure;
}

/** 管理者専用の保守のコマンドなら、管理者用のフォルダへ移る（なければ、確かめてから作る）。続けてよければ null、止まるときは終了コード */
async function enterAdminFolder(argv: readonly string[], context: LaunchContext, box: Toolbox): Promise<number | null> {
    // AI 操作では動かさない。人に頼む合図は、本体（ai-guard.ts）が出す
    if (context.env.SF_TOOLS_AI === "1") return null;
    const real = (path: string) => slashPath(realPathOf(path));
    const workRoot = real(workRootPath(context.env.SFT_WORK_DIR));
    const cwd = real(context.cwd);
    const place = await adminPlace(argv, box, cwd, workRoot);
    if (place.kind === "stay") return null;
    if (place.kind === "stopped") {
        box.output.err(`[ERROR] ${place.reason}`);
        return EXIT.failure;
    }
    let made = false;
    const choose = async (title: string, items: readonly string[]) => {
        const r = await chooseNumber(box.input, box.output, title, items);
        return r.kind === "chosen" ? r.index : "quit";
    };
    let folder: AdminFolder;
    if (place.kind === "move") folder = place.folder;
    else if (place.kind === "choose") {
        if (place.unknown.length > 0) {
            box.output.err("[WARNING] どのプロジェクトのものか分からないフォルダがあります（下の一覧には出ません）。");
            for (const line of place.unknown) box.output.err(`  - ${line}`);
        }
        const i = await choose(
            "どのプロジェクトで実行しますか？",
            place.folders.map((f) => `${f.repo}（${real(f.dir)}）`),
        );
        if (i === "quit") {
            box.output.err("[ERROR] 中断しました。");
            return EXIT.failure;
        }
        folder = place.folders[i] as AdminFolder;
    } else {
        const result = await makeAdminFolder(box, `${workRoot}/admin`, place.repo, {
            choose,
            confirm: async (question) => (await askYesNo(box.input, question)) === "yes",
        });
        if (result.kind === "stopped") {
            box.output.err(`[ERROR] ${result.reason}`);
            return EXIT.failure;
        }
        folder = result.folder;
        made = true;
    }
    const isAdmin = inAdmin(folder.dir);
    // リンク（ジャンクション）でも、実際の場所で動かして、その場所を見せる
    const dir = real(folder.dir);
    if (dir !== cwd) {
        (context.chdir ?? process.chdir)(dir);
        context.cwd = dir;
        const where = isAdmin ? "管理者用のフォルダ" : "プロジェクトのフォルダ";
        box.output.err(`[INFO] ${where}で実行します: ${folder.repo}（${dir}）`);
    }
    if (!made && !readsOnly(argv)) await syncAdminFolder(box, dir);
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

    const stoppedAt = await enterAdminFolder(argv, context, box);
    if (stoppedAt !== null) return stoppedAt;

    // 版の戻し（--rollback）は、固定した版に渡さず、全体の sft で動かす。固定した版が壊れていても、戻せるように
    if (argv[0] === "project" && argv[1] === "upgrade" && argv.includes("--rollback")) return main(argv, box);

    let plan = await planAt(context.cwd);
    if (
        argv.length === 0 &&
        (plan.kind === "delegate" || plan.kind === "install") &&
        context.env.GITHUB_ACTIONS !== "true" &&
        context.env.SF_TOOLS_AI !== "1" &&
        !isInside(plan.folder, context.selfEntry)
    ) {
        await syncWorkBranch(box, dirname(plan.folder));
        plan = await planAt(context.cwd);
    }
    let installedNow = false;
    if (
        plan.kind === "install" &&
        showsOnly(argv) &&
        !argv.includes("--ai") &&
        context.env.GITHUB_ACTIONS !== "true" &&
        context.env.SF_TOOLS_AI !== "1" &&
        !isInside(plan.folder, context.selfEntry)
    ) {
        box.output.err(
            `[INFO] このフォルダで使う版は ${plan.locked} です（入っている版: ${plan.installed ?? "なし"}）。次に sft を実行したときに入ります。`,
        );
        box.output.err(`[INFO] パソコンに入れた sft（${readVersion()}）で表示します。`);
        return main(argv, box);
    }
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
    // 渡した先が「このパソコンの全体の版」を表示できるように（sft --version）
    context.env.SFT_ENTRY_VERSION = readVersion();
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
