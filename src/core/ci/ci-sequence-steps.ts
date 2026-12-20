/**
 * wf-sequence.yml から呼ぶ手順（sft ci sequence-branch・sequence-check・slack-sequence・sequence-comment）。
 * 入力は環境変数（利用者が決められる値は、シェルに直接埋め込まず、環境変数で受け取る: 雛形の決まり）。
 * 結果は GITHUB_OUTPUT に書く（なければ、画面に出す）。
 * sequence-branch は、対象が空でも、環境ブランチと、版・ワークフローを変える PR（REPOSITORY・PR_NUMBER で変更の一覧を読む。読めなければ素通りさせない）は、
 * 順序チェックを行う（skip=false。architecture.md 4.3 の R1）。
 * 終了コード: 0 = 成功／ 1 = sequence-check で決まりを破っている・判断できない、または必要な情報が読めない（slack-sequence は、常に 0）
 *
 * @packageDocumentation
 */

import { type PromoteDeps, runPromoteCheck } from "../daily/promote-check.ts";
import { EXIT } from "../shared/exit-codes.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { hasContent, toolingChange } from "./ci-check-branch.ts";
import { jst, postSlack, slackEscape } from "./ci-release-steps.ts";

function setOutput(box: Toolbox, name: string, value: string): void {
    const file = box.env("GITHUB_OUTPUT");
    const line = `${name}=${value}\n`;
    if (file) box.files.appendText(file, line);
    else box.output.out(line.trim());
}

/**
 * 「デプロイ対象ファイルを確認」: 順序チェックを飛ばしてよいか（skip）を決める。
 * 環境ブランチ（main の branches.txt のブランチ）から出された PR は、デプロイ対象がなくても、必ず確かめる。
 * main を取得できなければ、判定できない。素通りさせないよう skip=false で終える（このジョブは失敗にしない。順序チェックが、自分で失敗にする）
 */
export async function runSequenceBranch(box: Toolbox): Promise<number> {
    const head = box.env("HEAD_REF") ?? "";
    if (head === "") {
        box.output.err("[ERROR] HEAD_REF（PR の元のブランチ）が空です。");
        return EXIT.failure;
    }
    const fetched = await box.run("git", ["fetch", "origin", "main", "--depth=1", "-q"]).catch(() => null);
    if (fetched === null || fetched.code !== 0) {
        setOutput(box, "skip", "false");
        box.output.out(
            "::warning::main を取得できませんでした。環境ブランチかを判定できないため、順序チェックを実行します。",
        );
        return EXIT.ok;
    }
    const shown = await box.run("git", ["show", "FETCH_HEAD:sf-tools/config/branches.txt"]).catch(() => null);
    const envBranches = (shown?.code === 0 ? shown.stdout : "")
        .split("\n")
        .map((l) => l.trim()) // BOM・前後の空白があっても、環境ブランチと分かるように
        .filter((l) => l !== "" && !l.startsWith("#"));
    if (envBranches.includes(head)) {
        setOutput(box, "skip", "false");
        box.output.out(`環境ブランチ（${head}）からの PR のため、デプロイ対象がなくても、順序チェックを実行します。`);
        return EXIT.ok;
    }
    const deploy = `sf-tools/release/${head}/deploy-target.txt`;
    const remove = `sf-tools/release/${head}/remove-target.txt`;
    if (!hasContent(box, deploy) && !hasContent(box, remove)) {
        // 対象が空でも、sft の版（package.json・ロックファイル）やワークフローを変える PR は、前の段階の印を求める（R1。architecture.md 4.3）。
        // 変更の一覧を読めなければ、素通りさせない（skip=false）
        const tooling = await toolingChange(box);
        if (tooling.state !== "no") {
            setOutput(box, "skip", "false");
            box.output.out(
                `デプロイ対象はありませんが、${tooling.state === "yes" ? `${tooling.path} を変える` : "変更の一覧を読めない"} PR のため、順序チェックを実行します。`,
            );
            return EXIT.ok;
        }
        setOutput(box, "skip", "true");
        box.output.out(`デプロイ対象なし（${deploy} / ${remove} に内容なし）のためスキップします。`);
    } else {
        setOutput(box, "skip", "false");
    }
    return EXIT.ok;
}

/** promote-check の --json（最後の 1 行）から、破った規則と理由を読む。読めなければ空 */
export function readViolations(json: string): { rules: string[]; detail: string } {
    try {
        const j = JSON.parse(json) as { violations?: { rule: string; detail: string }[]; error?: string };
        const vs = j.violations ?? [];
        const detail = (vs.map((v) => v.detail).join(" ") || j.error || "").replace(/[\r\n]/g, " ");
        return { rules: vs.map((v) => v.rule), detail };
    } catch {
        return { rules: [], detail: "" };
    }
}

/** 「マージ順序を検証」: promote-check --only sequence を呼び、結果を出力（feature・detail・env_branch・out_of_order）に書く */
export async function runSequenceCheck(box: Toolbox, deps: PromoteDeps): Promise<number> {
    setOutput(box, "feature", box.env("FEATURE_REF") ?? "");
    const lines: string[] = [];
    const capture: Toolbox = { ...box, output: { out: (l) => lines.push(l), err: (l) => box.output.err(l) } };
    const code = await runPromoteCheck(
        ["--pr", box.env("PR_NUMBER") ?? "", "--only", "sequence", "--json"],
        capture,
        deps,
    );
    const json = lines[lines.length - 1] ?? "";
    box.output.out(`結果: ${json}`);
    const { rules, detail } = readViolations(json);
    setOutput(box, "detail", detail);
    if (rules.includes("R3")) setOutput(box, "env_branch", "true");
    if (code === 0) {
        setOutput(box, "out_of_order", "false");
        box.output.out(
            "::notice title=順序 OK::前の段階に出した、同じコミットです（または、確かめるものがありません）。",
        );
        return EXIT.ok;
    }
    if (rules.includes("R1")) setOutput(box, "out_of_order", "true");
    box.output.out(
        `::error title=一方通行の決まり::${detail === "" ? "判断できませんでした（ログを見てください）" : detail}`,
    );
    return EXIT.failure;
}

/** Slack に送る本文（順序未確認・環境ブランチからの PR） */
export function sequenceSlackText(input: {
    envBranch: boolean;
    feature: string;
    detail: string;
    title: string;
    number: string;
    url: string;
    base: string;
    now: Date;
}): string {
    const feature = slackEscape(input.feature);
    const base = slackEscape(input.base);
    const pr = `• PR: <${slackEscape(input.url)}|#${slackEscape(input.number)} ${slackEscape(input.title)}>\n• 対象: \`${feature}\` → \`${base}\`\n• 実行日時: ${jst(input.now)}`;
    if (input.envBranch) {
        return `:no_entry: *環境ブランチからの PR は許可されていません*\n• ブランチ \`${feature}\` は、環境ブランチです\n${pr}\n• この PR は却下し、feature ブランチから作り直してください`;
    }
    return `:no_entry: *一方通行の決まりにより、この PR はマージできません*\n• ${slackEscape(input.detail)}\n${pr}\n• 前の段階に、同じコミットを出してから、出し直してください`;
}

/**
 * 版上げの予行演習（sft project upgrade）の、マージしない PR か。順序の検査は失敗のまま（マージできない）にして、通知とコメントだけを出さない
 */
const isRehearsal = (branch: string | undefined): boolean => (branch ?? "").startsWith("system-rehearsal-");

/** 「Slack に順序未確認を通知」: 失敗しても、ステップは失敗にしない */
export async function runSlackSequence(box: Toolbox): Promise<number> {
    if (isRehearsal(box.env("FEATURE_RAW"))) return EXIT.ok;
    const text = sequenceSlackText({
        envBranch: box.env("ENV_BRANCH") === "true",
        feature: box.env("FEATURE_RAW") ?? "",
        detail: box.env("DETAIL_RAW") ?? "",
        title: box.env("PR_TITLE_RAW") ?? "",
        number: box.env("PR_NUMBER_RAW") ?? "",
        url: box.env("PR_URL_RAW") ?? "",
        base: box.env("BASE_RAW") ?? "",
        now: box.clock.now(),
    });
    await postSlack(box, box.env("SLACK_CHANNEL_ID") ?? "", box.env("SLACK_BOT_TOKEN") ?? "", text);
    return EXIT.ok;
}

/** PR の会話欄の投稿に入れる、sf-tools のものと分かる印（同じ印の投稿を探して、重ねて投稿しない） */
export const SEQUENCE_MARK = "<!-- sf-tools:sequence -->";

/** PR の会話欄に投稿する本文。何も投稿しない（既存もなく、問題もない）ときは null */
export function sequenceCommentBody(input: {
    envBranch: boolean;
    outOfOrder: boolean;
    hasExisting: boolean;
    feature: string;
    detail: string;
    base: string;
}): string | null {
    if (!input.outOfOrder && !input.envBranch && !input.hasExisting) return null;
    if (input.envBranch) {
        return [
            SEQUENCE_MARK,
            "## ⛔ 環境ブランチからの PR は、許可されていません",
            "",
            `\`${input.feature}\` は、環境ブランチ（\`branches.txt\` に記載のブランチ）です。\`${input.base}\` への PR は、feature ブランチから作成してください。`,
            "",
            "**この PR は却下し、feature ブランチから作り直してください。**（通常は、`sft pr` が示す順序で、PR を出します）",
        ].join("\n");
    }
    if (input.outOfOrder) {
        return [
            SEQUENCE_MARK,
            "## ⛔ 一方通行の決まりにより、この PR はマージできません",
            "",
            input.detail,
            "",
            "開発物は develop → staging → main の順に、同じコミットのまま上げます（staging で問題が出たら、開発環境で直して develop から出し直します）。",
            "**前の段階に、同じコミットを出してから、この PR を出し直してください。**（通常は、`sft pr` が示す順序で、PR を出します）。この PR をマージしても、組織へのリリース（wf-release）は止まります",
        ].join("\n");
    }
    return [
        SEQUENCE_MARK,
        "## ✅ マージ順序は、問題ありません",
        "",
        "前の段階に出した、同じコミットであることを確認しました。",
    ].join("\n");
}

/** 「順序の結果を PR に投稿」: 同じ PR では、既存のコメント（目印: sf-tools:sequence）を更新する */
export async function runSequenceComment(box: Toolbox): Promise<number> {
    if (isRehearsal(box.env("FEATURE"))) return EXIT.ok;
    const repo = box.env("REPOSITORY") ?? "";
    const number = box.env("PR_NUMBER") ?? "";
    const listed = await box.run("gh", [
        "api",
        "--paginate",
        `repos/${repo}/issues/${number}/comments?per_page=100`,
        "--jq",
        `.[] | select((.body // "") | contains("${SEQUENCE_MARK}")) | .id`,
    ]);
    if (listed.code !== 0) {
        box.output.err("[ERROR] PR のコメントの一覧を読めません。");
        return EXIT.failure;
    }
    const existing = listed.stdout
        .split("\n")
        .find((l) => l.trim() !== "")
        ?.trim();
    const body = sequenceCommentBody({
        envBranch: box.env("ENV_BRANCH") === "true",
        outOfOrder: box.env("OUT_OF_ORDER") === "true",
        hasExisting: existing !== undefined,
        feature: box.env("FEATURE") ?? "",
        detail: box.env("DETAIL") ?? "",
        base: box.env("BASE_REF") ?? "",
    });
    if (body === null) return EXIT.ok;
    const sent =
        existing === undefined
            ? await box.run("gh", [
                  "api",
                  "-X",
                  "POST",
                  `repos/${repo}/issues/${number}/comments`,
                  "-f",
                  `body=${body}`,
              ])
            : await box.run("gh", [
                  "api",
                  "-X",
                  "PATCH",
                  `repos/${repo}/issues/comments/${existing}`,
                  "-f",
                  `body=${body}`,
              ]);
    if (sent.code !== 0) {
        box.output.err("[ERROR] PR にコメントを投稿できません。");
        return EXIT.failure;
    }
    return EXIT.ok;
}
