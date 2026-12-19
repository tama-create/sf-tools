/**
 * 版の一覧を作る（sft --version・sft version・sft project upgrade --check）。管理者が「公開されている版」と「使われている版」を見比べるため。
 *   - 公開されている版: npm の札（安定版 latest・試験版 next）
 *   - force-* の中では、GitHub の各段階のブランチと、作業ブランチが固定している版（origin を取得してから読む。開発者は、自分の作業ブランチの版を使う）
 * 利用者のパソコンの中の版は、集めない（通信で送らせない方針のため）。取れない項目は「取得できません」と出して、止めない
 *
 * @packageDocumentation
 */
import { branchList, tierList } from "../shared/branches.ts";
import { npmJson } from "../shared/new-version.ts";
import type { Toolbox } from "../shared/toolbox.ts";

const PACKAGE = "@tama-create/sf-tools";
const PKG = "sf-tools/package.json";
/** 作業ブランチを並べる数の上限 */
const MAX_BRANCHES = 20;

async function output(box: Toolbox, command: string, args: string[]): Promise<string | null> {
    const r = await box.run(command, args, { timeoutMs: 30_000, env: { MSYS_NO_PATHCONV: "1" } }).catch(() => null);
    return r !== null && r.code === 0 ? r.stdout.trim() : null;
}

/** 公開されている版の行。取れなければ null */
export async function publishedVersions(box: Toolbox): Promise<string | null> {
    const text = await output(box, "npm", ["view", PACKAGE, "dist-tags", "--json"]);
    if (text === null) return null;
    try {
        const tags = npmJson(text) as { latest?: unknown; next?: unknown };
        const of = (v: unknown) => (typeof v === "string" ? v : "なし");
        return `公開されている版: 安定版（latest） ${of(tags.latest)} ／ 試験版（next） ${of(tags.next)}`;
    } catch {
        return null;
    }
}

/** その ref が固定している版（固定がない・読めないときは null） */
async function pinnedAt(box: Toolbox, ref: string): Promise<string | null> {
    const text = await output(box, "git", ["show", `${ref}:${PKG}`]);
    if (text === null) return null;
    try {
        const v = (JSON.parse(text) as { dependencies?: Record<string, unknown> }).dependencies?.[PACKAGE];
        return typeof v === "string" ? v : null;
    } catch {
        return null;
    }
}

/** このプロジェクトの、段階ごと・作業ブランチごとの版の行。版を固定したプロジェクトでなければ、空 */
export async function projectVersions(box: Toolbox): Promise<string[]> {
    if (!box.files.exists(PKG)) return [];
    const lines: string[] = [];
    if ((await output(box, "git", ["fetch", "--quiet", "--prune", "origin"])) === null)
        lines.push("（GitHub の最新を取れなかったため、手元の記録を表示します）");
    const list = await output(box, "git", ["show", "origin/main:sf-tools/config/branches.txt"]);
    const tiers = tierList(list);
    if (!tiers.ok) return lines;
    const stages: string[] = [];
    for (const t of [...tiers.tiers].reverse()) stages.push(`${t} ${(await pinnedAt(box, `origin/${t}`)) ?? "不明"}`);
    lines.push(`段階の版: ${stages.join(" ／ ")}`);
    const refs = await output(box, "git", ["for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes/origin"]);
    const skip = new Set([...branchList(list).branches, "HEAD", "admin"]);
    const jobs = (refs ?? "").split("\n").filter((b) => b !== "" && !skip.has(b) && !b.startsWith("system-"));
    for (const b of jobs.slice(0, MAX_BRANCHES))
        lines.push(`作業ブランチの版: ${b} ${(await pinnedAt(box, `origin/${b}`)) ?? "不明"}`);
    if (jobs.length > MAX_BRANCHES) lines.push(`作業ブランチは、ほかに ${jobs.length - MAX_BRANCHES} 本あります`);
    return lines;
}
