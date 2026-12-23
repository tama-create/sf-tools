/**
 * 管理者用のフォルダ（作業フォルダ/admin/force-XXXX）がないパソコンで、確かめてから、GitHub のリポジトリをクローンして作る。
 * 別のパソコンに移ったとき・プロジェクトを作った人と別の管理者が使うときのため（新しいプロジェクトは sft project create が作る）
 *   1. どのプロジェクトか: 分かっていれば、それ。分からなければ、gh のユーザーが管理者のオーナーにある force-* から選ぶ（1 つなら、それ）
 *   2. gh のユーザーが、管理者（オーナー本人か、その組織の有効な管理者）か。違えば、作らずに止める
 *   3. 同じ名前のものがすでにあれば（別のリポジトリのクローン・ただのフォルダ）、触らずに止める
 *   4. 作ってよいかを聞く
 *   5. クローンする。GitHub に admin ブランチがあれば（= セットアップが完了している）admin に切り替えて、main を取り込む（早送りだけ）。
 *      なければ main のまま（手元だけに admin を作ると、sft project create が、完了したものと取り違えるため）。GitHub には何も書かない
 *
 * @packageDocumentation
 */
import { ghExistingProjects, ghOwnerCandidates } from "../shared/gh-identity.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import type { AdminFolder } from "./admin-place.ts";
import { ghOwnerProblem } from "./update-secret.ts";

/** 人に聞く部品 */
export type MakePrompts = {
    /** 番号で選ぶ（選んだ番号。やめるなら "quit"） */
    choose: (title: string, items: readonly string[]) => Promise<number | "quit">;
    confirm: (question: string) => Promise<boolean>;
};

/** 作ったフォルダ、または、作らずに止める理由 */
export type MakeResult = { kind: "made"; folder: AdminFolder } | { kind: "stopped"; reason: string };

const stopped = (reason: string): MakeResult => ({ kind: "stopped", reason });
const QUIT = stopped("中断しました。");

/** gh のユーザーが管理者のオーナーにある、force-* のリポジトリ（owner/repo） */
async function myProjects(box: Toolbox): Promise<string[]> {
    const owners = await ghOwnerCandidates(box, "admin");
    const lists = await Promise.all(owners.map((o) => ghExistingProjects(box, o)));
    return owners.flatMap((o, i) => (lists[i] ?? []).map((p) => `${o}/force-${p}`));
}

/** 管理者用のフォルダを作る。repo は、分かっているときの owner/repo。admin は、作業フォルダ/admin の絶対パス */
export async function makeAdminFolder(
    box: Toolbox,
    admin: string,
    repo: string | null,
    prompts: MakePrompts,
): Promise<MakeResult> {
    const { err } = box.output;
    let target = repo;
    if (target === null) {
        const projects = await myProjects(box);
        if (projects.length === 0)
            return stopped(
                `管理者用のフォルダ（${admin}/force-XXXX）がありません。GitHub にも、あなたが管理者のプロジェクト（force-XXXX）が見つかりません。gh auth status で、ログインしているユーザーを確かめてください（新しいプロジェクトは sft project create で作ります）。`,
            );
        const i =
            projects.length === 1
                ? 0
                : await prompts.choose(
                      "このパソコンに、管理者用のフォルダがありません。どのプロジェクトですか？",
                      projects,
                  );
        if (i === "quit") return QUIT;
        target = projects[i] as string;
    }
    const [owner = "", name = ""] = target.split("/");
    const problem = await ghOwnerProblem(box, owner);
    if (problem !== null) return stopped(`管理者であることを確かめられないため、実行できません。${problem}`);
    const dir = `${admin}/${name}`;
    if (box.files.exists(dir))
        return stopped(
            `同じ名前のフォルダがありますが、${target} のクローンではありません: ${dir}（中身を確かめて、名前を変えるか移してから、もう一度実行してください）`,
        );
    err(`[INFO] このパソコンに、${target} の管理者用のフォルダがありません（作る場所: ${dir}）。`);
    if (!(await prompts.confirm("GitHub から取ってきて、作りますか？"))) return QUIT;

    box.files.makeDir(admin);
    err(`[INFO] リポジトリをクローン中: ${target} ...`);
    // core.longpaths: Windows のパスの長さの上限（260 文字）対策（sft job と同じ）
    const clone = await box
        .run("git", ["clone", "-c", "core.longpaths=true", `https://github.com/${target}.git`, dir])
        .catch(() => null);
    if (clone === null || clone.code !== 0) return stopped(`クローンに失敗しました: ${target}`);
    const git = async (...args: string[]) => (await box.run("git", ["-C", dir, ...args]).catch(() => null))?.code === 0;
    if (await git("rev-parse", "--verify", "--quiet", "refs/remotes/origin/admin")) {
        if (!(await git("checkout", "-b", "admin", "--track", "origin/admin")))
            err("[WARNING] admin ブランチに切り替えられませんでした（main のまま続けます）。");
        else if (!(await git("merge", "--ff-only", "origin/main")))
            err(
                "[WARNING] admin ブランチに main を取り込めませんでした。git merge origin/main を実行してください（古い版のままになります）。",
            );
    }
    err(`[SUCCESS] 管理者用のフォルダを作りました: ${dir}`);
    return { kind: "made", folder: { dir, repo: target } };
}
