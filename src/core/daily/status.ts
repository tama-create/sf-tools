/**
 * 画面（VS Code の拡張機能）に出す「いまの状況」を作る。読み取りのみ・通信しない。
 * ブランチ・変更の数は git status の出力から、接続先の組織は `.sf/config.json` の target-org から、デバッグログの状態は
 * `logs/apex/.status` から読む（どれも、呼ぶ側が読んで渡す。core は Node 専用の機能を使わない）。
 * 表示する値は cleanText で掃除する。組織の値は、呼ぶたびに今のフォルダのファイルから読み直す（古い保存の情報は使わない）
 *
 * @packageDocumentation
 */
import { apexlogState, cleanText, parseGitStatus, targetOrg } from "../shared/launcher-status.ts";

/** `sft status --json` の中身（形の版 1。項目の追加はよいが、意味の変更・削除はしない） */
export type Status = {
    v: 1;
    /** ブランチの名前。ブランチの上にいない（detached）ときは空 */
    branch: string;
    /** 接続先の組織（`.sf/config.json` の target-org）。なければ空 */
    org: string;
    /** 変更と、追跡していないファイルの数 */
    changes: number;
    /** デバッグログの取得の状態（`logs/apex/.status` の STATE）。なければ空 */
    logState: string;
    /** デバッグログの警告。なければ空 */
    logWarning: string;
};

/** 読んだ内容から、状況を作る。読めなかったものは null（空として扱う） */
export function buildStatus(input: { gitStatus: string; sfConfig: string | null; apexStatus: string | null }): Status {
    const git = parseGitStatus(input.gitStatus);
    const warning = /^WARNING=(.*)$/m.exec(input.apexStatus ?? "")?.[1] ?? "";
    return {
        v: 1,
        branch: cleanText(git.branch),
        org: targetOrg(input.sfConfig),
        changes: git.changes,
        logState: cleanText(apexlogState(input.apexStatus)),
        logWarning: cleanText(warning.replace(/\r$/, "")),
    };
}
