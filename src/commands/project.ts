/**
 * sft project: プロジェクトの作成と保守（管理者向け）。いまは update-workflows（src/core/project/update-workflows.ts）・
 * update-secret（src/core/project/update-secret.ts）・status（src/core/project/project-status.ts）・verify（src/core/project/project-verify.ts）・
 * reconnect（src/core/project/project-reconnect.ts）・add-tier・remove-tier（src/core/project/project-tier.ts）・create（src/core/project/project-create.ts）。
 * upgrade は、sft の版の固定を、予行演習のあと全段階まで上げる（--rollback で前の版に戻す。src/core/project/project-upgrade.ts）。
 * create は、どこで実行しても、作業フォルダ（~/sft-work。src/io/work-root.ts）へ移ってから動く。
 * update-workflows のほかは、どこで実行しても、管理者用のフォルダ（作業フォルダ/admin/force-XXXX）へ移ってから、ここに来る
 * （なければ、確かめてから作る。src/launch.ts・src/core/project/admin-place.ts・admin-folder-make.ts）。update-workflows は、作業用のブランチのある force-* の中で実行する
 *
 * @packageDocumentation
 */
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { fileLoggedBox } from "../core/log/log-box.ts";
import { runProjectCreate } from "../core/project/project-create.ts";
import { runProjectReconnect } from "../core/project/project-reconnect.ts";
import { runProjectStatus } from "../core/project/project-status.ts";
import { runProjectAddTier, runProjectRemoveTier } from "../core/project/project-tier.ts";
import { runProjectUpgrade } from "../core/project/project-upgrade.ts";
import { runProjectVerify } from "../core/project/project-verify.ts";
import { runUpdateSecret } from "../core/project/update-secret.ts";
import { runUpdateWorkflows } from "../core/project/update-workflows.ts";
import { createAsk } from "../core/shared/ai-answers.ts";
import type { Command } from "../core/shared/command.ts";
import { realCreateDeps } from "../io/create-deps.ts";
import { realUpdateSecretDeps } from "../io/update-secret-deps.ts";
import { enterWorkRoot } from "../io/work-root.ts";
import { askYesNo } from "../ui/confirm.ts";

/** sft project のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const projectCommand: Command = {
    name: "project",
    summary:
        "プロジェクトの作成と保守（update-workflows のほかは、どこで実行してもよい）。create（新しい force-* を作る）・update-workflows（ワークフローを雛形に合わせる）・update-secret（JWT の Secrets の更新）・status（診断と接続先の一覧）・verify（実際の組織でリリースと削除を検証）・reconnect（段階の接続先の付け替え）・add-tier・remove-tier（段階を増やす・外す）・upgrade（SF-TOOLS の版を上げる・戻す）",
    options: [
        {
            flag: "create [--owner OWNER] [--project XXXX] [--resume N | --only N]",
            summary:
                "新しい force-XXXX を GitHub に作り、Token・Slack・保護のルール・Salesforce の接続までを進める（作業フォルダ ~/sft-work に作る。どこで実行してもよい。途中で止まったら、続きから再開できる。--resume と --only を両方指定すると、--only だけが効く）",
        },
        {
            flag: "update-workflows",
            summary:
                "違いを表示し、確認のうえ、雛形で上書きする（コミット・プッシュはしない。作業用のブランチのある force-* の中で実行する）",
        },
        { flag: "update-workflows --check", summary: "違いがあるかだけを調べる（警告・確認なし。違えば 1）" },
        { flag: "update-workflows --remove <ファイル名>", summary: "雛形から廃止されたワークフローを削除する" },
        {
            flag: "status",
            summary:
                "セットアップの診断と、段階ごとの Salesforce の接続先を表示する（組織や設定は変更しない。git fetch はする。不足・違反があれば 1）",
        },
        {
            flag: "verify [--plan] [--no-metasync] [--cleanup] [--components [--with-objects | --validate-only]]",
            summary:
                "Hello World を各段階にリリースして削除し、動くことを確かめる（--plan は表示だけ・--cleanup は削除だけ・--components はパターン別のサンプルを develop だけで）",
        },
        {
            flag: "reconnect <main|staging|develop>",
            summary:
                "1 つの段階の接続先の組織を付け替える（ブラウザでログインし、外部クライアントアプリを作って、Secrets・Variables を更新する）",
        },
        {
            flag: "add-tier <staging|develop>",
            summary:
                "段階を増やす（組織につなぎ、ブランチを作り、branches.txt に足す PR を作る。外した段階は、つなぎ直さずに戻せる）",
        },
        {
            flag: "remove-tier <staging|develop> [--purge-secrets]",
            summary: "段階を外す PR を作る（ブランチ・接続情報は残す）。--purge-secrets は、マージ後に接続情報を消す",
        },
        {
            flag: "upgrade [<版>] | upgrade --rollback | upgrade --check",
            summary:
                "force-* に固定した SF-TOOLS の版を上げる（版を省くと、公開中の最新の安定版。試験版は版を指定する）。予行演習（検証だけ。組織は変えない）のあと、確認して develop → staging → main を一気に上げる。--rollback は、全段階を前の版に一度で戻す。--check は、固定している版・公開されている版・段階と作業ブランチの版を表示する（札を取れなければ、終了コード 2）",
        },
        {
            flag: "update-secret",
            summary:
                "GitHub Actions の JWT 認証の Secrets・Variables を更新する（秘密鍵だけの更新は、接続テストなし。ほかは接続テストのうえ）",
        },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
    ],
    audience: "admin",
    users: ["human"],
    exitCodes: [
        { code: 1, summary: "中断、--check で違いあり、status で不足・違反あり、または verify で失敗した確認がある" },
        { code: 2, summary: "upgrade --check で、npm の札を取れない" },
        { code: 20, summary: "AI 操作で、人の確認が要る（SF_TOOLS_AI=1）" },
    ],
    questions: [],
    run: async (args, raw) => {
        const [sub, ...rest] = args;
        const subs = [
            "create",
            "update-workflows",
            "update-secret",
            "status",
            "verify",
            "reconnect",
            "add-tier",
            "remove-tier",
            "upgrade",
        ];
        if (sub === undefined || !subs.includes(sub)) {
            raw.output.err(`[ERROR] サブコマンドを指定してください（${subs.join(" / ")}）: ${sub ?? ""}`);
            return 1;
        }
        // force-* の中の保守（status 以外）は、sf-tools/logs/project-<サブコマンド>.log にも記録する。force-* でなければ、どこにも作らない。
        // create は、admin/ を作ってから、admin/logs/project-create.log に記録する（src/core/project/project-create.ts）
        const box =
            sub !== "create" && sub !== "status" && raw.files.exists("sf-tools/config")
                ? fileLoggedBox(raw, `sf-tools/logs/project-${sub}.log`, `sft project ${sub}`)
                : raw;
        const templateDir =
            box.env("SF_TOOLS_WORKFLOW_TEMPLATE_DIR") ||
            fileURLToPath(new URL("../../templates/.github/workflows", import.meta.url));
        // status は読み取りのみ（確認の質問をしない）
        if (sub === "status") return runProjectStatus(rest, box, { folderName: basename(process.cwd()), templateDir });
        let ask: ReturnType<typeof createAsk>;
        try {
            ask = createAsk(box, "project", (q) => askYesNo(box.input, q));
        } catch (e) {
            box.output.err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            return 1;
        }
        if (sub === "create") {
            if (!enterWorkRoot(box)) return 1;
            return runProjectCreate(rest, box, realCreateDeps(box, templateDir), ask);
        }
        if (sub === "verify") return runProjectVerify(rest, box, { folderName: basename(process.cwd()) }, ask);
        if (sub === "update-secret")
            return runUpdateSecret(
                rest,
                box,
                { ...realUpdateSecretDeps(box), folderName: basename(process.cwd()) },
                ask,
            );
        if (sub === "reconnect")
            return runProjectReconnect(
                rest,
                box,
                { ...realUpdateSecretDeps(box), folderName: basename(process.cwd()) },
                ask,
            );
        if (sub === "add-tier" || sub === "remove-tier") {
            const deps = { ...realUpdateSecretDeps(box), folderName: basename(process.cwd()), templateDir };
            return (sub === "add-tier" ? runProjectAddTier : runProjectRemoveTier)(rest, box, deps, ask);
        }
        if (sub === "upgrade") return runProjectUpgrade(rest, box, { folderName: basename(process.cwd()) }, ask);
        return runUpdateWorkflows(rest, box, { templateDir, folderName: basename(process.cwd()) }, ask);
    },
};
