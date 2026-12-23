/**
 * sft hook run <pre-commit|pre-push>: git フックの本体。フック（.git/hooks/）は、これを node で呼ぶだけ。本体は src/core/daily/hook.ts
 * sft hook install / remove: フックの入れ替え（src/core/project/hook-install.ts）
 *
 * @packageDocumentation
 */

import { runPreCommit, runPrePush } from "../core/daily/hook.ts";
import { hookVersionProblem, runHookInstall, runHookRemove } from "../core/project/hook-install.ts";
import type { Command } from "../core/shared/command.ts";
import { decidePlan } from "../core/shared/delegate.ts";
import { EXIT } from "../core/shared/exit-codes.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { realHookInstallDeps } from "../io/hook-install-deps.ts";
import { findPinnedProject } from "../io/pinned-project.ts";
import { readPushRefs } from "../io/push-refs.ts";

/** sft hook のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const hookCommand: Command = {
    name: "hook",
    summary: "git フックの本体（フックから呼ばれる。run は AI 操作でも動く）と、フックの入れ替え（install・remove）",
    options: [
        { flag: "run pre-commit", summary: "コミット前: ターゲットファイルを検証する" },
        {
            flag: "run pre-push",
            summary: "プッシュ前: 保護ブランチへの直接プッシュの拒否・検証・origin と main の取り込み",
        },
        {
            flag: "install",
            summary: "pre-commit・pre-push フックを .git/hooks/ に入れる（上書き。husky の core.hooksPath は外す）",
        },
        { flag: "remove", summary: "sf-tools が入れた pre-push フックを消す（pre-commit は残す）" },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
    ],
    audience: "developer",
    users: ["human", "actions"],
    exitCodes: [{ code: 1, summary: "コミット・プッシュを中止する" }],
    questions: [],
    run: async (args, box) => {
        const deps = {
            capability: () => loadCapabilityTable(box.env),
            readPushRefs,
            pinPlan: async () => decidePlan(await findPinnedProject(process.cwd())),
        };
        const [sub, which, ...rest] = args.filter((a) => a !== "-v" && a !== "--verbose");
        if (sub === "install" && which === undefined) return runHookInstall(box, realHookInstallDeps());
        if (sub === "remove" && which === undefined) return runHookRemove(box);
        // pre-push には、git が「リモート名」と「URL」を渡す（hooks/pre-push と同じく読み捨てる。refs は標準入力から読む）
        if (sub !== "run" || (rest.length > 0 && !(which === "pre-push" && rest.length === 2))) {
            box.output.err(
                `[ERROR] 使い方: hook run <pre-commit|pre-push> / hook install / hook remove${sub === undefined ? "" : `（知らない指定: ${[sub, which, ...rest].filter((x) => x !== undefined).join(" ")}）`}`,
            );
            return EXIT.failure;
        }
        if (which === "pre-commit" || which === "pre-push") {
            // 版の確認（architecture.md 5.7）: 固定の版と入っている版が違えば、事実を出して止める
            const problem = hookVersionProblem(box);
            if (problem !== null) {
                box.output.err(`[ERROR] ${problem} ${which === "pre-commit" ? "コミット" : "プッシュ"}を中止します。`);
                return EXIT.failure;
            }
        }
        if (which === "pre-commit") return runPreCommit(box, deps);
        if (which === "pre-push") return runPrePush(box, deps);
        box.output.err(`[ERROR] 知らないフックです: ${which ?? "（なし）"}（pre-commit・pre-push）`);
        return EXIT.failure;
    },
};
