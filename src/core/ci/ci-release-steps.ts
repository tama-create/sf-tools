/**
 * wf-release.yml から呼ぶ手順（sft ci release-info・release-run・release-mark・slack-release）。
 * release-mark は、MARK_ONLY=true のとき、組織へは出さずに印だけを付ける（版・ワークフローの PR。呼ぶ前に R0〜R3 を確かめること）。
 * 入力は、環境変数（利用者が決められる値は、シェルに直接埋め込まず、環境変数で受け取る: 雛形の決まり）。
 * 終了コード: 0 = 成功／ 1 = 失敗（release-mark は、印を付けられなかったとき。やり直しは「Re-run jobs」）
 *
 * @packageDocumentation
 */

import { type ReleaseDeps, runRelease } from "../daily/release.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { maskSecrets } from "../shared/mask.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** リリース先（マージ先のブランチから決める）。main → prod・staging → staging・それ以外 → develop */
export function releaseTarget(base: string): { label: string; alias: string } {
    if (base === "main") return { label: "🚀 main の組織 (prod)", alias: "prod" };
    if (base === "staging") return { label: "🧪 staging の組織 (staging)", alias: "staging" };
    return { label: "🔧 develop の組織 (develop)", alias: "develop" };
}

/** 日本時間の日時（yyyy-MM-dd HH:mm:ss JST。seconds=false なら秒なし） */
export function jst(date: Date, seconds = true): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
    }).formatToParts(date);
    const p = (type: string): string => parts.find((x) => x.type === type)?.value ?? "";
    const day = `${p("year")}-${p("month")}-${p("day")} ${p("hour")}:${p("minute")}`;
    return `${seconds ? `${day}:${p("second")}` : day} JST`;
}

/** 「リリース先を確認」: 注記と、実行の要約（GITHUB_STEP_SUMMARY）を出す */
export function runReleaseInfo(box: Toolbox): number {
    const base = box.env("BASE_REF") ?? "";
    const title = box.env("PR_TITLE_RAW") ?? "";
    const number = box.env("PR_NUMBER_RAW") ?? "";
    const { label } = releaseTarget(base);
    box.output.out(`::notice title=リリース先::${label} | ブランチ: ${base}`);
    const summary = box.env("GITHUB_STEP_SUMMARY");
    if (summary) {
        const rows = [
            "## 🎯 Salesforce Release",
            "",
            "| 項目 | 値 |",
            "|------|-----|",
            `| リリース先 | ${label} |`,
            `| ブランチ | \`${base}\` |`,
        ];
        // PR のタイトルは利用者が決められる。Markdown・HTML として解釈させない（外の画像を読み込ませない）
        if (number !== "")
            rows.push(`| PR | #${number} ${title.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>!|]/g, "\\$&")} |`);
        rows.push(`| 実行日時 | ${jst(box.clock.now())} |`);
        box.files.appendText(summary, `${rows.join("\n")}\n`);
    }
    return EXIT.ok;
}

/** 「Salesforce にリリースを実行」: branch_name.txt にソースブランチを書いて、release --release --no-open --target <別名> を動かす */
export async function runReleaseRun(box: Toolbox, deps: ReleaseDeps): Promise<number> {
    const source = box.env("SOURCE_BRANCH") ?? "";
    if (source === "") {
        box.output.err("[ERROR] SOURCE_BRANCH（PR の元のブランチ）が空です。");
        return EXIT.failure;
    }
    const { alias } = releaseTarget(box.env("BASE_REF") ?? "");
    box.files.makeDir("sf-tools/release");
    box.files.writeText("sf-tools/release/branch_name.txt", `${source}\n`);
    return runRelease(["--release", "--no-open", "--target", alias], box, deps);
}

/**
 * 「リリースの印を付ける」: PR の先端のコミットに、commit status（context sf-tools/released-<段階>）を付ける。
 * 次の段階の一方通行の確認（R1）が、この印を見る（doc/design/one-way-promotion-design.md 2.1）。付けられなければ 3 回まで試し、だめなら失敗にする。
 *   - 通常: リリースが成功したあとに呼ぶ。失敗は、組織には出ているが印がない状態（次の段階が R1 で止まる側に倒れる）。やり直しは「Re-run jobs」
 *   - MARK_ONLY=true: デプロイ対象がなく、版・ワークフローだけを変える PR。組織へは何も出していない。呼ぶ前に、wf-release が R0〜R3 を確かめる
 *     （確かめずに付けると、前の段階を通っていない PR に、印を与えてしまう）
 */
export async function runReleaseMark(box: Toolbox): Promise<number> {
    const repo = box.env("REPOSITORY") ?? "";
    const sha = box.env("HEAD_SHA") ?? "";
    const base = box.env("BASE_REF") ?? "";
    const pr = box.env("PR_NUMBER") ?? "";
    const runId = box.env("RUN_ID") ?? "";
    if (repo === "" || sha === "" || base === "" || runId === "") {
        box.output.err("[ERROR] REPOSITORY・HEAD_SHA・BASE_REF・RUN_ID のどれかが空です。");
        return EXIT.failure;
    }
    const runUrl = `https://github.com/${repo}/actions/runs/${runId}`;
    // MARK_ONLY=true: デプロイ対象がない版・ワークフローの PR。組織へは出していないが、次の段階が R1 で止まらないよう、印だけ付ける
    const desc =
        box.env("MARK_ONLY") === "true"
            ? `PR #${pr} を ${base} に取り込みました（組織へのリリースはありません: 版・ワークフローの PR。${jst(box.clock.now(), false)}）`
            : `PR #${pr} を ${base} の組織にリリースしました（${jst(box.clock.now(), false)}）`;
    for (let i = 1; i <= 3; i++) {
        const r = await box
            .run("gh", [
                "api",
                "-X",
                "POST",
                `repos/${repo}/statuses/${sha}`,
                "-f",
                "state=success",
                "-f",
                `context=sf-tools/released-${base}`,
                "-f",
                `target_url=${runUrl}`,
                "-f",
                `description=${desc}`,
            ])
            .catch(() => null);
        if (r !== null && r.code === 0) {
            box.output.out(
                `::notice title=リリースの印::${sha.slice(0, 7)} に sf-tools/released-${base} を付けました。`,
            );
            return EXIT.ok;
        }
        await box.clock.sleep(i * 5000);
    }
    box.output.out(
        `::error title=リリースの印を付けられません::${box.env("MARK_ONLY") === "true" ? "（組織へのリリースはありません）" : "組織へのリリースは成功しましたが、"}${sha.slice(0, 7)} に sf-tools/released-${base} を付けられませんでした。この実行を「Re-run jobs」でやり直してください。`,
    );
    return EXIT.failure;
}

/** Slack に送る文字として安全にする（制御文字の除去・Slack の特殊文字 & < > の置き換え。" と \ は、JSON にするときに処理される） */
export function slackEscape(text: string): string {
    const visible = [...text].filter((c) => c.charCodeAt(0) >= 0x20).join("");
    return visible.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Slack に送る本文（リリースの結果）。jobStatus は success か、それ以外。promoteOutcome が failure なら、一方通行の確認で止めた */
export function releaseSlackText(input: {
    base: string;
    title: string;
    number: string;
    repo: string;
    runId: string;
    jobStatus: string;
    promoteOutcome: string;
    now: Date;
}): string {
    const { label } = releaseTarget(input.base);
    let icon: string;
    let status: string;
    if (input.jobStatus === "success") {
        icon = ":white_check_mark:";
        status = "リリース成功";
    } else if (input.promoteOutcome === "failure") {
        icon = ":no_entry:";
        status =
            "リリースを止めました（一方通行の決まり: 前の段階に出していない・積み重ねの抜け・環境ブランチなど。組織は変わっていません）";
    } else {
        icon = ":x:";
        status = "リリース失敗";
    }
    const pr = input.number === "" ? "" : `\n• PR: #${slackEscape(input.number)} ${slackEscape(input.title)}`;
    const runUrl = `https://github.com/${input.repo}/actions/runs/${input.runId}`;
    return `${icon} *Salesforce Release ${status}*\n• リリース先: ${label}\n• ブランチ: \`${slackEscape(input.base)}\`${pr}\n• 実行日時: ${jst(input.now)}\n• <${runUrl}|Actions ログを見る>`;
}

/**
 * Slack の chat.postMessage に送る。送信の失敗は ::warning を出すだけ（呼ぶ側のステップは、失敗にしない）。
 * 応答の ok が true でなければ、失敗とみなす（Token の誤り・Bot がチャンネルにいないなど）。text は、slackEscape 済みの値で組む。
 * PR のタイトルなど利用者が書いた文字が入るため、送る直前に本文全体を伏せ字（mask.ts）に通す
 */
export async function postSlack(box: Toolbox, channel: string, token: string, text: string): Promise<void> {
    const payload = JSON.stringify({ channel: slackEscape(channel), text: maskSecrets(text) });
    const r = await box
        // トークンは、引数（ほかのプロセスから見える）でなく、設定として標準入力で渡す
        .run(
            "curl",
            [
                "-sS",
                "-X",
                "POST",
                "https://slack.com/api/chat.postMessage",
                "-K",
                "-",
                "-H",
                "Content-Type: application/json",
                "-d",
                payload,
            ],
            { input: `header = "Authorization: Bearer ${token.replace(/["\\\r\n]/g, "")}"\n` }, // 設定の書式を壊す文字は除く
        )
        .catch(() => null);
    const response = r?.stdout ?? "";
    box.output.out(`Slack の応答: ${response}`);
    let ok = false;
    try {
        ok = (JSON.parse(response) as { ok?: unknown }).ok === true;
    } catch {
        ok = false;
    }
    if (!ok) {
        box.output.out(
            "::warning title=Slack 通知の失敗::Slack への通知が、失敗しました（応答の ok が true ではありません）。Secret SLACK_BOT_TOKEN・Variable SLACK_CHANNEL_ID を確認してください。",
        );
    }
}

/**
 * 「Slack に結果を通知」: 送信の失敗は ::warning を出すだけで、このステップは失敗にしない（リリースの成否を、通知の失敗で変えないため）。
 * 応答の ok が true でなければ、失敗とみなす（Token の誤り・Bot がチャンネルにいないなど）
 */
export async function runSlackRelease(box: Toolbox): Promise<number> {
    const token = box.env("SLACK_BOT_TOKEN") ?? "";
    const channel = box.env("SLACK_CHANNEL_ID") ?? "";
    const text = releaseSlackText({
        base: box.env("BASE_REF") ?? "",
        title: box.env("PR_TITLE_RAW") ?? "",
        number: box.env("PR_NUMBER_RAW") ?? "",
        repo: box.env("REPOSITORY") ?? "",
        runId: box.env("RUN_ID") ?? "",
        jobStatus: box.env("JOB_STATUS") ?? "",
        promoteOutcome: box.env("PROMOTE_OUTCOME") ?? "",
        now: box.clock.now(),
    });
    await postSlack(box, channel, token, text);
    return EXIT.ok;
}
