/**
 * sft check の中身: 引数から、確かめるターゲットファイルを決めて、検証する（検証の本体は check-targets.ts）。
 * sft push からも、同じ中身を呼ぶ
 *
 * @packageDocumentation
 */

import { releaseBranchName } from "../shared/branches.ts";
import { EXIT } from "../shared/exit-codes.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { checkTargets } from "./check-targets.ts";
import type { CapabilityRow } from "./metadata-types.ts";

const BRANCH_NAME_FILE = "sf-tools/release/branch_name.txt";

/** 引数なし = branch_name.txt のブランチのファイル（なければ、警告して成功）。1 つ = deploy だけ。2 つ以上 = deploy と remove */
export function runCheck(
    args: readonly string[],
    box: Toolbox,
    capability: ReadonlyMap<string, CapabilityRow> | null,
): number {
    const paths: string[] = [];
    for (const a of args) {
        if (a === "-v" || a === "--verbose") continue;
        if (a.startsWith("-")) {
            box.output.err(`[ERROR] 不明なオプションです: ${a}`);
            return EXIT.failure;
        }
        paths.push(a);
    }
    let deploy: string;
    let remove: string;
    if (paths.length > 2) {
        box.output.err(
            `[ERROR] 引数が多すぎます（確かめるファイルは、反映と削除の 2 つまで）: ${paths.slice(2).join(" ")}`,
        );
        return EXIT.failure;
    }
    const missing = paths.filter((p) => !box.files.exists(p));
    if (missing.length > 0) {
        box.output.err(`[ERROR] 指定したファイルがありません: ${missing.join(" ")}`);
        return EXIT.failure;
    }
    if (paths.length >= 1) {
        deploy = paths[0] as string;
        remove = paths[1] ?? "";
    } else {
        if (!box.files.exists(BRANCH_NAME_FILE)) {
            box.output.err(
                `[WARNING] ブランチ情報ファイル（${BRANCH_NAME_FILE}）がありません。ターゲットファイルの構文チェックを、スキップしました。`,
            );
            return EXIT.ok;
        }
        const text = box.files.readText(BRANCH_NAME_FILE);
        const branch = releaseBranchName(text);
        if (branch === null) {
            if (text.trim() === "") {
                box.output.err(
                    `[WARNING] ${BRANCH_NAME_FILE} が空です。ターゲットファイルの構文チェックを、スキップしました。`,
                );
                return EXIT.ok;
            }
            box.output.err(`[ERROR] ${BRANCH_NAME_FILE} のブランチ名が正しくありません: ${text.trim()}`);
            return EXIT.failure;
        }
        deploy = `sf-tools/release/${branch}/deploy-target.txt`;
        remove = `sf-tools/release/${branch}/remove-target.txt`;
    }
    return checkTargets(box, deploy, remove, capability) > 0 ? EXIT.failure : EXIT.ok;
}
