/**
 * sft admin: sf-tools の開発者・管理者向けの道具。いまは test-types だけ（本体は src/core/daily/test-types.ts。サンプルの作成・削除は lib/typecheck.js）
 *
 * @packageDocumentation
 */
import { fileURLToPath } from "node:url";
import { runTestTypes } from "../core/daily/test-types.ts";
import { createAsk } from "../core/shared/ai-answers.ts";
import type { Command } from "../core/shared/command.ts";
import { realTempDeps } from "../io/temp-dir.ts";
import { askYesNo } from "../ui/confirm.ts";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

/** sft admin のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const adminCommand: Command = {
    name: "admin",
    summary: "管理者が使う確認の道具。いまは test-types（メタデータの種類ごとの、リリース・削除の可否の確認）だけ",
    options: [
        {
            flag: "test-types --org ALIAS",
            summary:
                "個人用の組織に、実際にリリースして削除する（--org は、--list・--coverage 以外で必須。本番・予約名・Actions の上は拒否）",
        },
        { flag: "test-types --validate-only", summary: "検証だけ行う（何も反映しない）" },
        { flag: "test-types --only A,B", summary: "指定した種類だけ確認する" },
        { flag: "test-types --out FILE", summary: "結果の表の出力先（既定: ./sf-test-types-result.txt）" },
        {
            flag: "test-types --list / --coverage",
            summary: "確認する種類の一覧 / 変更セット対応の種類の、確認の進み具合（組織には接続しない）",
        },
        {
            flag: "test-types -y, --yes",
            summary: "確認を省く（冒頭の確認と、接続先を示した確認の両方。警告は表示する）",
        },
    ],
    audience: "admin",
    users: ["human"],
    exitCodes: [],
    questions: [],
    run: async (args, box) => {
        const [sub, ...rest] = args;
        if (sub !== "test-types") {
            box.output.err(`[ERROR] サブコマンドを指定してください（test-types）: ${sub ?? ""}`);
            return 1;
        }
        let ask: ReturnType<typeof createAsk>;
        try {
            ask = createAsk(box, "admin", (q) => askYesNo(box.input, q));
        } catch (e) {
            box.output.err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            return 1;
        }
        return runTestTypes(
            rest,
            box,
            {
                ...realTempDeps("sf-typecheck-"),
                typecheckJs: box.env("SF_TYPECHECK_JS") || here("../../lib/typecheck.js"),
                changesetFile: box.env("SF_TYPECHECK_CHANGESET_FILE") || here("../../config/changeset-types.txt"),
                capabilityFile: box.env("SF_CHECK_CAPABILITY_FILE") || here("../../config/metadata-capability.txt"),
            },
            ask,
        );
    },
};
