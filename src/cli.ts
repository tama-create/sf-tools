/**
 * sft の本体の入口: 引数を見て、サブコマンドの表から振り分ける。
 * 引数は main の引数で受け取る（process.argv を直接読まない。全体の sft から、中の版へ渡すときに呼ばれるため: 4.2）
 *
 * @packageDocumentation
 */
import { basename } from "node:path";
import { commands } from "./commands/index.ts";
import { openStart } from "./commands/start.ts";
import { commandHelpText, helpText } from "./core/shared/command.ts";
import { EXIT } from "./core/shared/exit-codes.ts";
import type { Toolbox } from "./core/shared/toolbox.ts";
import { readVersion } from "./io/package-version.ts";
import { realToolbox } from "./io/toolbox.ts";

const isHelp = (arg: string | undefined) => arg === "--help" || arg === "-h";

/** sft の本体の入口。引数を見て、サブコマンドの表から振り分ける。終了コードを返す */
export async function main(argv: readonly string[], box: Toolbox = realToolbox()): Promise<number> {
    const { output } = box;
    const [sub, ...rest] = argv;
    // 引数なし: force-* の中なら、組織に接続し、手元の準備をして、ランチャーを開く（6.1）。ほかの場所では使い方を出す
    if (sub === undefined && basename(process.cwd()).startsWith("force-")) return openStart(box, commands);
    if (sub === undefined || isHelp(sub)) {
        output.out(helpText(readVersion(), commands));
        return EXIT.ok;
    }
    if (sub === "--version" || sub === "-v") {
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
