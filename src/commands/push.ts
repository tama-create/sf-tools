/**
 * sft push: カレント配下をコミットしてプッシュする（本体は src/core/daily/push.ts）
 *
 * @packageDocumentation
 */

import { runPr } from "../core/daily/pr.ts";
import { runPush } from "../core/daily/push.ts";
import { createAsk } from "../core/shared/ai-answers.ts";
import type { Command } from "../core/shared/command.ts";
import { decidePlan } from "../core/shared/delegate.ts";
import { loadCapabilityTable } from "../io/capability-file.ts";
import { openBrowser } from "../io/open-browser.ts";
import { findPinnedProject } from "../io/pinned-project.ts";
import { realPromoteDeps } from "../io/promote-deps.ts";
import { realTempDeps } from "../io/temp-dir.ts";
import { askYesNo } from "../ui/confirm.ts";

/** sft push のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const pushCommand: Command = {
    name: "push",
    summary: "カレント配下をコミットしてプッシュする（最後に、次の段階への PR を出せる）",
    options: [
        {
            flag: "-m, --message FILE",
            summary: "VS Code を開かず、FILE の内容をコミットのメッセージにする（AI 操作で使う）",
        },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
    ],
    audience: "developer",
    users: ["human", "ai"],
    exitCodes: [{ code: 20, summary: "確認待ち（AI 操作で、-m がない）" }],
    questions: ["push.message"],
    menu: { label: "Push & PR", order: 5, description: "変更をコミット・プッシュして、PR を出す", group: 2 },
    run: (args, box) =>
        runPush(args, box, {
            ...realTempDeps("sf-push-"),
            capability: () => loadCapabilityTable(box.env),
            pinPlan: async (root) => decidePlan(await findPinnedProject(root)),
            // push のあと、次の段階への PR を聞いて、gh で作る（出し先は sft pr と同じ判定）
            offerPr: () =>
                runPr(
                    ["--auto"],
                    box,
                    { promote: realPromoteDeps(box), openBrowser },
                    createAsk(box, "pr", (q) => askYesNo(box.input, q)),
                ),
        }),
};
