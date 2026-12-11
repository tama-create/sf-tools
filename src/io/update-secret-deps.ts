/**
 * sft project update-secret の外の部品の本物（入力の画面・ホーム・一時フォルダ・OS・今の日時）。テストは、偽物を渡す（src/core/project/update-secret.ts）
 *
 * @packageDocumentation
 */
import { homedir } from "node:os";
import type { UpdateSecretDeps } from "../core/project/update-secret.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { chooseNumber, readOrQuit } from "../ui/prompt.ts";
import { realTempDeps } from "./temp-dir.ts";

/** sft project update-secret の外の部品の本物を作る */
export function realUpdateSecretDeps(box: Toolbox): UpdateSecretDeps {
    return {
        ...realTempDeps("sf-tools-home."),
        prompts: {
            text: async (prompt) => {
                const r = await readOrQuit(box.input, prompt);
                return r.kind === "text" ? r.value : "quit";
            },
            line: (prompt) => box.input.readLine(prompt),
            choose: async (title, items) => {
                const r = await chooseNumber(box.input, box.output, title, items);
                return r.kind === "chosen" ? r.index : "quit";
            },
        },
        home: homedir(),
        platform: process.platform,
        nowText: () => {
            const d = box.clock.now();
            const p = (n: number): string => String(n).padStart(2, "0");
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
        },
    };
}
