/**
 * gh のログインからの、オーナーとプロジェクトの候補。シェル版の lib/identity.sh の gh_owner_candidates・gh_existing_projects の移し先
 * （doc/design/rebuild-design.md 11.2 の段階 1）。gh が使えない・未認証・失敗のときは、何も出さない（呼ぶ側が、入力に切り替える）
 *
 * @packageDocumentation
 */
import type { Toolbox } from "./toolbox.ts";

async function ghLines(box: Toolbox, args: readonly string[]): Promise<string[]> {
    try {
        const r = await box.run("gh", args);
        if (r.code !== 0) return [];
        return r.stdout
            .split("\n")
            .map((l) => l.replace(/\r$/, ""))
            .filter((l) => l.trim() !== "");
    } catch {
        return []; // gh を起動できない
    }
}

/**
 * オーナーの候補（組織 → 自分のアカウントの順。重複なし）。
 * admin = 自分が管理者（admin かつ active）の組織（sf-project 用） / member = 自分が所属する組織（sf-job 用）
 */
export async function ghOwnerCandidates(box: Toolbox, kind: "admin" | "member" = "member"): Promise<string[]> {
    const orgs =
        kind === "admin"
            ? await ghLines(box, [
                  "api",
                  "user/memberships/orgs",
                  "--jq",
                  '.[] | select(.role=="admin" and .state=="active") | .organization.login',
              ])
            : await ghLines(box, ["api", "user/orgs", "--jq", ".[].login"]);
    const me = await ghLines(box, ["api", "user", "--jq", ".login"]);
    return [...new Set([...orgs, ...me])];
}

/** そのオーナーにある force-* リポジトリの、XXXX（force- を除いた名前）。gh repo list の最大 200 件から探す */
export async function ghExistingProjects(box: Toolbox, owner: string): Promise<string[]> {
    return ghLines(box, [
        "repo",
        "list",
        owner,
        "--limit",
        "200",
        "--json",
        "name",
        "--jq",
        '.[].name | select(startswith("force-")) | sub("^force-";"")',
    ]);
}
