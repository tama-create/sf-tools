/**
 * 管理者専用の保守のコマンドを動かす場所（管理者用のフォルダ 作業フォルダ/admin/force-XXXX）を決める。
 * どこで実行しても、必ず管理者用のフォルダで動かす（launch.ts が、固定した版へ渡す前に、ここで決めた場所へ移る）。
 * 開発者の作業フォルダ（ジョブフォルダ）で変更させないのは、作業中のブランチの切り替えや、中の版の入れ替えに巻き込まないため。
 * フォルダがあることは、管理者のしるしではない（開発者でも作れる）。管理者かどうかは、GitHub の権限で決める（update-secret.ts の ghOwnerProblem）
 *   - 対象: sft project の upgrade・status・verify・reconnect・add-tier・remove-tier・update-secret と、手で動かす sft metasync
 *   - 対象にしない: create（作業フォルダで動く）・update-workflows（sft job で作った作業用のブランチで動かし、PR にするため）・
 *     GitHub Actions の上の update-secret と metasync（チェックアウトした場所で動く）・使い方の表示（--help）
 *   - 管理者用のフォルダの中（下のフォルダも）→ その force-XXXX
 *   - ほかの force-* の中 → 同じリポジトリの、管理者用のフォルダ。なければ missing（聞いてから作る: admin-folder-make.ts）。
 *     読み取りだけ（status・upgrade --check・verify --plan）なら、その force-* のまま動かす
 *   - force-* の外 → 管理者用のフォルダが 1 つなら、そこ。複数なら、人が選ぶ。なければ missing（どのプロジェクトかも聞く）
 *
 * @packageDocumentation
 */
import { originRepo } from "../shared/origin.ts";
import { compareBytes } from "../shared/package-xml.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** 管理者用のフォルダ（場所と、origin の owner/repo） */
export type AdminFolder = { dir: string; repo: string };

/** 決めた場所。stay = 今の場所のまま / move = 移る / choose = 人が選ぶ / missing = まだない（repo は、分かっているときの owner/repo） */
export type Place =
    | { kind: "stay" }
    | { kind: "move"; folder: AdminFolder }
    | { kind: "choose"; folders: AdminFolder[] }
    | { kind: "missing"; repo: string | null };

const TARGETS = ["upgrade", "status", "verify", "reconnect", "add-tier", "remove-tier", "update-secret"];
const STAY: Place = { kind: "stay" };

const nameOf = (dir: string) => dir.slice(dir.lastIndexOf("/") + 1);
const parentOf = (dir: string) => dir.slice(0, Math.max(dir.lastIndexOf("/"), 0));

/** 組織も GitHub も手元も変えない呼び方か */
function readsOnly(sub: string, args: readonly string[]): boolean {
    return (
        sub === "status" ||
        (sub === "upgrade" && args.includes("--check")) ||
        (sub === "verify" && args.includes("--plan"))
    );
}

/** 今いる場所か、その上にある、いちばん近い force-* のクローン。なければ null */
function enclosingClone(box: Toolbox, cwd: string): string | null {
    for (let dir = cwd; dir !== ""; dir = parentOf(dir))
        if (nameOf(dir).startsWith("force-") && box.files.exists(`${dir}/.git`)) return dir;
    return null;
}

async function repoOf(box: Toolbox, dir: string): Promise<string | null> {
    const r = await originRepo(box, dir);
    return r.kind === "ok" ? `${r.owner}/${r.repo}` : null;
}

/** 管理者用のフォルダの一覧（名前の順）。GitHub のリポジトリのクローンでないものは、除く */
async function adminFolders(box: Toolbox, admin: string): Promise<AdminFolder[]> {
    const found: AdminFolder[] = [];
    for (const name of box.files.listDir(admin).sort(compareBytes)) {
        const dir = `${admin}/${name}`;
        if (!name.startsWith("force-") || !box.files.exists(`${dir}/.git`)) continue;
        const repo = await repoOf(box, dir);
        if (repo !== null) found.push({ dir, repo });
    }
    return found;
}

/**
 * sft の引数（サブコマンドから）と、今いる場所から、動かす場所を決める。cwd・workRoot は、実際の場所の絶対パス（区切りは `/`）
 */
export async function adminPlace(argv: readonly string[], box: Toolbox, cwd: string, workRoot: string): Promise<Place> {
    const [command, sub = "", ...args] = argv;
    const metasync = command === "metasync";
    if (!metasync && (command !== "project" || !TARGETS.includes(sub))) return STAY;
    if (argv.includes("--help") || argv.includes("-h")) return STAY;
    if ((metasync || sub === "update-secret") && box.env("GITHUB_ACTIONS") === "true") return STAY;
    const admin = `${workRoot}/admin`;
    const here = enclosingClone(box, cwd);
    if (here !== null) {
        const repo = await repoOf(box, here);
        // origin を読めない・GitHub でないときの理由は、コマンドが出す
        if (repo === null) return STAY;
        if (nameOf(parentOf(here)) === "admin" || (!metasync && readsOnly(sub, args)))
            return here === cwd ? STAY : { kind: "move", folder: { dir: here, repo } };
        const same = (await adminFolders(box, admin)).find((f) => f.repo.toLowerCase() === repo.toLowerCase());
        return same === undefined ? { kind: "missing", repo } : { kind: "move", folder: same };
    }
    const folders = await adminFolders(box, admin);
    const [only] = folders;
    if (only === undefined) return { kind: "missing", repo: null };
    return folders.length === 1 ? { kind: "move", folder: only } : { kind: "choose", folders };
}
