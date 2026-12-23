/**
 * 画面（VS Code の拡張機能）に出す「いまの状況」を作る。読み取りのみ・通信しない。
 * ブランチ・変更の数は git status の出力から、接続先の組織は `.sf/config.json` の target-org から、デバッグログの状態は
 * `logs/apex/.status` から読む（どれも、呼ぶ側が読んで渡す。core は Node 専用の機能を使わない）。
 * 表示する値は、cleanText で掃除するか、決まった形かを確かめる。組織の値は、呼ぶたびに今のフォルダのファイルから読み直す（古い保存の情報は使わない）
 * ランチャーの見出しと同じ内容（ログの詳細・ブランチの段階の行）は、shared/launcher-status.ts の statusLines で作る（色なし）。
 * 段階の行は、sf-tools/logs/next-status.txt（sft pr --status が書く判定の結果）から読むだけ。判定そのものは、ここでは動かさない（通信しない）
 *
 * @packageDocumentation
 */
import {
    apexlogState,
    apexlogSummary,
    cleanText,
    makePaint,
    parseGitStatus,
    parsePrevStatus,
    type Stage,
    statusLines,
    targetOrg,
} from "../shared/launcher-status.ts";

/** `sft status --json` の中身（形の版 1。項目の追加はよいが、意味の変更・削除はしない） */
export type Status = {
    v: 1;
    /** 動いている SF-TOOLS の版（1.4.8 の形） */
    version: string;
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
    /** デバッグログの詳細（ランチャーの「Log:」と同じ。例: 取得中 (20:37/13本・最後の取得 18:38)）。なければ空 */
    logText: string;
    /** ブランチの段階の行（ランチャーの「Branch:」と同じ。例: Branch: ✓ develop ⇒ ▸ staging (次のPR) ⇒ × main）。環境ブランチの上などでは、その注意。なければ空 */
    branchLine: string;
    /** 次の PR 先の判定（sft pr --status）を動かす必要があるか（使える結果がない・前回の結果を出している） */
    wantCheck: boolean;
    /** リリースの段階（1 段階 1 行の縦の並び。VS Code の画面だけが使う。端末のランチャーは branchLine の 1 行）。並びを出せないときは空で、branchLine に理由がある */
    stages: Stage[];
    /** 段階の並びの注記（例: （更新中…））。なければ空 */
    stageNote: string;
};

/** buildStatus に渡す、読んだ内容（next-status 以降は、省略できる。省略すると、段階の行は出さない） */
export type StatusSource = {
    /** 動いている SF-TOOLS の版 */
    version: string;
    gitStatus: string;
    sfConfig: string | null;
    apexStatus: string | null;
    /** sf-tools/logs/next-status.txt の中身 */
    nextStatus?: string | null;
    /** 今の対象のファイル（作業ツリー）が両方とも空か。比べられないときは null */
    targetsEmpty?: boolean | null;
    /** 対象のファイルに、コミット前の変更があるか */
    uncommitted?: boolean;
    /** 環境ブランチ（branches.txt の行） */
    envBranches?: readonly string[];
    /** 今の時刻（ミリ秒）。前回の結果を使ってよいか（1 日以内）の判断に使う */
    nowMs?: number;
    /** 判定を動かしたあとに読み直すとき: まだ使える結果がなければ「確かめています」でなく、理由を出す */
    afterCheck?: boolean;
};

/** 読んだ内容から、状況を作る。読めなかったものは null（空として扱う） */
export function buildStatus(input: StatusSource): Status {
    const git = parseGitStatus(input.gitStatus);
    const warning = /^WARNING=(.*)$/m.exec(input.apexStatus ?? "")?.[1] ?? "";
    const plain = makePaint(false);
    const org = targetOrg(input.sfConfig);
    // 段階の行は、ランチャーと同じ部品で作る。まず、判定が要るかを調べ（checking なし）、要るときだけ、「確かめています」の行にする
    // （判定が要らないとき・使える結果があるときに、「更新中」と出さないため）。判定のあとの読み直し（afterCheck）で、
    // まだ使える結果がなければ、「確かめています」でなく、理由を出す
    const base: Parameters<typeof statusLines>[0] = {
        git,
        org,
        apexlog: input.apexStatus,
        nextStatus: input.nextStatus ?? null,
        prev: parsePrevStatus(input.nextStatus ?? null, git.branch, input.nowMs ?? 0),
        targetsEmpty: input.targetsEmpty ?? null,
        uncommitted: input.uncommitted ?? false,
        envBranches: input.envBranches ?? [],
        checking: false,
    };
    const first = statusLines(base, plain);
    const lines = !first.wantCheck
        ? first
        : input.afterCheck
          ? statusLines({ ...base, error: "判定の結果を取れませんでした" }, plain)
          : statusLines({ ...base, checking: true }, plain);
    return {
        v: 1,
        version: cleanText(input.version),
        branch: cleanText(git.branch),
        org: targetOrg(input.sfConfig),
        changes: git.changes,
        logState: cleanText(apexlogState(input.apexStatus)),
        logWarning: cleanText(warning.replace(/\r$/, "")),
        logText: apexlogSummary(input.apexStatus, plain).text,
        branchLine: input.nextStatus === undefined ? "" : lines.branchLine,
        wantCheck: input.nextStatus === undefined ? false : first.wantCheck,
        stages: input.nextStatus === undefined ? [] : lines.stages,
        stageNote: input.nextStatus === undefined ? "" : lines.stageNote,
    };
}
