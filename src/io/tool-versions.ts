/**
 * 失敗したときにログへ書く、道具の版の 1 行（今の _log_env_tools に、sf-tools の版を足したもの: doc/design/rebuild-design.md 5.3）
 *
 * @packageDocumentation
 */
import type { Runner } from "../core/shared/toolbox.ts";
import { readVersion } from "./package-version.ts";

/** 失敗の記録に書く、git・node・sf・sft の版を 1 行にまとめる */
export async function toolVersions(run: Runner): Promise<string> {
    const first = async (command: string) => {
        try {
            const result = await run(command, ["--version"], { timeoutMs: 20_000 });
            return result.code === 0 ? (result.stdout.trim().split("\n")[0] ?? "不明") : "不明";
        } catch {
            return "なし";
        }
    };
    const [git, sf] = await Promise.all([first("git"), first("sf")]);
    return `git ${git.replace(/^git version /, "")} | node ${process.version} | sf ${sf} | sft ${readVersion()}`;
}
