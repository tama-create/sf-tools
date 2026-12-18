/**
 * wf-validate.yml から呼ぶ手順（sft ci validate-stack・validate-release・validate-comment・validate-gate）。
 * 入力は環境変数（利用者が決められる値は、シェルに直接埋め込まず、環境変数で受け取る: 雛形の決まり）。
 * 実行のログは、VALIDATE_LOG（既定 /tmp/sf_result.txt）に溜め、PR のコメントに載せる。
 * validate-stack は、PR の先端のコミットを取得した作業ツリー（force-promote-check）の中で動かす（working-directory）。
 * 出力と終了コード: validate-stack は stack_exit、validate-release は exit_code を GITHUB_OUTPUT に書き、どちらもステップは 0。
 * validate-comment は、コメントを付けられなければ 1。validate-gate は EXIT_CODE の値で終わる（空・数字でなければ 1）
 *
 * @packageDocumentation
 */

import { type PromoteDeps, runPromoteCheck } from "../daily/promote-check.ts";
import { type ReleaseDeps, runRelease } from "../daily/release.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { maskSecrets } from "../shared/mask.ts";
import type { Toolbox } from "../shared/toolbox.ts";

const DEFAULT_LOG = "/tmp/sf_result.txt";
const MAX_LOG_CHARS = 3000;

const logPath = (box: Toolbox): string => box.env("VALIDATE_LOG") || DEFAULT_LOG;

function setOutput(box: Toolbox, name: string, value: string): void {
    const file = box.env("GITHUB_OUTPUT");
    const line = `${name}=${value}\n`;
    if (file) box.files.appendText(file, line);
    else box.output.out(line.trim());
}

/** 出力（画面・エラー）をログに溜める箱。溜めた行は、あとで画面にも出す */
function logging(box: Toolbox, lines: string[]): Toolbox {
    return { ...box, output: { out: (l) => lines.push(l), err: (l) => lines.push(l) } };
}

function flush(box: Toolbox, lines: string[]): void {
    if (lines.length === 0) return;
    box.files.appendText(logPath(box), `${lines.join("\n")}\n`);
    for (const l of lines) box.output.out(l);
}

/** 「一方通行の確認（積み重ね）」: promote-check --only stack。結果を、出力 stack_exit に残す。失敗でも、このステップは失敗にしない */
export async function runValidateStack(box: Toolbox, deps: PromoteDeps): Promise<number> {
    box.files.writeText(logPath(box), "");
    const lines: string[] = [];
    const code = await runPromoteCheck(
        ["--pr", box.env("PR_NUMBER") ?? "", "--only", "stack"],
        logging(box, lines),
        deps,
    );
    flush(box, lines);
    setOutput(box, "stack_exit", String(code));
    if (code !== 0) {
        box.output.out(
            "::error title=一方通行の決まり::積み重ねの確認（R2）で止めました。前に出した部品が、今回の一覧にありません（上のログ）。",
        );
    }
    return EXIT.ok;
}

/**
 * 「デプロイ検証（反映なし）」: 積み重ねの確認が 0 のときだけ、release --no-open を動かす。
 * 終了コードを出力 exit_code に残す（どちらが失敗しても、このステップは失敗にしない。validate-gate が判定する）
 */
export async function runValidateRelease(box: Toolbox, deps: ReleaseDeps): Promise<number> {
    const stack = (box.env("STACK_EXIT") ?? "").trim();
    let code: number;
    if (stack !== "0") {
        // 積み重ねの確認で止めた（または、結果が空）。デプロイ検証はせず、その終了コードを使う
        code = /^\d+$/.test(stack) ? Number(stack) : EXIT.failure;
    } else {
        const lines: string[] = [];
        code = await runRelease(["--no-open"], logging(box, lines), deps);
        flush(box, lines);
    }
    setOutput(box, "exit_code", String(code));
    return EXIT.ok;
}

/** 端末の色の指定（ANSI エスケープコード）を除く。残すと、PR のコメントや通知メールで化ける */
export function stripAnsi(text: string): string {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC（0x1b）で始まる、端末の色の指定を除くため
    return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/** PR に投稿する本文。exitCode が空 = 検証が実行されなかった（⚠️）、0 = ✅、それ以外 = ❌ */
export function validateCommentBody(input: {
    head: string;
    base: string;
    sha: string;
    exitCode: string;
    log: string;
}): string {
    const code = input.exitCode.trim();
    let icon: string;
    let result: string;
    if (code === "") {
        icon = "⚠️";
        result =
            "検証が実行されませんでした（sft release の終了コードを取得できません。前のステップの失敗、または取り消し・タイムアウト）";
    } else if (code === "0") {
        icon = "✅";
        result = "検証成功";
    } else {
        icon = "❌";
        result = `検証失敗（終了コード ${code}）`;
    }
    const log = maskSecrets(stripAnsi(input.log));
    const shown = log.length > MAX_LOG_CHARS ? `...(前半省略)...\n${log.slice(-MAX_LOG_CHARS)}` : log;
    // ログの中の ``` で囲みが閉じないように、ログより長い囲みにする
    const fence = "`".repeat(Math.max(3, ...(shown.match(/`+/g) ?? []).map((m) => m.length + 1)));
    return [
        `## ${icon} Salesforce 検証結果: ${result}`,
        "",
        "| 項目 | 値 |",
        "| --- | --- |",
        `| ブランチ | \`${input.head}\` → \`${input.base}\` |`,
        `| コミット | \`${input.sha}\` |`,
        "| 実行モード | 検証のみ（反映なし） |",
        "",
        "<details>",
        "<summary>実行ログ（クリックで展開）</summary>",
        "",
        fence,
        shown,
        fence,
        "",
        "</details>",
    ].join("\n");
}

/** 「検証結果を PR に投稿」: 毎回、新しいコメントを追加する。投稿に失敗したら、ステップを失敗にする */
export async function runValidateComment(box: Toolbox): Promise<number> {
    let log: string;
    try {
        log = box.files.readText(logPath(box));
    } catch {
        log = "（ログファイルが見つかりません）";
    }
    const body = validateCommentBody({
        head: box.env("HEAD_REF") ?? "",
        base: box.env("BASE_REF") ?? "",
        sha: box.env("HEAD_SHA") ?? "",
        exitCode: box.env("EXIT_CODE") ?? "",
        log,
    });
    const sent = await box.run("gh", [
        "api",
        "-X",
        "POST",
        `repos/${box.env("REPOSITORY") ?? ""}/issues/${box.env("PR_NUMBER") ?? ""}/comments`,
        "-f",
        `body=${body}`,
    ]);
    if (sent.code !== 0) {
        box.output.err("[ERROR] PR にコメントを投稿できません。");
        return EXIT.failure;
    }
    return EXIT.ok;
}

/** 「検証失敗時はマージをブロック」: 検証の終了コードで、ジョブを終える（0 以外・空（空は 1）なら失敗） */
export function runValidateGate(box: Toolbox): number {
    const raw = (box.env("EXIT_CODE") ?? "").trim();
    if (raw === "") return EXIT.failure;
    return /^\d+$/.test(raw) ? Number(raw) : EXIT.failure;
}
