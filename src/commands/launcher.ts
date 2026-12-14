/**
 * sft（引数なし・force-* の中）: ランチャーを開く（本体は src/ui/launcher.ts）。サブコマンドの表の 1 行ではなく、表から項目を作る側。
 * 項目: menu を持つコマンドを order の順に並べる。VS Code のターミナル（TERM_PROGRAM=vscode）では、切り替えの組（group 2）を出さない。
 * 裏の判定（sft pr --status）は、同じプロセスの中で、画面に何も出さず・入力を受けずに動かす（別のプロセスを起こさない: 6.3）
 *
 * @packageDocumentation
 */
import { basename } from "node:path";
import type { Command } from "../core/shared/command.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { runLauncher } from "../ui/launcher.ts";

/** ランチャーの項目を、menu を持つコマンドから order の順に作る（VS Code のターミナルでは、切り替えの組を出さない） */
export function launcherItems(commands: readonly Command[], box: Toolbox, orgSwitched?: () => Promise<void>) {
    const vscode = box.env("TERM_PROGRAM") === "vscode";
    return commands
        .flatMap((c) => (c.menu && !(vscode && c.menu.group >= 2) ? [{ c, m: c.menu }] : []))
        .sort((a, b) => a.m.order - b.m.order)
        .map(({ c, m }) => ({
            name: c.name,
            label: m.label,
            description: m.description,
            group: m.group,
            confirm: m.confirm === true,
            // 組織の切り替えが成功したら、知らせる（デバッグログの取得を、新しい組織に移すため: src/core/daily/start.ts）
            run: async () => {
                const code = await c.run([], box);
                if (c.name === "switch-org" && code === 0) await orgSwitched?.();
                return code;
            },
        }));
}

/**
 * 項目 Start（組織の接続の確認・VS Code・doctor をやり直す。ランチャーは開き直さない）を、組織の切り替えの前（group 2 の先頭）に入れる。
 * VS Code のターミナルでは、切り替えの組（group 2）と同じく出さない
 */
export function withStartItem<T extends { name: string; group: number }>(
    items: T[],
    box: Toolbox,
    startAgain: (() => Promise<number>) | undefined,
    make: (run: () => Promise<number>) => T,
): T[] {
    if (!startAgain || box.env("TERM_PROGRAM") === "vscode") return items;
    const at = items.findIndex((i) => i.group >= 2);
    const start = make(startAgain);
    return at < 0 ? [...items, start] : [...items.slice(0, at), start, ...items.slice(at)];
}

/** 画面に出さず、入力も受けない箱（裏の判定用） */
function quietBox(box: Toolbox): Toolbox {
    return {
        ...box,
        output: { out: () => {}, err: () => {} },
        input: { readKey: async () => null, readLine: async () => null, readSecret: async () => null },
    };
}

/** 起動と同時に始めた裏の判定（完了を待つ promise と、完了したかの確認） */
export type EarlyCheck = { promise: Promise<unknown>; done: () => boolean };

/**
 * ランチャーを開く前（組織への接続・doctor のあいだ）に、Branch の判定（sft pr --status）を始める。
 * メニューが出るときには、判定が終わっているか、終わりかけにするため（Windows は 1 回に十数秒かかる）。sft pr がなければ null
 */
export function startEarlyCheck(commands: readonly Command[], box: Toolbox): EarlyCheck | null {
    const pr = commands.find((c) => c.name === "pr");
    if (!pr) return null;
    let finished = false;
    const promise = pr
        .run(["--status"], quietBox(box))
        .catch(() => undefined)
        .finally(() => {
            finished = true;
        });
    return { promise, done: () => finished };
}

/** ランチャーを開く。裏の判定は、同じプロセスの中で、画面に何も出さずに動かす */
export async function openLauncher(
    commands: readonly Command[],
    box: Toolbox,
    orgSwitched?: () => Promise<void>,
    startAgain?: () => Promise<number>,
    early?: EarlyCheck | null,
): Promise<number> {
    const pr = commands.find((c) => c.name === "pr");
    const quiet = quietBox(box);
    return runLauncher([], box, {
        items: withStartItem(launcherItems(commands, box, orgSwitched), box, startAgain, (run) => ({
            name: "start",
            label: "Start",
            description: "組織の接続・VS Code・手元の準備をやり直す",
            group: 2,
            confirm: true,
            run,
        })),
        folderName: basename(process.cwd()),
        // 誤って押したときのため、動かす前に確かめる（環境変数 SFT_LAUNCHER_CONFIRM=off で聞かない）
        confirmBeforeRun: box.env("SFT_LAUNCHER_CONFIRM") !== "off",
        color: process.stderr.isTTY === true && box.env("NO_COLOR") === undefined,
        checkTimeout: () => new Promise((resolve) => setTimeout(resolve, 90000).unref()),
        tick: () => new Promise((resolve) => setTimeout(resolve, 5000).unref()),
        startPrStatus: pr ? () => pr.run(["--status"], quiet) : null,
        earlyCheck: early ?? undefined,
        // 端末のときだけ、メニューを描き直すとき、カーソルを戻して同じ場所に描く（TERM=dumb は、制御の文字を解釈しない）
        screen:
            process.stderr.isTTY === true && process.stdin.isTTY === true && box.env("TERM") !== "dumb"
                ? {
                      columns: () => process.stderr.columns ?? 0,
                      rows: () => process.stderr.rows ?? 0,
                      raw: (text) => {
                          process.stderr.write(text);
                      },
                  }
                : undefined,
    });
}
