// sft log auto on|off: sf-start のときにデバッグログを自動で取るか（このプロジェクトの答え）を変える。
// sf-log.sh auto（phases/log/status.sh 10 章の cmd_auto）の移し先。logs/apex/.consent だけを書く（組織には書き込まない）。
// 未了: シェル版の「別の環境が扱っていれば止める」判断（5.6）と、手元の状態のロックは取らない（書くのは .consent の 1 回だけ）
import { kvSet } from "./log-select.ts";
import { readOrgUser } from "./log-status.ts";
import { getTargetOrg } from "./org.ts";
import type { Toolbox } from "./toolbox.ts";

/** AI への送信の注意の文面の版（bin/sf-log.sh の CONSENT_VERSION と同じにする。変えたら、両方を上げる） */
export const CONSENT_VERSION = "1";
const CONSENT_F = "logs/apex/.consent";

export async function runLogAuto(args: readonly string[], box: Toolbox): Promise<number> {
  const [value, ...rest] = args;
  if (value !== "on" && value !== "off") {
    box.output.err("[ERROR] auto には on か off を指定してください。");
    return 1;
  }
  let orgArg = "";
  for (let i = 0; i < rest.length; i++) {
    const v = rest[i + 1] ?? "";
    if (rest[i] === "-o" && v !== "" && !v.startsWith("-")) {
      orgArg = v;
      i++;
    } else {
      box.output.err(`[ERROR] 不明なオプションです: ${rest[i]}`);
      return 1;
    }
  }
  const org = await getTargetOrg(box, orgArg);
  if (org === null) {
    box.output.err("[ERROR] 接続先の組織エイリアスを特定できません");
    return 1;
  }
  const user = await readOrgUser(box, org);
  if (typeof user === "string") {
    box.output.err(`[ERROR] ユーザーの情報を取得できません（${user}）`);
    return 1;
  }
  const now = box.clock
    .now()
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  box.files.makeDir("logs/apex");
  const before = box.files.exists(CONSENT_F) ? box.files.readText(CONSENT_F) : "";
  box.files.writeText(CONSENT_F, kvSet(before, { AUTO: value, ORG: org, ORG_ID: user.orgId, VERSION: CONSENT_VERSION, ANSWERED_AT: now }));
  box.output.out(
    value === "on"
      ? `[SUCCESS] このプロジェクトでは、sf-start のときにデバッグログを自動で取ります（組織: ${org}）。`
      : "[SUCCESS] このプロジェクトでは、sf-start のときにデバッグログを取りません（動いている取得は止めません。今止めるなら sf-log.sh stop）。",
  );
  return 0;
}
