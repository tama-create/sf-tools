/**
 * sft（引数なし・force-* の中）: 組織に接続し、手元の準備（doctor）をして、ランチャーを開く（本体は src/core/daily/start.ts）。
 * 手元の準備のうち時間のかかる分（sf・Java の確認・LWC の部品）は、ランチャーの裏で動かし、メニューを先に出す。
 * デバッグログを自動で取るなら、ランチャーの裏（同じプロセスの中）で取り続け、閉じたら後始末する（src/core/log/log-session.ts）。
 * 後始末の前にその旨を出し、すべて済んでから「終了しました」と出す。
 * 起動の前に、新しい版（SF-TOOLS・Salesforce CLI）の知らせを 1 行ずつ出す（知らせるだけ。SFT_NO_UPDATE_CHECK=1 で省く）。
 * パソコンに入れた sft が、プロジェクトに固定した版より古ければ、固定した版にそろえる（聞かない。src/core/shared/self-update.ts）。
 * サブコマンドの表の 1 行ではなく、入口（src/cli.ts）と sft job（クローンのあと）から呼ぶ
 *
 * @packageDocumentation
 */
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createBackground } from "../core/daily/background.ts";
import { runStart } from "../core/daily/start.ts";
import { beginLog } from "../core/log/log-session.ts";
import { runDoctorQuick, runDoctorSlow } from "../core/project/doctor.ts";
import { cliUpdateNotice } from "../core/shared/cli-update-notice.ts";
import type { Command } from "../core/shared/command.ts";
import { newVersionNotice } from "../core/shared/new-version.ts";
import { matchGlobalSft } from "../core/shared/self-update.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { realDoctorDeps } from "../io/doctor-deps.ts";
import { realSessionDeps } from "../io/log-deps.ts";
import { readVersion } from "../io/package-version.ts";
import { realSelfUpdateDeps } from "../io/self-update-deps.ts";
import { loginPrompts } from "../ui/prompt.ts";
import { openLauncher, startEarlyCheck } from "./launcher.ts";

/** 知らせを待つ上限（これを超えたら、先に進む） */
const NOTICE_WAIT_MS = 2_000;

/** sft（引数なし）の起動。新しい版の知らせを出し、組織に接続して、手元の準備をし、ランチャーを開く。終了コードを返す */
export async function openStart(box: Toolbox, commands: readonly Command[]): Promise<number> {
    const doctor = commands.find((c) => c.name === "doctor");
    // 新しい版の知らせ（24 時間に 1 回まで npm に問い合わせる。失敗しても、黙って進む）
    // 2 つの知らせは、並べて確かめる。起動は待たせない: NOTICE_WAIT_MS で間に合わなければ、この回は知らせず先に進む。
    // 問い合わせは、起動の間も続けて記録を残す（次の回に知らせる）。終わるときに残っていれば止める（遅い通信で、終了を遅らせない）
    const abort = new AbortController();
    const lookup = Promise.all([
        newVersionNotice(box, {
            current: readVersion(),
            stampFile: join(homedir(), ".sft-update-check"),
            signal: abort.signal,
        }).catch(() => null),
        cliUpdateNotice(box, join(homedir(), ".sft-cli-update-check"), abort.signal).catch(() => null),
    ]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([
        lookup,
        new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), NOTICE_WAIT_MS);
        }),
    ]);
    clearTimeout(timer);
    if (waited?.[0]) box.output.err(`[INFO] ${waited[0]}`);
    if (waited?.[1]) box.output.err(`[INFO] ${waited[1]}`);
    try {
        // この版は、管理者がプロジェクトに固定した版。パソコンの sft も、ここにそろえる
        await matchGlobalSft(box, realSelfUpdateDeps(box), readVersion());
        return await startMain(box, commands, doctor);
    } finally {
        abort.abort();
    }
}

/** 起動の本体（接続・doctor・ランチャー） */
async function startMain(box: Toolbox, commands: readonly Command[], doctor: Command | undefined): Promise<number> {
    // Branch の判定は、組織への接続・doctor より先に始める（メニューが出るときに、終わっているか、終わりかけにする）
    const early = startEarlyCheck(commands, box);
    const background = createBackground(box);
    let opened = false;
    const code = await runStart(box, {
        folderName: basename(process.cwd()),
        prompts: loginPrompts(box.input),
        doctor: async () => {
            const quick = await runDoctorQuick(box, realDoctorDeps(box));
            if (quick !== 0) return quick;
            box.output.err("[INFO] 残りの準備（sf・Java の確認・LWC の部品）は、裏で続けます。");
            background.start((quiet) => runDoctorSlow(quiet, realDoctorDeps(quiet)));
            return 0;
        },
        launcher: (orgSwitched) => {
            opened = true;
            return openLauncher(
                commands,
                box,
                orgSwitched,
                async () => {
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
                },
                early,
                background,
            );
        },
        log: (org) => beginLog(box, realSessionDeps(box), org),
    });
    // ランチャーを閉じたときに準備が残っていれば、終わらせてから抜ける（npm install を途中で切らない）
    if (!background.done()) box.output.err("[INFO] 手元の準備の終わりを待っています...");
    await background.wait();
    for (const l of background.take()) box.output.err(l);
    // ランチャーを閉じたあとの後始末・準備がすべて済んでから、終わりを知らせる
    if (opened) box.output.err("終了しました");
    return code;
}
