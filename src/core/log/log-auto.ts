/**
 * sft log auto on|off: sf-start のときにデバッグログを自動で取るか（このプロジェクトの答え）を変える。
 * sf-log.sh auto（phases/log/status.sh 10 章の cmd_auto）の移し先。logs/apex/.consent だけを書く（組織には書き込まない）。
 * 別の環境（シェル版の sf-log.sh など）が、このプロジェクトのログを扱っていれば止める（5.6。シェル版と同じ）。.consent は、手元の状態のロックの中で書く
 *
 * @packageDocumentation
 */

import { getTargetOrg } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { type LogPullDeps, read, stateSet } from "./log-pull.ts";
import { otherRuntime, readOrgUser, runtimeLabel } from "./log-status.ts";

/** AI への送信の注意の文面の版（bin/sf-log.sh の CONSENT_VERSION と同じにする。変えたら、両方を上げる） */
export const CONSENT_VERSION = "1";
const CONSENT_F = "logs/apex/.consent";

/** sft log auto on|off の本体。このプロジェクトの、自動の取り始めの答えを書く。終了コードを返す */
export async function runLogAuto(
    args: readonly string[],
    box: Toolbox,
    deps: Pick<LogPullDeps, "lock">,
): Promise<number> {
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
    const other = otherRuntime(
        read(box, "logs/apex/.collector"),
        read(box, "logs/apex/.claim"),
        Math.floor(box.clock.now().getTime() / 1000),
    );
    if (other !== null) {
        box.output.err(`[ERROR] 別の環境（${runtimeLabel(other.rt)}）で、デバッグログを取っています。`);
        return 1;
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
    if (
        !(await stateSet({ box, deps }, CONSENT_F, {
            AUTO: value,
            ORG: org,
            ORG_ID: user.orgId,
            VERSION: CONSENT_VERSION,
            ANSWERED_AT: now,
        }))
    ) {
        box.output.err("[ERROR] 答えを書けませんでした。");
        return 1;
    }
    box.output.out(
        value === "on"
            ? `[SUCCESS] このプロジェクトでは、ランチャーを開くときにデバッグログを自動で取ります（組織: ${org}）。`
            : "[SUCCESS] このプロジェクトでは、ランチャーを開くときにデバッグログを取りません（動いている取得は止めません。今止めるなら sft log stop）。",
    );
    return 0;
}
