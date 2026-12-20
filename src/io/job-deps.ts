/**
 * sft job の外の部品の本物。クローンのあとは、そのフォルダへ移って、そこで sft（引数なし）を打ったのと同じ手順
 * （版の固定の確認・中の版への受け渡し → 起動の準備とランチャー）を動かす（src/launch.ts。循環を避けるため、動かすときに読み込む）。
 * 自分の版のまま起動すると、版を固定したプロジェクトで、固定と違う版が動き、中の版もフックも入らない（architecture.md 4.2 の 4）
 *
 * @packageDocumentation
 */
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { JobDeps } from "../core/daily/job.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import type { LaunchContext } from "../launch.ts";
import { chooseNumber, readOrQuit } from "../ui/prompt.ts";
import { slashPath } from "./work-root.ts";

/** クローン先に移って、引数なしの sft を起動する。戻り値は終了コード。移れなければ null */
export async function launchInClone(
    box: Toolbox,
    repoDir: string,
    load?: LaunchContext["load"],
): Promise<number | null> {
    try {
        process.chdir(resolve(repoDir));
    } catch {
        box.output.err(`[ERROR] クローン先に移れません: ${repoDir}`);
        return null;
    }
    const { launch } = await import("../launch.ts");
    // 中の版は、process.argv の引数で動く（受け渡しの約束: src/launch.ts）。job の引数を残すと、中の版で job がもう一度動く
    process.argv.splice(2);
    const selfEntry = realpathSync(fileURLToPath(new URL("../../bin/sft.js", import.meta.url)));
    return launch({ argv: [], selfEntry, cwd: process.cwd(), env: process.env, box, load });
}

/** sft job の外の部品の本物を作る */
export function realJobDeps(box: Toolbox): JobDeps {
    return {
        prompts: {
            text: async (prompt) => {
                const r = await readOrQuit(box.input, prompt);
                return r.kind === "text" ? r.value : "quit";
            },
            choose: async (title, items) => {
                const r = await chooseNumber(box.input, box.output, title, items);
                return r.kind === "chosen" ? r.index : "quit";
            },
        },
        folderName: basename(process.cwd()),
        cwd: slashPath(process.cwd()),
        startLauncher: (repoDir) => launchInClone(box, repoDir),
    };
}
