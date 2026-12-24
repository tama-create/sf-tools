/**
 * sft（引数なし）の起動の前に、main の SF-TOOLS の版が今のブランチと違えば、main を取り込む（launch.ts が呼ぶ）。
 * 管理者が sft project upgrade で版を上げたら（--rollback で戻したときも）、開発する人が sft と打つだけで、作業中のフォルダも同じ版になるように。
 * 取り込んだあと、固定した版を入れるのは launch.ts、パソコンの sft をそろえるのは self-update.ts
 *   1. 今のブランチを見る。staging・develop（一方通行の途中の段階）・ブランチの外・マージの途中なら、何もしない
 *   2. GitHub から main を取得する（FETCH_LIMIT_MS まで。できなければ、黙って今の版で続ける。通信できない場所でも起動できるように）
 *   3. 固定した版が main と同じ・main をもう取り込んでいるなら、何もしない（版が同じなら、main が進んでいても、起動では取り込まない。sft push が取り込む）
 *   4. 作業のブランチは、ぶつからないことを先に確かめてから（git merge-tree。ファイルは変わらない）、マージする。main・admin は、早送りだけ
 * 取り込めないとき（ぶつかる・保存していない変更と重なる）は、理由と直し方を WARNING で出して、今の版で続ける。
 * 手元のファイルは変えない（git merge は、未コミットの変更と重なるとき、始める前に断る）。GitHub には何も書かない
 *
 * @packageDocumentation
 */
import { PACKAGE_NAME } from "../shared/delegate.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** 取得を待つ上限。起動を待たせるので短い */
const FETCH_LIMIT_MS = 20_000;
const PIN_FILE = "sf-tools/package.json";

/** package.json の中身から、固定した SF-TOOLS の版を取り出す。読めなければ null */
function pinnedVersion(text: string | null): string | null {
    try {
        const data = JSON.parse(text ?? "") as Record<string, Record<string, unknown> | undefined>;
        const v = data.dependencies?.[PACKAGE_NAME] ?? data.devDependencies?.[PACKAGE_NAME];
        return typeof v === "string" ? v : null;
    } catch {
        return null;
    }
}

/** リポジトリの一番上のフォルダ dir の今のブランチに、main の版が違うときだけ、main を取り込む */
export async function syncWorkBranch(box: Toolbox, dir: string): Promise<void> {
    const git = async (args: string[], timeoutMs?: number) => {
        // 認証の入力を待って、起動が止まらないように
        const env = { GIT_TERMINAL_PROMPT: "0" };
        const r = await box
            .run("git", ["-C", dir, ...args], timeoutMs === undefined ? { env } : { env, timeoutMs })
            .catch(() => null);
        return r !== null && r.code === 0 ? r.stdout.trim() : null;
    };

    // 起動を待たせないように、並べて確かめる（取得は origin/main を新しくするだけなので、何もしないブランチの上でも害はない）
    const [branch, merging, fetched, pin] = await Promise.all([
        git(["symbolic-ref", "--short", "HEAD"]),
        git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]),
        git(["fetch", "--quiet", "origin", "main"], FETCH_LIMIT_MS),
        git(["show", `HEAD:${PIN_FILE}`]),
    ]);
    if (branch === null || branch === "staging" || branch === "develop") return;
    if (merging !== null || fetched === null) return;

    const mine = pinnedVersion(pin);
    const wanted = pinnedVersion(await git(["show", `origin/main:${PIN_FILE}`]));
    if (mine === null || wanted === null || mine === wanted) return;
    if ((await git(["merge-base", "--is-ancestor", "origin/main", "HEAD"])) !== null) return;

    const warn = (reason: string, how: string) => {
        box.output.err(`[WARNING] SF-TOOLS の新しい版（${mine} → ${wanted}）を、まだ取り込めません。${reason}`);
        box.output.err(`  今の版のまま続けます。${how}`);
    };
    if (branch === "main" || branch === "admin") {
        if ((await git(["merge", "--quiet", "--ff-only", "origin/main"])) === null)
            return warn(
                "main を早送りで取り込めませんでした。",
                `git status で、${branch} ブランチの状態を確かめてください。`,
            );
    } else {
        if ((await git(["merge-tree", "--write-tree", "HEAD", "origin/main"])) === null)
            return warn(
                "このブランチの変更が、main とぶつかっています。",
                "git merge origin/main を実行して、ぶつかった所を直してください。",
            );
        if ((await git(["merge", "--quiet", "--no-edit", "origin/main"])) === null)
            return warn(
                "コミットしていない変更が、main の変更と重なっているようです。",
                "変更をコミットしてから、もう一度 sft を実行してください。",
            );
    }
    box.output.err(`[INFO] main を取り込みました（SF-TOOLS ${mine} → ${wanted}）。`);
}
