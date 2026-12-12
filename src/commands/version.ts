/**
 * sft version: 版を表示する
 *
 * @packageDocumentation
 */
import type { Command } from "../core/shared/command.ts";
import { EXIT } from "../core/shared/exit-codes.ts";
import { readVersion } from "../io/package-version.ts";

/** sft version のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const versionCommand: Command = {
    name: "version",
    summary: "版を表示する",
    options: [],
    users: ["human", "ai", "actions"],
    exitCodes: [],
    questions: [],
    readOnly: true,
    run: async (args, { output }) => {
        if (args.length > 0) {
            output.err(`[ERROR] 知らない引数: ${args.join(" ")}`);
            return EXIT.failure;
        }
        output.out(readVersion());
        return EXIT.ok;
    },
};
