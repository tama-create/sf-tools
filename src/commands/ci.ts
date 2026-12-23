/**
 * sft ci <手順>: GitHub Actions のワークフローから呼ぶ手順（doc/design/architecture.md 4.6）。
 * yml の中の処理は、ここにまとめる。引数と終了コードは、版をまたいで変えない（4.7）
 *
 * @packageDocumentation
 */

import { runCheckBranch } from "../core/ci/ci-check-branch.ts";
import { runLogin, runSelectOrg } from "../core/ci/ci-login-steps.ts";
import { runReleaseInfo, runReleaseMark, runReleaseRun, runSlackRelease } from "../core/ci/ci-release-steps.ts";
import {
    runSequenceBranch,
    runSequenceCheck,
    runSequenceComment,
    runSlackSequence,
} from "../core/ci/ci-sequence-steps.ts";
import {
    runValidateComment,
    runValidateGate,
    runValidateRelease,
    runValidateStack,
} from "../core/ci/ci-validate-steps.ts";
import { runPromoteCheck } from "../core/daily/promote-check.ts";
import type { ReleaseDeps } from "../core/daily/release.ts";
import type { Command } from "../core/shared/command.ts";
import { EXIT } from "../core/shared/exit-codes.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { realKeyFileDeps } from "../io/key-file.ts";
import { realPromoteDeps } from "../io/promote-deps.ts";
import { askYesNo } from "../ui/confirm.ts";

const releaseDeps = (box: Toolbox): ReleaseDeps => ({
    loadCapability: () => loadCapabilityTable(box.env),
    confirm: (q) => askYesNo(box.input, q),
});

const STEPS = [
    "promote-check",
    "validate-stack",
    "validate-release",
    "validate-comment",
    "validate-gate",
    "select-org",
    "login",
    "check-branch",
    "release-info",
    "release-run",
    "release-mark",
    "slack-release",
    "sequence-branch",
    "sequence-check",
    "slack-sequence",
    "sequence-comment",
] as const;

/** sft ci のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const ciCommand: Command = {
    name: "ci",
    summary: "GitHub Actions から呼ぶ手順（promote-check など）",
    options: [
        { flag: "release-info", summary: "wf-release のリリース先の確認（BASE_REF・PR_TITLE_RAW・PR_NUMBER_RAW）" },
        { flag: "release-run", summary: "wf-release のリリース実行（SOURCE_BRANCH・BASE_REF）" },
        {
            flag: "release-mark",
            summary:
                "リリースの印（commit status）を付ける（REPOSITORY・HEAD_SHA・BASE_REF・PR_NUMBER・RUN_ID。MARK_ONLY=true は印だけ付ける: 呼ぶ前に R0〜R3 を確かめること）",
        },
        { flag: "slack-release", summary: "Slack にリリースの結果を通知する（失敗しても、ステップは失敗にしない）" },
        {
            flag: "sequence-branch",
            summary:
                "wf-sequence の対象ファイル確認（HEAD_REF・GITHUB_OUTPUT。環境ブランチと、版・ワークフローを変える PR（REPOSITORY・PR_NUMBER）は必ず確かめる）",
        },
        {
            flag: "sequence-check",
            summary:
                "wf-sequence のマージ順序の検証（PR_NUMBER・FEATURE_REF。出力 feature・detail・env_branch・out_of_order）",
        },
        { flag: "slack-sequence", summary: "Slack に順序未確認を通知する（失敗しても、ステップは失敗にしない）" },
        { flag: "sequence-comment", summary: "順序の結果を PR の会話欄に投稿・更新する（REPOSITORY・PR_NUMBER ほか）" },
        {
            flag: "validate-stack",
            summary: "wf-validate の積み重ねの確認（PR_NUMBER。force-promote-check の中で。出力 stack_exit）",
        },
        {
            flag: "validate-release",
            summary: "wf-validate のデプロイ検証（STACK_EXIT が 0 のときだけ。出力 exit_code）",
        },
        {
            flag: "validate-comment",
            summary: "検証結果を PR にコメントする（EXIT_CODE・HEAD_REF・BASE_REF・HEAD_SHA・REPOSITORY・PR_NUMBER）",
        },
        {
            flag: "validate-gate",
            summary: "検証の終了コード（EXIT_CODE。空は 1）を、そのまま自分の終了コードにして、ジョブを終える",
        },
        {
            flag: "select-org",
            summary:
                "接続先の組織を選ぶ（BASE_REF と、段階ごとの SF_CONSUMER_KEY_*・SF_USERNAME_*・SF_INSTANCE_URL_*。GITHUB_ENV に書く）",
        },
        {
            flag: "login",
            summary:
                "JWT で組織にログインする（SF_PRIVATE_KEY・SF_CONSUMER_KEY・SF_USERNAME・SF_INSTANCE_URL・ORG_ALIAS）。秘密鍵は、必ず消す",
        },
        {
            flag: "check-branch",
            summary:
                "wf-validate・wf-release の対象ファイル確認（HEAD_REF・BASE_REF・GITHUB_OUTPUT。REPOSITORY・PR_NUMBER があれば、対象が空で版・ワークフローだけを変える PR に mark_only=true も出す）",
        },
        {
            flag: "promote-check --pr <番号> [--only sequence|stack] [--tooling] [--json] [-v]",
            summary:
                "一方通行のリリース（develop → staging → main）を確かめる（--tooling: 対象が空でも、版・ワークフローを変える PR として、前の段階の印を求める。マージ後に印だけを付けるとき用。-v は受け付けるだけ）",
        },
        {
            flag: "promote-check --plan [--json] [--quick]",
            summary:
                "手元のブランチの、次に出してよい段階を計算する（--quick は --plan 専用: R2（同じブランチの前のリリースの部品）の確認と、直近 60 秒以内の取得を省く）",
        },
    ],
    audience: "auto",
    users: ["actions", "human"],
    exitCodes: [
        { code: 1, summary: "promote-check: 一方通行の決まりを破っている" },
        { code: 1, summary: "check-branch: main を取得できない（段階を判定できない）" },
        { code: 2, summary: "promote-check: 判断できない（前提を満たさない）" },
    ],
    questions: [],
    run: async (args, box) => {
        const [step, ...rest] = args;
        if (step === "check-branch") return runCheckBranch(box);
        if (step === "release-info") return runReleaseInfo(box);
        if (step === "release-mark") return runReleaseMark(box);
        if (step === "slack-release") return runSlackRelease(box);
        if (step === "release-run") return runReleaseRun(box, releaseDeps(box));
        if (step === "sequence-branch") return runSequenceBranch(box);
        if (step === "sequence-check") return runSequenceCheck(box, realPromoteDeps(box));
        if (step === "slack-sequence") return runSlackSequence(box);
        if (step === "sequence-comment") return runSequenceComment(box);
        if (step === "validate-stack") return runValidateStack(box, realPromoteDeps(box));
        if (step === "validate-release") return runValidateRelease(box, releaseDeps(box));
        if (step === "validate-comment") return runValidateComment(box);
        if (step === "validate-gate") return runValidateGate(box);
        if (step === "select-org") return runSelectOrg(box);
        if (step === "login") return runLogin(box, realKeyFileDeps());
        if (step === "promote-check") return runPromoteCheck(rest, box, realPromoteDeps(box));
        box.output.err(`[ERROR] 知らない手順: ${step ?? "（なし）"}（${STEPS.join("・")}）`);
        return EXIT.failure;
    },
};
