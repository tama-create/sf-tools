/**
 * 管理者用のクローンの照合と、セットアップ完了の印。シェル版の lib/admin-clone.sh のうち、判定の部分
 * （clone_matches_repo・state_matches_repo・mark_setup_complete・clear_setup_mark・clone_setup_completed）の移し先
 * （doc/design/rebuild-design.md 11.2 の段階 1）。git は、渡された道具の箱だけで呼ぶ（7.2）。
 * 目的: 別のリポジトリのクローンに、書き込み・push しないための番人（XXXX だけのフォルダ名で扱うため）
 *
 * @packageDocumentation
 */
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** DIR が Git のクローンで、origin が GitHub の owner/repo か。大文字と小文字は区別しない（GitHub は区別しない） */
export async function cloneMatchesRepo(box: Toolbox, dir: string, owner: string, repo: string): Promise<boolean> {
    if (dir === "" || owner === "" || repo === "" || !box.files.exists(dir)) return false;
    const r = await originRepo(box, dir);
    if (r.kind !== "ok") return false;
    return `${r.owner}/${r.repo}`.toLowerCase() === `${owner}/${repo}`.toLowerCase();
}

/** 状態ファイル（.sf-init-XXXX.env）の最後の REPO_FULL_NAME が、owner/repo か（大文字と小文字は区別しない）。ファイルがない・読めないときは false */
export function stateMatchesRepo(box: Toolbox, file: string, owner: string, repo: string): boolean {
    if (file === "" || owner === "" || repo === "" || !box.files.exists(file)) return false;
    let text: string;
    try {
        text = box.files.readText(file);
    } catch {
        return false;
    }
    const values = text.split("\n").filter((l) => l.startsWith("REPO_FULL_NAME="));
    const last = values[values.length - 1];
    if (last === undefined) return false;
    const value = last
        .slice(last.indexOf("=") + 1)
        .replace(/\r$/, "")
        .replace(/^"/, "")
        .replace(/"$/, "")
        .toLowerCase();
    return value !== "" && value === `${owner}/${repo}`.toLowerCase();
}

// セットアップ完了の印: クローンの git config（sf-tools.setup-complete。.git/config にあり、GitHub には送られない）。
//   1 = 完了した / 0 = やり直し中 / 未設定 = 印を導入する前の版で完了したプロジェクト、または、一度も完了していないクローン。
// やり直し中は、印を消さず 0 にして、未設定と区別する（印を導入する前に完了した運用中のリポジトリを、未完了と誤判定して、
// 新規セットアップとして上書きしないため）

const MARK_KEY = "sf-tools.setup-complete";

/** 印を 1（完了）にする。DIR がない・git config の失敗は false */
export async function markSetupComplete(box: Toolbox, dir: string): Promise<boolean> {
    if (dir === "" || !box.files.exists(dir)) return false;
    return (await box.run("git", ["-C", dir, "config", MARK_KEY, "1"])).code === 0;
}

/** やり直しの開始時に、印を 0（やり直し中）にする。失敗しても、やり直しは進める（意図的に無視）。クローンがなければ何もしない */
export async function clearSetupMark(box: Toolbox, dir: string): Promise<void> {
    if (dir === "" || !box.files.exists(dir)) return;
    try {
        await box.run("git", ["-C", dir, "config", MARK_KEY, "0"]);
    } catch {
        // 失敗しても、やり直しは進める
    }
}

/**
 * DIR が、owner/repo の、セットアップ済みのクローンか。origin が owner/repo（大文字と小文字は区別しない）で、かつ:
 * 印が 1 → 完了済み / 0 → やり直し中（未完了） / 未設定 → ローカルに admin ブランチがあれば、印を導入する前の版で完了したものと
 * みなして、印を 1 にする（その版は、完了時に admin ブランチを作り、状態ファイルを消すだけだった）。admin ブランチがなければ未完了
 */
export async function cloneSetupCompleted(box: Toolbox, dir: string, owner: string, repo: string): Promise<boolean> {
    if (!(await cloneMatchesRepo(box, dir, owner, repo))) return false;
    const got = await box.run("git", ["-C", dir, "config", "--get", MARK_KEY]);
    const value = got.stdout.trim();
    if (value === "1") return true;
    if (value === "0") return false;
    const admin = await box.run("git", ["-C", dir, "rev-parse", "--verify", "--quiet", "refs/heads/admin"]);
    if (admin.code !== 0) return false;
    await markSetupComplete(box, dir); // 印を付けられなくても、完了済みとして扱う（次回も、同じ判定になる）
    return true;
}
