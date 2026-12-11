/**
 * sft project create の外の部品の本物（入力の画面・作業フォルダ・雛形の場所・ブラウザ・PID・版・ファイルの権限）。
 * テストは、偽物を渡す（src/core/project/project-create.ts）
 *
 * @packageDocumentation
 */
import { chmodSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ProjectCreateDeps } from "../core/project/project-create.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { readSecretValue } from "../ui/prompt.ts";
import { realDoctorDeps } from "./doctor-deps.ts";
import { pidAlive } from "./log-deps.ts";
import { openBrowser } from "./open-browser.ts";
import { readVersion } from "./package-version.ts";
import { realUpdateSecretDeps } from "./update-secret-deps.ts";

/** sft project create の外の部品の本物を作る */
export function realCreateDeps(box: Toolbox, workflowTemplateDir: string): ProjectCreateDeps {
    const base = realUpdateSecretDeps(box);
    return {
        ...base,
        prompts: {
            ...base.prompts,
            // 合わないキーは聞き直す。q・Ctrl+C・入力の終わりは中断
            key: async (prompt, valid) => {
                for (;;) {
                    const k = await box.input.readKey(prompt);
                    if (k === null || k === "q" || k === "Q" || k === "\u0003") return "quit"; // raw モードでは Ctrl+C が文字で届く
                    if (valid.test(k)) return k;
                }
            },
            secret: async (prompt) => {
                for (;;) {
                    const r = await readSecretValue(box.input, prompt);
                    if (r.kind === "no-tty") {
                        box.output.err(
                            "[ERROR] 秘密の値は、端末（Windows Terminal・VS Code・Mac のターミナルなど）でないと、表示せずに受け取れません。端末で実行してください。",
                        );
                        return "quit";
                    }
                    if (r.kind !== "secret") return "quit";
                    if (/^[qQ]$/.test(r.value)) return "quit"; // 「q で中断」（シェル版の read_secret と同じ）
                    return r.value;
                }
            },
            enter: async (prompt) => {
                const v = await box.input.readLine(prompt);
                return v !== null && !/^[qQ]$/.test(v);
            },
        },
        cwd: process.cwd(),
        templatesDir: fileURLToPath(new URL("../../templates", import.meta.url)),
        gitmessageFile: fileURLToPath(new URL("../../config/install/gitmessage", import.meta.url)),
        workflowTemplateDir,
        doctor: realDoctorDeps(box),
        openBrowser,
        pid: process.pid,
        pidAlive,
        interactive: process.stdin.isTTY === true,
        version: readVersion(),
        // フォルダは 0700（検索の権限が要る）、ファイルは 0600。効かない場所でも止めない（シェル版の chmod ... || true と同じ）
        restrict: (path) => {
            if (process.platform === "win32") return;
            try {
                chmodSync(path, statSync(path).isDirectory() ? 0o700 : 0o600);
            } catch {
                // 権限を絞れなくても、続ける
            }
        },
    };
}
