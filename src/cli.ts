// sft の本体の入口: 引数を見て、サブコマンドの表から振り分ける。
// 引数は main の引数で受け取る（process.argv を直接読まない。全体の sft から、中の版へ渡すときに呼ばれるため: 4.2）
import { commands } from "./commands/index.ts";
import { commandHelpText, helpText, type Output } from "./core/command.ts";
import { EXIT } from "./core/exit-codes.ts";
import { readVersion } from "./io/package-version.ts";

const consoleOutput: Output = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

const isHelp = (arg: string | undefined) => arg === "--help" || arg === "-h";

export async function main(argv: readonly string[], output: Output = consoleOutput): Promise<number> {
  const [sub, ...rest] = argv;
  // 引数なしは、あとでランチャーになる（段階 4）。それまでは使い方を出す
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
  return command.run(rest, output);
}
