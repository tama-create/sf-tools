// sft（引数なし・force-* の中）: 組織に接続し、手元の準備（doctor）をして、ランチャーを開く（本体は src/core/start.ts）。
// デバッグログを自動で取るなら、ランチャーの裏（同じプロセスの中）で取り続け、閉じたら後始末する（src/core/log-session.ts）。
// 起動の前に、新しい版（sf-tools・Salesforce CLI）の知らせを 1 行ずつ出す（自動では更新しない。SFT_NO_UPDATE_CHECK=1 で省く）。
// サブコマンドの表の 1 行ではなく、入口（src/cli.ts）と sft job（クローンのあと）から呼ぶ
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { cliUpdateNotice } from "../core/cli-update-notice.ts";
import type { Command } from "../core/command.ts";
import { beginLog } from "../core/log-session.ts";
import { newVersionNotice } from "../core/new-version.ts";
import { runStart } from "../core/start.ts";
import type { Toolbox } from "../core/toolbox.ts";
import { realSessionDeps } from "../io/log-deps.ts";
import { readVersion } from "../io/package-version.ts";
import { loginPrompts } from "../ui/prompt.ts";
import { openLauncher } from "./launcher.ts";

export async function openStart(box: Toolbox, commands: readonly Command[]): Promise<number> {
  const doctor = commands.find((c) => c.name === "doctor");
  // 新しい版の知らせ（24 時間に 1 回まで npm に問い合わせる。失敗しても、黙って進む）
  // 2 つの知らせは、並べて確かめる（通信できない場所で、待ちを重ねない）
  const [notice, cliNotice] = await Promise.all([
    newVersionNotice(box, { current: readVersion(), stampFile: join(homedir(), ".sft-update-check") }).catch(() => null),
    cliUpdateNotice(box, join(homedir(), ".sft-cli-update-check")).catch(() => null),
  ]);
  if (notice !== null) box.output.err(`[INFO] ${notice}`);
  if (cliNotice !== null) box.output.err(`[INFO] ${cliNotice}`);
  return runStart(box, {
    folderName: basename(process.cwd()),
    prompts: loginPrompts(box.input),
    doctor: () => (doctor ? doctor.run([], box) : Promise.resolve(0)),
    launcher: (orgSwitched) =>
      openLauncher(commands, box, orgSwitched, async () => {
        // ランチャーの中の Start: 接続・VS Code・doctor をやり直す（ランチャーは開き直さない）。
        // ログインし直して組織が変わったら、組織の切り替えと同じく、デバッグログの取得を新しい組織に移す
        const code = await runStart(box, {
          folderName: basename(process.cwd()),
          prompts: loginPrompts(box.input),
          doctor: () => (doctor ? doctor.run([], box) : Promise.resolve(0)),
          launcher: () => Promise.resolve(0),
        });
        if (code === 0) await orgSwitched();
        return code;
      }),
    log: (org) => beginLog(box, realSessionDeps(box), org),
  });
}
