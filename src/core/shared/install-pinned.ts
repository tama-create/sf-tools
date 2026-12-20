/**
 * 版を固定したプロジェクトで、固定した版の sft を入れる（npm ci --ignore-scripts）。入口（src/launch.ts）と sft push が使う。
 * 呼ぶ前に、core/shared/delegate.ts の decidePlan が「install」と判定していること（固定の書き方と、入手元が npm の公式の置き場であることは、そこで確かめ済み）。
 * 人が使うときだけ呼ぶ。AI 操作・GitHub Actions で止めるかは、呼ぶ側が決める
 *
 * @packageDocumentation
 */
import type { Plan } from "./delegate.ts";
import { createLineWriter } from "./lines.ts";
import type { Toolbox } from "./toolbox.ts";

const INSTALL_LIMIT_MS = 10 * 60_000;

/** 固定した版を入れる。成功なら true（失敗は、理由を出して false） */
export async function installPinned(plan: Extract<Plan, { kind: "install" }>, box: Toolbox): Promise<boolean> {
    const { output } = box;
    const before = plan.installed === null ? "" : `（入っている版: ${plan.installed}）`;
    output.err(`[INFO] このプロジェクトで使う版の sft（${plan.locked}）を入れています...${before}`);

    const writers = {
        stdout: createLineWriter((line) => output.err(line)),
        stderr: createLineWriter((line) => output.err(line)),
    };
    const result = await box.run(
        "npm",
        ["ci", "--prefix", plan.folder, "--ignore-scripts", "--no-audit", "--no-fund"],
        {
            timeoutMs: INSTALL_LIMIT_MS,
            onChunk: (chunk, stream) => writers[stream].push(chunk),
        },
    );
    writers.stdout.flush();
    writers.stderr.flush();
    if (result.code !== 0) {
        output.err("[ERROR] npm ci が失敗しました");
        return false;
    }
    return true;
}
