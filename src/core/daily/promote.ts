/**
 * 一方通行のリリース（develop → staging → main）の確認の、判定の部分。シェル版の bin/sf-promote-check.sh の移し先
 * （doc/design/rebuild-design.md 11.2 の段階 2。規則の正本は doc/design/one-way-promotion-design.md 3.2）。
 * この部品は、GitHub・git から集めた事実を受け取って判定するだけ（読み取りのみ・外と話さない）。
 * 集める側（gh・git worktree・manifest_build）は、`sft ci promote-check` の側で、道具の箱を通して行う。
 * 規則: R0 前提（満たさなければ 2 = 判断できない）/ R1 順序 / R2 積み重ね / R3 環境ブランチ
 *
 * @packageDocumentation
 */

import { compareBytes } from "../shared/package-xml.ts";

/** wf-release が、組織へのリリースに成功したときに、コミットに付ける commit status の context の前半 */
export const MARK_PREFIX = "sf-tools/released-";
/** 印を信じる実行の、ワークフローのパス */
export const RELEASE_WORKFLOW_PATH = ".github/workflows/wf-release.yml";
/** 印を付けてよい者 */
const MARK_CREATOR = "github-actions[bot]";

/** 終了コード（この確認だけの意味。0 = すべて満たす／スキップ・1 = 破った・2 = 判断できない） */
export const PROMOTE_EXIT = { ok: 0, violated: 1, cannotJudge: 2 } as const;

/** コミットの commit status 1 件（context・作成日時・状態・作った人・リンク）。「組織に出した」の印の読み取りに使う */
export type CommitStatus = {
    context: string;
    /** ISO 8601 */
    createdAt: string;
    state: string;
    creator: string;
    targetUrl: string;
};

/** ワークフローの実行 1 件（実行したリポジトリ・ファイルのパス・きっかけ・結果・コミット） */
export type RunInfo = {
    /** 実行のリポジトリの full_name */
    repository: string;
    path: string;
    event: string;
    conclusion: string;
    headSha: string;
};

/** 印を探した結果。unknown = 判断できない（呼ぶ側が R0 として止める） */
export type MarkSelection =
    { kind: "none"; warning?: string } | { kind: "unknown"; reason: string } | { kind: "check"; runId: string };

/**
 * あるコミットの statuses から、段階 tier の印を選ぶ。一番新しい状態（作成日時。ISO 8601 の並べ替え）だけを見る
 * （API の返す順番には頼らない）。success で、付けたのが github-actions[bot] で、target_url の実行が、このリポジトリのものなら、
 * その実行の確認（checkMarkRun）へ進む。人や、ほかのワークフローが付けた印・ほかのリポジトリを指す印は、無視する（none + 警告）
 */
export function selectMarkStatus(
    statuses: readonly CommitStatus[],
    repo: string,
    sha: string,
    tier: string,
): MarkSelection {
    const context = `${MARK_PREFIX}${tier}`;
    const rows = statuses
        .filter((s) => s.context === context)
        .map((s) => ({ ...s, key: `${s.createdAt}\t${s.state}\t${s.creator}\t${s.targetUrl}` }))
        .sort((a, b) => compareBytes(a.key, b.key));
    const latest = rows[rows.length - 1];
    if (!latest) return { kind: "none" };
    if (latest.state !== "success") return { kind: "none" };
    const short = sha.slice(0, 7);
    if (latest.creator !== MARK_CREATOR) {
        return {
            kind: "none",
            warning: `${short} の ${context} は、${MARK_CREATOR} 以外（${latest.creator}）が付けたため、無視します。`,
        };
    }
    const found = /\/actions\/runs\/([0-9]+)/.exec(latest.targetUrl);
    if (!found)
        return { kind: "unknown", reason: `${short} の ${context} の実行の ID を取り出せません（壊れています）。` };
    const runId = found[1] as string;
    if (!latest.targetUrl.toLowerCase().includes(`github.com/${repo.toLowerCase()}/actions/runs/${runId}`)) {
        return {
            kind: "none",
            warning: `${short} の ${context} は、ほかのリポジトリの実行を指しているため、無視します（${latest.targetUrl}）。`,
        };
    }
    return { kind: "check", runId };
}

/** 印の実行が、このリポジトリの wf-release の pull_request の成功した実行で、head_sha がそのコミットのときだけ、信じる */
export function checkMarkRun(
    info: RunInfo,
    repo: string,
    sha: string,
    tier: string,
): { trusted: true } | { trusted: false; warning: string } {
    const ok =
        info.repository.toLowerCase() === repo.toLowerCase() &&
        info.path === RELEASE_WORKFLOW_PATH &&
        info.event === "pull_request" &&
        info.conclusion === "success" &&
        info.headSha === sha;
    if (ok) return { trusted: true };
    const shown = [info.repository, info.path, info.event, info.conclusion, info.headSha].join(" / ");
    return {
        trusted: false,
        warning: `${sha.slice(0, 7)} の ${MARK_PREFIX}${tier} は、このリポジトリの wf-release の成功した実行（このコミット）のものでないため、無視します（${shown}）。`,
    };
}

/**
 * マニフェストの「種類:メンバー」（* を含む。重複なし・バイト順）。
 * 行の分け方に頼らない（1 行に詰まった形も、複数行の形も読む）: 全体を 1 つの文字列にして、<types>〜</types> ごとに、
 * 最初の <name> と、すべての <members> を取り出す（package-xml.ts の行ごとの読み方とは、わざと違う。シェル版と同じ）
 */
export function pairsAll(xml: string): string[] {
    const out = new Set<string>();
    const text = xml.split("\n").join(" ");
    for (const block of text.matchAll(/<types>([\s\S]*?)<\/types>/g)) {
        const body = block[1] as string;
        const name = (/<name>([^<]*)<\/name>/.exec(body)?.[1] ?? "").trim();
        if (name === "") continue;
        for (const m of body.matchAll(/<members>([^<]*)<\/members>/g)) {
            const member = (m[1] as string).trim();
            if (member !== "") out.add(`${name}:${member}`);
        }
    }
    return [...out].sort(compareBytes);
}

/** 前のリリースの部品のうち、今回の部品にないもの。今回に同じ種類の * があれば、含まれているとみなす */
export function missingParts(previous: readonly string[], current: readonly string[]): string[] {
    const have = new Set(current);
    return previous.filter((p) => !have.has(p) && !have.has(`${p.slice(0, p.indexOf(":"))}:*`));
}

/** 段階の 1 つ前（下の段階）。tiersUp は下の段階から（develop → staging → main）。なければ null */
export function prevTier(tiersUp: readonly string[], tier: string): string | null {
    const i = tiersUp.indexOf(tier);
    return i > 0 ? (tiersUp[i - 1] as string) : null;
}

/** branches.txt の全行（環境ブランチ）。前後の空白と CR を除き、コメント・空行を除く */
export function envBranches(branchesTxt: string): string[] {
    return branchesTxt
        .split("\n")
        .map((l) => l.replace(/\r/g, "").trim())
        .filter((l) => l !== "" && !l.startsWith("#"));
}

/**
 * --plan: 次に出してよい段階。下の段階から順に見て、印のない最初の段階。上の段階に印があるのに下の段階にない（原則に反する）
 * ときは、判断できない。全部にあれば none。marks は、tiersUp と同じ並びで、その段階の印があるか
 */
export function nextTier(
    tiersUp: readonly string[],
    marks: readonly boolean[],
    shortSha: string,
): { ok: true; next: string } | { ok: false; error: string } {
    let missing = "";
    for (let i = 0; i < tiersUp.length; i++) {
        const tier = tiersUp[i] as string;
        if (marks[i]) {
            if (missing !== "")
                return {
                    ok: false,
                    error: `${shortSha} は ${tier} に出ているのに、下の段階 ${missing} に出ていません（原則に反する状態）。`,
                };
        } else if (missing === "") {
            missing = tier;
        }
    }
    return { ok: true, next: missing === "" ? "none" : missing };
}

/** 破られた規則（R1・R2・R3）と、その内容 */
export type Violation = { rule: "R1" | "R2" | "R3"; detail: string };

/** 一方通行の確認の結果（モード・合否・スキップか・ブランチ・コミット・次の段階・破られた規則・エラー） */
export type PromoteResult = {
    mode: "pr" | "plan";
    ok: boolean;
    skipped: boolean;
    branch: string;
    head: string;
    target: string;
    nextTier: string;
    prOpen: string;
    tiers: string[];
    violations: Violation[];
    error: string;
};

/** --json の 1 行（キーの名前と並びは、シェル版と同じ。凍結: doc/design/rebuild-design.md 4.7 の「yml から呼ぶ引数と終了コード」） */
export function promoteJson(r: PromoteResult): string {
    return JSON.stringify({
        mode: r.mode,
        ok: r.ok,
        skipped: r.skipped,
        branch: r.branch,
        head: r.head,
        target: r.target,
        next_tier: r.nextTier,
        pr_open: r.prOpen,
        tiers: r.tiers,
        violations: r.violations.map((v) => ({ rule: v.rule, detail: v.detail })),
        error: r.error,
    });
}

/**
 * sf-tools の版（sf-tools/package.json・package-lock.json）と、ワークフロー（.github/workflows/）のパスか。
 * これらを変える PR は、リリースの対象が空でも、前の段階を通った印を求める（版の更新の PR が、develop を飛ばして main に入らないように。
 * doc/design/rebuild-design.md 4.3）。sf-tools/config/ は含めない（branches.txt は main のものが唯一のスイッチで、段階を足す・外す PR が成り立たなくなるため）
 */
export function isToolingPath(path: string): boolean {
    return (
        path === "sf-tools/package.json" ||
        path === "sf-tools/package-lock.json" ||
        path.startsWith(".github/workflows/")
    );
}
