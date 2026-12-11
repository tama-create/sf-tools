/**
 * プロジェクトの特定のうち、判定だけの部分（GitHub の URL の読み取り・プロジェクト名の正規化）。
 * シェル版の lib/identity.sh の parse_github_remote・normalize_project_name の移し先（doc/design/rebuild-design.md 11.2 の段階 1）。
 * git・gh を呼ぶ部分は、道具の箱を使うので、あとで別のモジュールに足す
 *
 * @packageDocumentation
 */

/** GitHub のリポジトリ（オーナーとリポジトリ名） */
export type GithubRepo = { owner: string; repo: string };

/**
 * GitHub の URL から owner と repo を取り出す。対応: https://github.com/o/r(.git)・https://user@github.com/o/r・
 * http://github.com/o/r・git@github.com:o/r(.git)・ssh://git@github.com/o/r（末尾の / と .git は除く）。
 * GitHub の URL でない・owner/repo の 2 階層でないときは null
 */
export function parseGithubRemote(url: string): GithubRepo | null {
    let rest: string;
    if (
        /^https:\/\/github\.com\//.test(url) ||
        /^https:\/\/[^/]*@github\.com\//.test(url) ||
        /^http:\/\/github\.com\//.test(url)
    ) {
        rest = url.slice(url.indexOf("github.com/") + "github.com/".length);
    } else if (url.startsWith("git@github.com:")) {
        rest = url.slice("git@github.com:".length);
    } else if (url.startsWith("ssh://git@github.com/")) {
        rest = url.slice("ssh://git@github.com/".length);
    } else {
        return null;
    }
    if (rest.endsWith("/")) rest = rest.slice(0, -1);
    if (rest.endsWith(".git")) rest = rest.slice(0, -4);
    const parts = rest.split("/");
    if (parts.length !== 2 || parts[0] === "" || parts[1] === "") return null;
    return { owner: parts[0] as string, repo: parts[1] as string };
}

/**
 * 入力から XXXX（リポジトリ名 force-XXXX の、force- の後ろ）を取り出す。前後の空白と、先頭の force-（大文字小文字を問わない）を除く。
 * 使える文字は英数字と - _ .（英数字の間に 1 つだけ）。50 文字まで。末尾の .git は不可。
 * 理由: 外部クライアントアプリの名前が、Salesforce の API 名の制約（連続した _・末尾の _ は不可。80 文字まで）を満たすため。不正なら null
 */
export function normalizeProjectName(input: string): string | null {
    let name = input.trim();
    if (/^force-/i.test(name)) name = name.slice(6);
    if (name.length > 50) return null;
    if (!/^[A-Za-z0-9]+([._-][A-Za-z0-9]+)*$/.test(name)) return null;
    if (name.endsWith(".git")) return null;
    return name;
}
