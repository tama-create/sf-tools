/**
 * sft version（sft --version）: 版を表示する。1 行目（標準出力）は、動いている版だけ。
 * 人が使うときは、続けて（標準エラー出力に）、このパソコンの全体の sft の版・公開されている版・プロジェクトで使われている版を出す
 * （core/project/version-report.ts）。AI 操作と GitHub Actions では、1 行目だけ。
 * --history は、版の一覧の代わりに、このプロジェクトの版の履歴（いつ・どの段階・どの版からどの版・だれ）を出す
 *
 * @packageDocumentation
 */
import { historyLines, projectVersions, publishedVersions } from "../core/project/version-report.ts";
import type { Command } from "../core/shared/command.ts";
import { EXIT } from "../core/shared/exit-codes.ts";
import { readVersion } from "../io/package-version.ts";

/** sft version のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const versionCommand: Command = {
    name: "version",
    summary: "版を表示する（公開されている版・プロジェクトで使われている版も）",
    options: [{ flag: "--history", summary: "このプロジェクトの版の履歴（いつ・どの段階・どの版に・だれ）を表示する" }],
    audience: "developer",
    users: ["human", "ai", "actions"],
    exitCodes: [],
    questions: [],
    readOnly: true,
    run: async (args, box) => {
        const { output } = box;
        const history = args.length === 1 && args[0] === "--history";
        if (args.length > 0 && !history) {
            output.err(`[ERROR] 知らない引数: ${args.join(" ")}`);
            return EXIT.failure;
        }
        const current = readVersion();
        output.out(current);
        if (history) {
            const lines = await historyLines(box);
            if (lines.length === 0)
                output.err("[INFO] 版の履歴は、ありません（版を固定したプロジェクトの中で実行してください）。");
            for (const line of lines) output.out(line);
            return EXIT.ok;
        }
        if (box.env("SF_TOOLS_AI") === "1" || box.env("GITHUB_ACTIONS") === "true") return EXIT.ok;
        const whole = box.env("SFT_ENTRY_VERSION");
        if (whole !== undefined && whole !== current)
            output.err(
                `[INFO] このパソコンの全体の sft: ${whole}（このフォルダでは、固定した版 ${current} が動きます）`,
            );
        output.err(`[INFO] ${(await publishedVersions(box)) ?? "公開されている版: 取得できません"}`);
        for (const line of await projectVersions(box)) output.err(`[INFO] ${line}`);
        return EXIT.ok;
    },
};
