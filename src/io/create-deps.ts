/**
 * sft project create の外の部品の本物（入力の画面・作業フォルダ・雛形の場所・ブラウザ・PID・版・ファイルの権限）。
 * テストは、偽物を渡す（src/core/project/project-create.ts）
 *
 * @packageDocumentation
 */
import { chmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ProjectCreateDeps } from "../core/project/project-create.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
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
        createExclusive: (path, text) => {
            try {
                writeFileSync(path, text, { flag: "wx" });
                return true;
            } catch (e) {
                if ((e as { code?: string }).code !== "EEXIST") throw e; // 権限などの失敗は、「実行中」と取り違えない
                return false;
            }
        },
        removeStale: (path, expected) => {
            const moved = `${path}.${process.pid}.stale`;
            try {
                renameSync(path, moved); // 名前を替えられるのは、同時に動く中の 1 つだけ
            } catch {
                return;
            }
            const content = readFileSync(moved, "utf8");
            rmSync(moved, { force: true });
            // 別の実行が取り直したロックだった: 排他的に戻す（戻せなければ、例外で引き継ぎをやめる）
            if (content !== expected) writeFileSync(path, content, { flag: "wx" });
        },
        interactive: process.stdin.isTTY === true,
        version: readVersion(),
        // フォルダは 0700（検索の権限が要る）、ファイルは 0600。効かない場所でも止めない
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
