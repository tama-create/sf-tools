/**
 * sft deploy: 現在の開発物を、接続先の組織へ強制リリースする（release --release --force のラッパー）。
 * 個人用の Sandbox / Developer Edition / Scratch Org への強制リリース用（拒むのは、共有環境の予約名・本番・種類を確認できない組織。Trial は通る）。
 * この拒否は確認より前に行い、緩めない（本物の GitHub Actions の上だけは、拒否しない）。
 * AI 操作（SF_TOOLS_AI=1）の質問の名前は deploy.force。終了コード: 中断 1・確認待ち 20・それ以外は release のもの
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { branchList, isProtectedBranch, isReservedOrgAlias } from "../shared/branches.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { getTargetOrg, isRealGithubActions, orgLocalReleaseCheck } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { type ReleaseDeps, removalLines, runRelease } from "./release.ts";

/** sft deploy の本体。接続先の組織へ強制リリースする（共有環境・本番は確認より前に拒否）。終了コードを返す */
export async function runDeploy(args: readonly string[], box: Toolbox, deps: ReleaseDeps, ask: Ask): Promise<number> {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    const die = (text: string): number => {
        log("ERROR", text);
        return EXIT.failure;
    };
    log("HEADER", "強制デプロイを開始します (sft deploy)");

    const branch = await box.run("git", ["symbolic-ref", "--short", "HEAD"]).catch(() => null);
    if (branch === null || branch.code !== 0 || branch.stdout.trim() === "")
        return die("現在のブランチを取得できません（detached HEAD、または Git リポジトリの外）。");
    const current = branch.stdout.trim();
    const listFile = "sf-tools/config/branches.txt";
    const list = branchList(box.files.exists(listFile) ? box.files.readText(listFile) : null);
    for (const w of list.warnings) log("WARNING", w);
    if (isProtectedBranch(current, list.branches))
        return die(`${current} は保護ブランチ（${listFile}）のため、実行できません。`);

    let targetArg = "";
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        if (a === "-t" || a === "--target") {
            const v = args[i + 1] ?? "";
            if (v === "" || v.startsWith("-"))
                return die("-t / --target の値（組織のエイリアス）がない、または - で始まっています。");
            targetArg = v;
            i++;
        } else if (
            ["-n", "--no-open", "-v", "--verbose", "-j", "--json", "-f", "--force", "-r", "--release"].includes(a)
        ) {
            // release が受け付けるもの（-f・-r は、常に付く）
        } else if (a.startsWith("--target=")) {
            return die(`--target=ALIAS の形式には対応していません: ${a}`);
        } else {
            return die(`不明なオプションです: ${a}`);
        }
    }
    const org = await getTargetOrg(box, targetArg);
    if (org === null) return die("接続先の組織エイリアスを特定できません。");
    if (!isRealGithubActions(box)) {
        if (isReservedOrgAlias(org))
            return die(`${org} は共有環境（予約名）のため、ローカルから強制リリースできません。`);
        const kind = await orgLocalReleaseCheck(box, org);
        if (kind === 1) return die(`${org} は本番組織のため、ローカルから強制リリースできません。`);
        if (kind === 3)
            return die(`${org} は共有環境（本番・staging・develop）の組織のため、ローカルから強制リリースできません。`);
        if (kind === 2) return die(`${org} の組織の種類を確認できないため、ローカルから強制リリースできません。`);
    }

    // リリースするのは branch_name.txt のブランチのターゲット。今のブランチと違えば、意図しないものを反映するので止める
    const nameFile = "sf-tools/release/branch_name.txt";
    const named = box.files.exists(nameFile) ? box.files.readText(nameFile).replace(/[\r\n]/g, "") : "";
    if (named !== "" && named !== current)
        return die(`${nameFile}（${named}）が、今のブランチ（${current}）と違います。sft doctor を実行してください。`);
    log("INFO", `反映先の組織: ${org}（ブランチ: ${current}）`);
    const removeFile = `sf-tools/release/${current}/remove-target.txt`;
    const removals = removalLines(box, removeFile);
    if (removals.length > 0) {
        log("WARNING", `組織から削除するもの（${removeFile}）:`);
        for (const l of removals) log("WARNING", `  ${l}`);
    }
    log("WARNING", "--force（--ignore-conflicts）が指定されています。コンフリクトは強制上書きされます。");
    const answer = await ask("deploy.force", "強制デプロイ（--force）を実行します。続行しますか？");
    if (answer === "need") return EXIT.needAnswer;
    if (answer !== "yes") return die("中断しました。");

    // release 側の確認は、ここで済んだので省く（共有環境・本番の拒否は、release 自身が、確認より前に行う最後の守りのまま）
    return runRelease(["--release", "--force", ...args], box, deps, true);
}
