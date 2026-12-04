// sft（引数なし・force-* の中）: ランチャーを開く（本体は src/ui/launcher.ts）。サブコマンドの表の 1 行ではなく、表から項目を作る側。
// 項目: menu を持つコマンドを order の順に並べる。VS Code のターミナル（TERM_PROGRAM=vscode）では、切り替えの組（group 1）を出さない。
// 裏の判定（sft pr --status）は、同じプロセスの中で、画面に何も出さず・入力を受けずに動かす（別のプロセスを起こさない: 6.3）
import { basename } from "node:path";
import type { Command } from "../core/command.ts";
import type { Toolbox } from "../core/toolbox.ts";
import { runLauncher } from "../ui/launcher.ts";

export function launcherItems(commands: readonly Command[], box: Toolbox, orgSwitched?: () => Promise<void>) {
  const vscode = box.env("TERM_PROGRAM") === "vscode";
  return commands
    .flatMap((c) => (c.menu && !(vscode && c.menu.group > 0) ? [{ c, m: c.menu }] : []))
    .sort((a, b) => a.m.order - b.m.order)
    .map(({ c, m }) => ({
      name: c.name,
      label: m.label,
      description: m.description,
      group: m.group,
      // 組織の切り替えが成功したら、知らせる（デバッグログの取得を、新しい組織に移すため: src/core/start.ts）
      run: async () => {
        const code = await c.run([], box);
        if (c.name === "switch-org" && code === 0) await orgSwitched?.();
        return code;
      },
    }));
}

export async function openLauncher(commands: readonly Command[], box: Toolbox, orgSwitched?: () => Promise<void>): Promise<number> {
  const pr = commands.find((c) => c.name === "pr");
  // 画面に出さず、入力も受けない箱（裏の判定用）
  const quiet: Toolbox = {
    ...box,
    output: { out: () => {}, err: () => {} },
    input: { readKey: async () => null, readLine: async () => null, readSecret: async () => null },
  };
  return runLauncher([], box, {
    items: launcherItems(commands, box, orgSwitched),
    folderName: basename(process.cwd()),
    color: process.stderr.isTTY === true && box.env("NO_COLOR") === undefined,
    tick: () => new Promise((resolve) => setTimeout(resolve, 5000).unref()),
    startPrStatus: pr ? () => pr.run(["--status"], quiet) : null,
  });
}
