/**
 * sft の本体の入口: 引数を見て、サブコマンドの表から振り分ける。
 * 引数は main の引数で受け取る（process.argv を直接読まない。全体の sft から、中の版へ渡すときに呼ばれるため: 4.2）
 *   - 引数なしで force-* の中なら、組織に接続してランチャーを開く（commands/start.ts）。ほかの場所の引数なし・--help・-h は使い方、
 *     --version・-v は版を出す。<サブコマンド> --help はそのコマンドの使い方
 *   - SF_TOOLS_AI=1 のときは、AI が動かさないコマンドを始める前に止め、入力を読まない（ai-guard.ts。終了コード 20）
 *   - 版の固定の確認・中の版への受け渡し・--events の可否の判定は、この前の launch.ts が行う
 *
 * @packageDocumentation
 */
import { basename } from "node:path";
import { commands } from "./commands/index.ts";
import { openStart } from "./commands/start.ts";
import { AiInputStop, aiBlocked, aiInput } from "./core/shared/ai-guard.ts";
import { commandHelpText, helpText } from "./core/shared/command.ts";
import { EXIT } from "./core/shared/exit-codes.ts";
import type { Toolbox } from "./core/shared/toolbox.ts";
import { readVersion } from "./io/package-version.ts";
import { realToolbox } from "./io/toolbox.ts";

const isHelp = (arg: string | undefined) => arg === "--help" || arg === "-h";

/** sft の本体の入口。引数を見て、サブコマンドの表から振り分ける。終了コードを返す */
export async function main(argv: readonly string[], box: Toolbox = realToolbox()): Promise<number> {
    if (box.env("SF_TOOLS_AI") !== "1") return dispatch(argv, box);
    const guard = aiInput(box);
    try {
        const code = await dispatch(argv, { ...box, input: guard.input });
        // 途中で失敗として扱われても、入力で止まったことは、確認待ちで返す
        return guard.stopped() ? EXIT.needAnswer : code;
    } catch (e) {
        if (e instanceof AiInputStop) return EXIT.needAnswer;
        throw e;
    }
}

async function dispatch(argv: readonly string[], box: Toolbox): Promise<number> {
    const { output } = box;
    const [sub, ...rest] = argv;
    const starts = sub === undefined && basename(process.cwd()).startsWith("force-");
    const known = commands.some((c) => c.name === sub);
    // AI が動かさないコマンドは、始める前に止める（使い方の表示は通す）
    const blocked =
        box.env("SF_TOOLS_AI") === "1" && (starts || (known && !isHelp(rest[0]))) ? aiBlocked(sub, rest) : null;
    if (blocked !== null) {
        output.err(`[確認待ち] (名前なし): ${blocked} は、AI 操作では動かしません。人が実行してください。`);
        return EXIT.needAnswer;
    }
    // 引数なし: force-* の中なら、組織に接続し、手元の準備をして、ランチャーを開く（6.1）。ほかの場所では使い方を出す
    if (starts) return openStart(box, commands);
    if (sub === undefined || isHelp(sub)) {
        output.out(helpText(readVersion(), commands));
        return EXIT.ok;
    }
    if (sub === "--version" || sub === "-v") {
        const version = commands.find((c) => c.name === "version");
        if (version) return version.run(rest, box);
        output.out(readVersion());
        return EXIT.ok;
    }
    const command = commands.find((c) => c.name === sub);
    if (!command) {
        output.err(`[ERROR] 知らないサブコマンド: ${sub}`);
        return EXIT.failure;
    }
    if (isHelp(rest[0])) {
        output.out(commandHelpText(command));
        return EXIT.ok;
    }
    return command.run(rest, box);
}
