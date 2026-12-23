/**
 * 管理者専用の保守のコマンドを動かす場所（管理者用のフォルダ 作業フォルダ/admin/force-XXXX）を決める。
 * どこで実行しても、必ず管理者用のフォルダで動かす（launch.ts が、固定した版へ渡す前に、ここで決めた場所へ移る）。
 * 開発者の作業フォルダ（ジョブフォルダ）で変更させないのは、作業中のブランチの切り替えや、中の版の入れ替えに巻き込まないため。
 * フォルダがあることは、管理者のしるしではない（開発者でも作れる）。管理者かどうかは、GitHub の権限で決める（update-secret.ts の ghOwnerProblem）
 *   - 対象: sft project の upgrade・status・verify・reconnect・add-tier・remove-tier・update-secret と、手で動かす sft metasync
 *   - 対象にしない: create（作業フォルダで動く）・update-workflows（sft job で作った作業用のブランチで動かし、PR にするため）・
 *     本物の GitHub Actions の上の update-secret と metasync（チェックアウトした場所で動く）・使い方の表示（--help）
 *   - 管理者用のフォルダの中（下のフォルダも）→ その force-XXXX
 *   - ほかの force-* の中 → 同じリポジトリの、管理者用のフォルダ。なければ missing（聞いてから作る: admin-folder-make.ts）。
 *     読み取りだけ（status・upgrade --check・verify --plan）なら、その force-* のまま動かす
 *   - force-* の外 → 管理者用のフォルダが 1 つなら、そこ。複数なら、人が選ぶ。なければ missing（どのプロジェクトかも聞く）
 * どのプロジェクトかは、フォルダの名前ではなく、クローンの origin（force-XXXX というリポジトリ）で決める（名前は変えられるため）。
 * force-* のものらしいのに、どのプロジェクトか決められないフォルダ（origin を読めない・別のリポジトリ・クローンでない・.git が壊れている）は、
 * 黙って除かない。残った 1 つへ自動で移ると、別のプロジェクトを変えてしまうため:
 *   - その中で実行した → 変更するものは、理由を出して止める（stopped）。読み取りだけなら、そのまま動かす（理由は、コマンドが出す）
 *   - 管理者用のフォルダの一覧にある → 残りが 1 つでも、自動で移らず、理由（unknown）を見せて、人が選ぶ。残りがなければ、止める
 *
 * @packageDocumentation
 */
import { isRealGithubActions } from "../shared/org.ts";
import { isProjectName, isWorktreeTop, originProblem, originRepo, redactedOrigin } from "../shared/origin.ts";
import { compareBytes } from "../shared/package-xml.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** 管理者用のフォルダ（場所と、origin の owner/repo） */
export type AdminFolder = { dir: string; repo: string };

/**
 * 決めた場所。stay = 今の場所のまま / move = 移る（すでにそこにいるときも） / choose = 人が選ぶ（unknown は、選べないフォルダと、その理由） /
 * missing = まだない（repo は、分かっているときの owner/repo） / stopped = 止める
 */
export type Place =
    | { kind: "stay" }
    | { kind: "move"; folder: AdminFolder }
    | { kind: "choose"; folders: AdminFolder[]; unknown: string[] }
    | { kind: "missing"; repo: string | null }
    | { kind: "stopped"; reason: string };

const TARGETS = ["upgrade", "status", "verify", "reconnect", "add-tier", "remove-tier", "update-secret"];
const STAY: Place = { kind: "stay" };

const MOVE = "使わないものなら、名前を変えるか移してください。";

const nameOf = (dir: string) => dir.slice(dir.lastIndexOf("/") + 1);
const parentOf = (dir: string) => dir.slice(0, Math.max(dir.lastIndexOf("/"), 0));

/** 組織も GitHub も手元も変えない呼び方か（argv は、sft の引数。サブコマンドから） */
export function readsOnly(argv: readonly string[]): boolean {
    const [command, sub, ...args] = argv;
    if (command !== "project") return false;
    return (
        sub === "status" ||
        (sub === "upgrade" && args.includes("--check")) ||
        (sub === "verify" && args.includes("--plan"))
    );
}

/** 管理者用のフォルダの置き場（admin）の、すぐ下か */
export const inAdmin = (dir: string): boolean => nameOf(parentOf(dir)) === "admin";

/** フォルダが、どのプロジェクトのものか。unknown = プロジェクトのものらしいが、決められない（理由と直し方） / null = プロジェクトとは関係ない */
export type Identity = { repo: string } | { unknown: string } | null;

/** フォルダが、どのプロジェクトのものかを、origin で決める */
export async function identify(box: Toolbox, dir: string): Promise<Identity> {
    const named = isProjectName(nameOf(dir));
    if (!box.files.exists(`${dir}/.git`))
        return named && box.files.isDir(dir) ? { unknown: `Git のクローンではありません。${MOVE}` } : null;
    // 壊れた .git だと、git は、上のフォルダのリポジトリの origin を返す（origin を直す案内も、上のフォルダを書き換えさせるので、出さない）
    if (!(await isWorktreeTop(box, dir)))
        return named
            ? {
                  unknown:
                      "Git のクローンとして読めません（.git が壊れているか、クローンが途中で止まっています）。中身を確かめて、名前を変えるか移してください。",
              }
            : null;
    const r = await originRepo(box, dir);
    if (r.kind === "ok" && isProjectName(r.repo)) return { repo: `${r.owner}/${r.repo}` };
    if (r.kind === "ok")
        return named
            ? { unknown: `中身は ${r.owner}/${r.repo} で、force-XXXX のプロジェクトではありません。${MOVE}` }
            : null;
    // SSH の別名（git@別名:o/force-a）などは、住所の終わりの名前で、プロジェクトらしいと分かる
    if (!named && !/[/:]force-[^/:]+\/?$/i.test(await redactedOrigin(box, dir))) return null;
    const problem = (await originProblem(box, dir)) ?? "origin を読めません。";
    return {
        unknown: `${problem} → origin を https://github.com/オーナー/force-XXXX.git の形に直してください（git remote set-url origin …）。`,
    };
}

/** 今いる場所か、その上にある、いちばん近い、プロジェクトのクローン。なければ null */
async function enclosing(box: Toolbox, cwd: string): Promise<{ dir: string; is: NonNullable<Identity> } | null> {
    for (let dir = cwd; dir !== ""; dir = parentOf(dir)) {
        if (!box.files.exists(`${dir}/.git`)) continue;
        const is = await identify(box, dir);
        if (is !== null) return { dir, is };
    }
    return null;
}

/** 管理者用のフォルダの一覧（名前の順）と、どのプロジェクトか決められないもの（場所と理由） */
async function adminFolders(box: Toolbox, admin: string): Promise<{ folders: AdminFolder[]; unknown: string[] }> {
    const folders: AdminFolder[] = [];
    const unknown: string[] = [];
    for (const name of box.files.listDir(admin).sort(compareBytes)) {
        const dir = `${admin}/${name}`;
        const is = await identify(box, dir);
        if (is === null) continue;
        if ("repo" in is) folders.push({ dir, repo: is.repo });
        else unknown.push(`${dir}: ${is.unknown}`);
    }
    return { folders, unknown };
}

/**
 * sft の引数（サブコマンドから）と、今いる場所から、動かす場所を決める。cwd・workRoot は、実際の場所の絶対パス（区切りは `/`）
 */
export async function adminPlace(argv: readonly string[], box: Toolbox, cwd: string, workRoot: string): Promise<Place> {
    const [command, sub = ""] = argv;
    const metasync = command === "metasync";
    if (!metasync && (command !== "project" || !TARGETS.includes(sub))) return STAY;
    if (argv.includes("--help") || argv.includes("-h")) return STAY;
    if ((metasync || sub === "update-secret") && isRealGithubActions(box)) return STAY;
    const admin = `${workRoot}/admin`;
    const here = await enclosing(box, cwd);
    if (here !== null) {
        const { dir, is } = here;
        if ("unknown" in is)
            return readsOnly(argv)
                ? STAY
                : {
                      kind: "stopped",
                      reason: `このフォルダが、どのプロジェクトのものか分からないため、実行できません: ${dir}\n  ${is.unknown}`,
                  };
        const { repo } = is;
        if (inAdmin(dir) || readsOnly(argv)) return { kind: "move", folder: { dir, repo } };
        const same = (await adminFolders(box, admin)).folders.find((f) => f.repo.toLowerCase() === repo.toLowerCase());
        return same === undefined ? { kind: "missing", repo } : { kind: "move", folder: same };
    }
    const { folders, unknown } = await adminFolders(box, admin);
    const [only] = folders;
    if (only === undefined)
        return unknown.length === 0
            ? { kind: "missing", repo: null }
            : {
                  kind: "stopped",
                  reason: `管理者用のフォルダが、どのプロジェクトのものか分からないため、実行できません。\n${unknown.map((u) => `  - ${u}`).join("\n")}`,
              };
    return folders.length === 1 && unknown.length === 0
        ? { kind: "move", folder: only }
        : { kind: "choose", folders, unknown };
}
