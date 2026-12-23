/**
 * 管理者用のフォルダ（作業フォルダ/admin/force-XXXX）を、変更するコマンドの前に、最新の main にそろえる（launch.ts が呼ぶ）。
 * 古いままだと、古い版の sft と、古い設定で操作することになるため。作った直後にそろえられなかったときも、次の実行で直る
 *   1. GitHub から取得する（作った直後は省く）
 *   2. main の上にいて、GitHub に admin ブランチがあり（= セットアップが完了している）、未コミットの変更がなければ、admin に切り替える。
 *      ほかのブランチの上・ブランチの外（作業の途中）なら、触らずに知らせる
 *   3. main を取り込む（早送りだけ。GitHub に admin がなく、main の上にいるときも）
 * できないときは、毎回、理由と直し方を WARNING で出して、続ける（今の中身で動く）。GitHub には何も書かない
 *
 * @packageDocumentation
 */
import type { Toolbox } from "../shared/toolbox.ts";

/** 管理者用のフォルダ dir を、最新の main にそろえる。fresh = 作った直後（取得を省き、どのブランチの上でも admin に切り替える） */
export async function syncAdminFolder(box: Toolbox, dir: string, fresh = false): Promise<void> {
    const git = async (...args: string[]) => {
        const r = await box.run("git", ["-C", dir, ...args]).catch(() => null);
        return r !== null && r.code === 0 ? r.stdout.trim() : null;
    };
    const warn = (what: string, how: string) =>
        box.output.err(`[WARNING] ${what}今の中身のまま続けます（古い版で動くことがあります）。直し方: ${how}`);
    const run = (command: string) => `${dir} で ${command} を実行してください。`;

    if (!fresh && (await git("fetch", "--quiet", "--prune", "origin")) === null)
        return warn("管理者用のフォルダの最新を、GitHub から取得できませんでした。", run("git fetch origin"));
    const before = await git("rev-parse", "HEAD");
    let branch = await git("symbolic-ref", "--short", "HEAD");
    const setUp = (await git("rev-parse", "--verify", "--quiet", "refs/remotes/origin/admin")) !== null;
    if (branch !== "admin" && branch !== "main" && !(fresh && setUp)) {
        const right = setUp ? "admin" : "main";
        return warn(
            `管理者用のフォルダが、${right} ブランチではありません（今: ${branch ?? "ブランチの外"}）。`,
            `作業の途中でなければ、${run(`git checkout ${right}`)}`,
        );
    }
    if (branch !== "admin" && setUp) {
        if (!fresh && (await git("status", "--porcelain", "--untracked-files=no")) !== "")
            return warn(
                "管理者用のフォルダに、コミットしていない変更があるため、admin ブランチに切り替えられません。",
                `変更をコミットするか取り消してから、${run("git checkout admin")}`,
            );
        const has = (await git("rev-parse", "--verify", "--quiet", "refs/heads/admin")) !== null;
        const to = has ? ["admin"] : ["-b", "admin", "--track", "origin/admin"];
        if ((await git("checkout", "--quiet", ...to)) === null)
            return warn("管理者用のフォルダを、admin ブランチに切り替えられませんでした。", run("git checkout admin"));
        branch = "admin";
    }
    if ((await git("merge", "--quiet", "--ff-only", "origin/main")) === null)
        return warn(
            `管理者用のフォルダ（${branch} ブランチ）に、main を取り込めませんでした。`,
            `途中のマージなどがあれば終わらせてから、${run("git merge origin/main")}`,
        );
    // 何も変わらなかったときは、知らせない
    if (!fresh && (await git("rev-parse", "HEAD")) !== before)
        box.output.err("[INFO] 管理者用のフォルダに、最新の main を取り込みました。");
}
