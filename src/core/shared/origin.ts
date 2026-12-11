/**
 * git の origin からの、プロジェクトの特定。シェル版の lib/identity.sh の origin_repo・discover_clones・git_origin_redacted の移し先
 * （doc/design/rebuild-design.md 11.2 の段階 1）。git は、渡された道具の箱だけで呼ぶ（7.2）
 *
 * @packageDocumentation
 */

import { parseGithubRemote } from "./identity.ts";
import { compareBytes } from "./package-xml.ts";
import type { Toolbox } from "./toolbox.ts";

/** origin の読み取り結果（オーナーとリポジトリ・origin がない・読めない など） */
export type OriginResult =
    | { kind: "ok"; owner: string; repo: string }
    /** origin がない（URL を読めない） */
    | { kind: "none" }
    /** GitHub のリポジトリではない・形が違う */
    | { kind: "notGithub" };

async function originUrl(box: Toolbox, dir?: string): Promise<string | null> {
    const args = [...(dir ? ["-C", dir] : []), "remote", "get-url", "origin"];
    try {
        const r = await box.run("git", args);
        return r.code === 0 ? r.stdout.trim() : null;
    } catch {
        return null; // git を起動できない場合も、origin がないのと同じに扱う
    }
}

/**
 * そのフォルダ（省略時はカレント）の origin の URL から、GitHub の owner と repo を取り出す。
 * URL には認証情報が入っていることがあるため、URL そのものは返さない（表示は redactedOrigin）
 */
export async function originRepo(box: Toolbox, dir?: string): Promise<OriginResult> {
    const url = await originUrl(box, dir);
    if (url === null) return { kind: "none" };
    const parsed = parseGithubRemote(url);
    return parsed ? { kind: "ok", ...parsed } : { kind: "notGithub" };
}

/** origin が GitHub のリポジトリでないときの、止める理由の文（URL は伏せる）。取れたときは null */
export async function originProblem(box: Toolbox, dir?: string): Promise<string | null> {
    const r = await originRepo(box, dir);
    if (r.kind === "ok") return null;
    if (r.kind === "none") return "git remote（origin）の URL を取得できません。";
    return `origin が GitHub のリポジトリではありません: ${await redactedOrigin(box, dir)}`;
}

/** origin の URL を、認証情報（https://user:TOKEN@ の部分）を伏せて返す。origin がなければ「なし」。エラーの文言・ログに出すときに使う */
export async function redactedOrigin(box: Toolbox, dir?: string): Promise<string> {
    const url = await originUrl(box, dir);
    return url === null ? "なし" : url.replace(/\/\/[^@/]*@/, "//***@");
}

/**
 * DIR/*\/force-*\/ のクローンの origin から「owner repo」を出す（フォルダ名ではなく、クローンに記録された住所から読む）。
 * force- で始まる GitHub のリポジトリだけが対象。重複を除き、バイト順（大文字小文字だけが違うものは、別の行のまま）
 */
export async function discoverClones(box: Toolbox, dir: string): Promise<{ owner: string; repo: string }[]> {
    const found = new Set<string>();
    for (const unit of box.files.listDir(dir)) {
        for (const name of box.files.listDir(`${dir}/${unit}`)) {
            if (!name.startsWith("force-")) continue;
            const clone = `${dir}/${unit}/${name}`;
            if (!box.files.exists(`${clone}/.git`)) continue;
            const r = await originRepo(box, clone);
            if (r.kind === "ok" && r.repo.startsWith("force-") && r.repo.length > "force-".length)
                found.add(`${r.owner} ${r.repo}`);
        }
    }
    return [...found].sort(compareBytes).map((l) => {
        const [owner, repo] = l.split(" ") as [string, string];
        return { owner, repo };
    });
}
