/**
 * sft ci promote-check: 一方通行のリリース（develop → staging → main）の確認（規則の定義と考え方は doc/design/one-way-promotion-design.md 2.2。実際の動きはコードが正）。読み取りのみ（組織・GitHub を変えない）。
 * 判定は promote.ts。ここは、gh・git から事実を集めて、判定に渡す（外との出入りは、道具の箱だけを通す: 7.2）。
 * 用法: --pr <番号> [--only sequence|stack] [--tooling] [--json] ／ --plan [--json] [--quick]
 * --quick: 表示用。R2（積み重ね。マージ済みの PR ごとに gh・git を呼ぶため遅い）を省く。直近 60 秒以内に取得していれば、git fetch も省く（sf-tools/logs/last-fetch.txt）。次の段階・PR の有無・対象が空かだけを求める
 * R2 は、前のリリースごとに、GitHub の印の確認と、部品（種類:メンバー）の作成が要るため、時間がかかる。速くするため、
 *   前のリリースの部品は、コミットが変わらないので、保存して使い回し（deps.cachedPairs・sf-tools/logs/promote-cache/）、
 *   印の確認と部品の作成は、数を絞って同時に動かし、[members] の行は sf を使わずに読む（manifest-build.ts の buildTargetPairs）。判定の中身は変えない
 * --tooling: 対象が空でも、版・ワークフローを変える PR として、前の段階の印（R1）を求める（R2 は、対象が空のため見ない）。
 *   マージ後の「印だけ付ける」ジョブ用: マージ後は PR の先端が出し先の祖先になり、差分で変更を読めないため、呼ぶ側が API で確かめた結果として受け取る。確認は増える側にだけ働く
 * 終了コード: 0 = すべて満たす（またはスキップ）／ 1 = 破った／ 2 = 判断できない（R0）。--json の形は変えない（凍結: 4.7）
 *
 * @packageDocumentation
 */
import { tierList } from "../shared/branches.ts";
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import {
    type CommitStatus,
    checkMarkRun,
    envBranches,
    isToolingPath,
    missingParts,
    nextTier,
    PROMOTE_EXIT,
    type PromoteResult,
    prevTier,
    promoteJson,
    type RunInfo,
    selectMarkStatus,
} from "./promote.ts";

/** 外の部品（一時フォルダ・マニフェストの作成）。手元の実体は src/io/、テストは偽物 */
export type PromoteDeps = {
    /** 一時フォルダを作って、その場所を返す */
    makeTempDir: () => string;
    /** 一時フォルダを消す（なくてもよい） */
    removeDir: (path: string) => void;
    /**
     * 作業ツリー dir で、ブランチ branch のリリースのフォルダから、宣言した部品（種類:メンバー。* を含む）を作る。
     * 作れない・空なら null（pairsAll）
     */
    buildPairs: (dir: string, branch: string, cacheKey?: string) => Promise<string[] | null>;
    /**
     * 前のリリースのコミット oid の、ブランチ branch の部品を、保存してあれば返す（なければ null）。
     * コミットは変わらないので、一度作った部品は、作り直さない（buildPairs に cacheKey として oid を渡すと、保存される）
     */
    cachedPairs?: (oid: string, branch: string) => string[] | null;
};

/** 前のリリースの印の確認（GitHub への問い合わせ）を、同時に動かす数 */
const MARK_CONCURRENCY = 4;
/** 前のリリースの部品を作る（sf を動かす）のを、同時に動かす数 */
const BUILD_CONCURRENCY = 3;

/**
 * items を、最大 limit 個ずつ同時に処理して、結果を並びの順に返す。
 * 1 つでも失敗したら、その失敗を投げ、まだ始めていない item は始めない（動いている最中のものは、終わるまで待たない）
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let next = 0;
    let failed = false;
    const worker = async (): Promise<void> => {
        for (;;) {
            if (failed) return;
            const i = next++;
            if (i >= items.length) return;
            try {
                results[i] = await fn(items[i] as T);
            } catch (e) {
                failed = true;
                throw e;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

/** いちばん上の段階（R2 の 1 周の終わり） */
const TOP_TIER = "main";
const BRANCH_LIST_FILE = "sf-tools/config/branches.txt";
/** 表示用の判定（--quick）が、直近に取得した時刻（ミリ秒）と手元のブランチを残すファイル（git 管理外）。60 秒以内なら、git fetch を省く */
const FETCH_STAMP = "./sf-tools/logs/last-fetch.txt";
const FETCH_FRESH_MS = 60_000;
/** 表示用の判定で、git・gh の 1 回の呼び出しに許す時間（ミリ秒） */
const QUICK_CALL_MS = 45_000;

/** 起動でき、終了コードが 0 だったか（起動できなかったときは null） */
function succeeded(r: { code: number; stdout: string } | null): r is { code: number; stdout: string } {
    return r !== null && r.code === 0;
}

/** 判断できない（R0）。投げて、いちばん外で受ける */
class CannotJudge extends Error {}

/** 引数の解析の結果 */
type Options = {
    mode: "pr" | "plan";
    prNumber: string;
    only: "" | "sequence" | "stack";
    json: boolean;
    tooling: boolean;
    quick: boolean;
};

/** 引数を読む。誤りがあるときは、エラーの文を返す */
function parseArgs(args: readonly string[]): Options | string {
    let mode: "pr" | "plan" | "" = "";
    let prNumber = "";
    let only: "" | "sequence" | "stack" = "";
    let onlySet = false;
    let json = false;
    let tooling = false;
    let quick = false;
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        if (a === "--pr") {
            if (mode !== "") return "--pr と --plan は、どちらか 1 つです。";
            const v = args[i + 1] ?? "";
            if (!/^[1-9][0-9]*$/.test(v)) return "--pr には、PR の番号（1 以上の整数）を指定してください。";
            mode = "pr";
            prNumber = v;
            i++;
        } else if (a === "--plan") {
            if (mode !== "") return "--pr と --plan は、どちらか 1 つです。";
            mode = "plan";
        } else if (a === "--only") {
            if (onlySet) return "--only は 1 回だけ指定できます。";
            const v = args[i + 1] ?? "";
            if (v !== "sequence" && v !== "stack")
                return `--only の値は sequence か stack です: ${v === "" ? "（空）" : v}`;
            only = v;
            onlySet = true;
            i++;
        } else if (a === "--tooling") {
            // マージ後（印だけ付けるジョブ）は、先端がマージ先の祖先になり、差分で版・ワークフローの変更を読めない。呼ぶ側が API で確かめた結果として受け取る
            tooling = true;
        } else if (a === "--quick") {
            // 表示用（ランチャーの見出し）: 次の段階と PR の有無だけを求め、時間のかかる R2（積み重ね）の確認は省く
            quick = true;
        } else if (a === "--json") {
            json = true;
        } else if (a === "--verbose" || a === "-v") {
            // 画面の詳細は、道具の箱が決める
        } else {
            return `不明なオプションです: ${a}`;
        }
    }
    if (mode === "") return "--pr <番号> か --plan を指定してください。";
    if (mode !== "pr" && onlySet) return "--only は --pr と一緒に使います。";
    if (mode !== "plan" && quick) return "--quick は --plan と一緒に使います。";
    if (mode !== "pr" && tooling) return "--tooling は --pr と一緒に使います。";
    return { mode: mode as "pr" | "plan", prNumber, only, json, tooling, quick };
}

/** 判定に使う部品とその場の状態（モードごとの関数に渡す） */
type PromoteCtx = {
    box: Toolbox;
    log: (level: string, text: string) => void;
    git: (...a: string[]) => Promise<{ code: number; stdout: string }>;
    gh: (...a: string[]) => Promise<{ code: number; stdout: string }>;
    must: (r: Promise<{ code: number; stdout: string }>, why: string) => Promise<string>;
    repo: string;
    repoLc: string;
    tiersUp: readonly string[];
    isEnvBranch: (b: string) => boolean;
    result: PromoteResult;
    violation: (rule: "R1" | "R2" | "R3", detail: string) => void;
    emit: (ok: boolean) => void;
    targetsState: (branch: string) => boolean | null;
    targetsEmpty: (branch: string) => boolean;
    markOrStop: (sha: string, tier: string) => Promise<boolean>;
    checkR2Rule: (branch: string, head: string, tier: string) => Promise<void>;
    opts: Options;
    checkR1: boolean;
    checkR2: boolean;
    checkR3: boolean;
    /** --plan で、先に始めておいた読み取り（手元のブランチ名・その取得・取得の省略の判断） */
    plan: {
        symP: Promise<{ code: number; stdout: string }> | null;
        fetchBranchP: Promise<{ code: number; stdout: string }> | null;
        mainFresh: boolean;
        nowMs: number;
    };
};

/** --pr: PR の先端を確かめる。ここで結論が出たら終了コード、続けるなら null */
async function runPrMode(c: PromoteCtx, headNow: string): Promise<number | null> {
    const { must, gh, git, repo, repoLc, tiersUp, log, emit, result, violation, isEnvBranch } = c;
    const { targetsState, markOrStop, checkR2Rule, checkR1, checkR2, checkR3 } = c;
    const { prNumber, tooling } = c.opts;
    const view = await must(
        gh(
            "pr",
            "view",
            prNumber,
            "--repo",
            repo,
            "--json",
            "headRefOid,headRefName,baseRefName,isCrossRepository,url",
            "--jq",
            "{head: .headRefOid, branch: .headRefName, target: .baseRefName, cross: .isCrossRepository, url}",
        ),
        `PR #${prNumber} を取得できません（${repo}）。`,
    );
    let pr: { head: string; branch: string; target: string; cross: boolean; url: string };
    try {
        pr = JSON.parse(view) as typeof pr;
    } catch {
        throw new CannotJudge(`PR #${prNumber} の情報を読めません（${repo}）。`);
    }
    result.head = pr.head;
    result.branch = pr.branch;
    result.target = pr.target;
    if (!pr.url.toLowerCase().endsWith(`github.com/${repoLc}/pull/${prNumber}`))
        throw new CannotJudge(`PR のリポジトリが、origin（${repo}）と違います: ${pr.url}`);
    if (pr.cross) throw new CannotJudge("フォークからの PR です（force-* では受け付けません）。");
    if (headNow !== pr.head)
        throw new CannotJudge(
            `作業ツリーの HEAD（${headNow.slice(0, 7)}）が、PR の先端のコミット（${pr.head.slice(0, 7)}）と違います。`,
        );
    if (!tiersUp.includes(pr.target)) {
        log(
            "INFO",
            `${pr.target} は段階ではありません（origin/main の ${BRANCH_LIST_FILE}）。確かめるものはありません。`,
        );
        result.skipped = true;
        emit(true);
        return PROMOTE_EXIT.ok;
    }
    log("INFO", `PR #${prNumber}: ${pr.branch}（${pr.head.slice(0, 7)}）→ ${pr.target}`);
    if (checkR3 && isEnvBranch(pr.branch)) {
        violation(
            "R3",
            `環境ブランチ ${pr.branch} から、直接 ${pr.target} へは出せません（開発のブランチから出してください）。`,
        );
    }
    if (!isEnvBranch(pr.branch)) {
        // 対象が空でも、sf-tools の版・ワークフローを変える PR は、前の段階の印を求める（R1 だけ。部品がないため R2 は要らない）
        // ファイルがないときは、版・ワークフローを変える PR（--tooling か、差分に含まれる）に限り、「空」として扱う。ほかは、判断できない（2）
        const state = targetsState(pr.branch);
        const empty = state ?? true;
        // 移動（rename）は、削除と追加の 2 行にして、移動前のパスも見る（ci-check-branch の API の判定と同じ）
        if (empty && !tooling) {
            await must(git("fetch", "--quiet", "origin", pr.target), `origin の ${pr.target} を取得できません。`);
            const changed = await must(
                git("diff", "--name-only", "--no-renames", `origin/${pr.target}...HEAD`),
                `${pr.target} との差分の一覧を取得できません。`,
            );
            const toolingFiles = changed.split("\n").filter((f) => isToolingPath(f.trim()));
            if (toolingFiles.length === 0 && state === null) {
                throw new CannotJudge(
                    `sf-tools/release/${pr.branch}/ の deploy-target.txt・remove-target.txt がありません。`,
                );
            }
            if (toolingFiles.length === 0) {
                log("INFO", "対象が空です（deploy-target.txt・remove-target.txt）。リリースしないため、確かめません。");
                result.skipped = true;
                emit(true);
                return PROMOTE_EXIT.ok;
            }
            log(
                "INFO",
                `対象は空ですが、sf-tools の版・ワークフローを変えています（${toolingFiles.slice(0, 3).join(", ")}${toolingFiles.length > 3 ? " ほか" : ""}）。前の段階の印を確かめます。`,
            );
        }
        if (checkR1) {
            const prev = prevTier(tiersUp, pr.target);
            if (prev !== null && !(await markOrStop(pr.head, prev))) {
                violation(
                    "R1",
                    `${pr.head.slice(0, 7)} は、まだ ${prev} に出ていません（${prev} へのリリースが成功した、同じコミットだけを ${pr.target} へ出せます）。${prev} に出したあとに、このブランチへ変更を足していないか確かめてください。`,
                );
            }
        }
        if (checkR2 && !empty) await checkR2Rule(pr.branch, pr.head, pr.target);
    }
    return null;
}

/** --plan: 手元のブランチの、次に出してよい段階を求める。ここで結論が出たら終了コード、続けるなら null */
async function runPlanMode(c: PromoteCtx, headNow: string): Promise<number | null> {
    const { box, must, gh, git, repo, tiersUp, log, emit, result, violation, isEnvBranch } = c;
    const { targetsEmpty, markOrStop, checkR2Rule } = c;
    const { symP, fetchBranchP, mainFresh, nowMs } = c.plan;
    const { quick } = c.opts;
    // --plan: 手元のブランチ
    const sym = await (symP as NonNullable<typeof symP>).catch(() => ({ code: 1, stdout: "" }));
    if (sym.code !== 0) throw new CannotJudge("ブランチの上にいません（detached HEAD）。");
    result.branch = sym.stdout.trim();
    result.head = headNow;
    if (isEnvBranch(result.branch)) {
        violation("R3", `環境ブランチ ${result.branch} の上にいます（開発のブランチで実行してください）。`);
        emit(false);
        return PROMOTE_EXIT.violated;
    }
    await must(
        fetchBranchP ?? git("fetch", "--quiet", "origin", result.branch),
        `origin の ${result.branch} を取得できません（push していない可能性があります）。`,
    );
    if (quick && !mainFresh) {
        try {
            box.files.makeDir("./sf-tools/logs");
            box.files.writeText(FETCH_STAMP, `${nowMs}\n${result.branch}\n`);
        } catch {
            // 省くための印のため、書けなくても続ける
        }
    }
    // 開いている PR は、全段階分を 1 回で取り、段階の判定（印の確認）と同時に動かす
    const openP = gh(
        "pr",
        "list",
        "--repo",
        repo,
        "--state",
        "open",
        "--head",
        result.branch,
        "--json",
        "number,baseRefName",
        "--jq",
        '.[] | [.baseRefName, (.number | tostring)] | join(" ")',
    );
    openP.catch(() => undefined);
    const remote = (
        await must(git("rev-parse", `origin/${result.branch}`), `origin/${result.branch} を読めません。`)
    ).trim();
    if (remote !== headNow) {
        throw new CannotJudge(
            `手元（${headNow.slice(0, 7)}）と origin/${result.branch}（${remote.slice(0, 7)}）が違います（push していない変更があるか、取り込んでいない変更があります）。`,
        );
    }
    result.skipped = targetsEmpty(result.branch);
    const marks: boolean[] = [];
    // 段階ごとの印の確認は、互いに関係がないので、同時に問い合わせる（gh の往復を待つ時間を、1 回分にする）
    const got = await Promise.allSettled(tiersUp.map((t) => markOrStop(headNow, t)));
    for (const g of got) {
        if (g.status === "rejected") throw g.reason;
        marks.push(g.value);
    }
    const next = nextTier(tiersUp, marks, headNow.slice(0, 7));
    if (!next.ok) throw new CannotJudge(next.error);
    result.nextTier = next.next;
    result.target = next.next;
    if (next.next !== "none") {
        const open =
            (await must(openP, "PR の一覧を取得できません。"))
                .split("\n")
                .map((l) => l.trim().split(" "))
                .find((f) => f[0] === next.next)?.[1] ?? "";
        result.prOpen = open;
        if (!result.skipped && !quick) await checkR2Rule(result.branch, headNow, next.next);
    }
    log("INFO", `次に出してよい段階: ${next.next}${result.prOpen ? `（開いている PR: #${result.prOpen}）` : ""}`);
    return null;
}

/** 対象のファイル（deploy-target.txt・remove-target.txt）の実質的な行の数。ファイルがなければ null（ランチャーも使う） */
export function countTargets(box: Toolbox, path: string): number | null {
    if (!box.files.exists(path)) return null;
    let n = 0;
    for (const raw of box.files.readText(path).split("\n")) {
        const line = raw.replace(/\r/g, "").trim();
        if (line === "" || line.startsWith("#") || line === "[files]" || line === "[members]") continue;
        n++;
    }
    return n;
}

/** 今のブランチの対象のファイル（deploy-target.txt・remove-target.txt）が、両方とも空か。両方ともなければ・読めなければ null（ランチャーと status が使う） */
export function targetsAllEmpty(box: Toolbox, branch: string): boolean | null {
    try {
        const counts = ["deploy-target.txt", "remove-target.txt"].map((f) =>
            countTargets(box, `sf-tools/release/${branch}/${f}`),
        );
        return counts.every((n) => n === null) ? null : counts.every((n) => !n);
    } catch {
        return null;
    }
}

/** 判定の部品（git・gh の呼び出しと、取得の失敗を「判断できない」にする must）。ログの出し方もここに持つ */
type Net = Pick<PromoteCtx, "box" | "log" | "git" | "gh" | "must" | "repo">;

/** リリースの印: 0 = ある / 1 = ない / 2 = 判断できない */
async function hasMark(n: Net, sha: string, tier: string): Promise<0 | 1 | 2> {
    const { gh, repo, log } = n;
    const r = await gh(
        "api",
        "--paginate",
        `repos/${repo}/commits/${sha}/statuses?per_page=100`,
        "--jq",
        ".[] | {context, createdAt: .created_at, state, creator: .creator.login, targetUrl: .target_url}",
    ).catch(() => null);
    if (!succeeded(r)) return 2;
    const statuses: CommitStatus[] = [];
    for (const line of r.stdout.split("\n")) {
        if (line.trim() === "") continue;
        try {
            statuses.push(JSON.parse(line) as CommitStatus);
        } catch {
            return 2;
        }
    }
    const sel = selectMarkStatus(statuses, repo, sha, tier);
    if (sel.kind === "none") {
        if (sel.warning) log("WARNING", sel.warning);
        return 1;
    }
    if (sel.kind === "unknown") return 2;
    const run = await gh(
        "api",
        `repos/${repo}/actions/runs/${sel.runId}`,
        "--jq",
        "{repository: .repository.full_name, path, event, conclusion, headSha: .head_sha}",
    ).catch(() => null);
    if (!succeeded(run)) return 2;
    let info: RunInfo;
    try {
        info = JSON.parse(run.stdout) as RunInfo;
    } catch {
        return 2;
    }
    const checked = checkMarkRun(info, repo, sha, tier);
    if (checked.trusted) return 0;
    log("WARNING", checked.warning);
    return 1;
}

/** 印があれば true・なければ false。確かめられなければ、判断できないで止める */
async function markOrStop(n: Net, sha: string, tier: string): Promise<boolean> {
    const m = await hasMark(n, sha, tier);
    if (m === 2) throw new CannotJudge(`${sha.slice(0, 7)} の ${tier} の印を確かめられません。`);
    return m === 0;
}

/**
 * 対象のファイルが両方とも「実質的な行なし」なら true。ファイルがないときは null（check-branch は、ないものを「対象なし」として通すため、
 * 版・ワークフローだけを変える PR は、ないままマージされる。呼ぶ側が、その場合だけ「空」として扱う）
 */
function targetsState(box: Toolbox, branch: string): boolean | null {
    const dir = `sf-tools/release/${branch}`;
    const a = countTargets(box, `${dir}/deploy-target.txt`);
    const b = countTargets(box, `${dir}/remove-target.txt`);
    // 両方ないときだけ null。片方だけないときは、ないほうを 0 件として数える（ci-check-branch の hasContent と同じ意味）
    if (a === null && b === null) return null;
    return (a ?? 0) + (b ?? 0) === 0;
}

/** 対象が空か。ファイルがなければ、判断できないで止める */
function targetsEmpty(box: Toolbox, branch: string): boolean {
    const st = targetsState(box, branch);
    if (st === null)
        throw new CannotJudge(`sf-tools/release/${branch}/ の deploy-target.txt・remove-target.txt がありません。`);
    return st;
}

/** R2 の確認に要る、一時フォルダと作業ツリーの控え */
type R2Env = {
    deps: PromoteDeps;
    /** 一時フォルダ */
    temp: string;
    /** 作った作業ツリー（後始末が消す） */
    worktrees: string[];
    violation: PromoteCtx["violation"];
};

/** 前のリリースのマージ済みの PR の一覧（フォークからのもの・件数の上限を含む） */
type MergedPr = { number: number; oid: string; cross: boolean };

async function listMergedPrs(n: Net, branch: string, tier: string): Promise<MergedPr[]> {
    const { must, gh, repo } = n;
    const listed = await must(
        gh(
            "pr",
            "list",
            "--repo",
            repo,
            "--state",
            "merged",
            "--head",
            branch,
            "--base",
            tier,
            "--limit",
            "1000",
            "--json",
            "number,headRefOid,isCrossRepository",
            "--jq",
            ".[] | {number, oid: .headRefOid, cross: .isCrossRepository}",
        ),
        `${branch} → ${tier} のマージ済みの PR を取得できません。`,
    );
    const prs = listed
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => {
            try {
                return JSON.parse(l) as MergedPr;
            } catch {
                throw new CannotJudge(`${branch} → ${tier} のマージ済みの PR の一覧を読めません。`);
            }
        });
    if (prs.length >= 1000)
        throw new CannotJudge(`${branch} → ${tier} のマージ済みの PR が 1000 件以上あり、すべてを確かめられません。`);
    return prs;
}

/** R2 の対象にする前のリリース（tier に出ていて、まだ 1 周していないもの）。部品を作るための作業ツリーの場所を添える */
type R2Todo = { number: number; oid: string; previous: string[] | null; wt: string };

/** 前のリリースごとの印を、同時に問い合わせ、R2 の対象を選ぶ（結果は、並びの順に見る。最初の判断できないもので止める） */
async function selectR2Todo(
    n: Net,
    env: R2Env,
    prs: MergedPr[],
    branch: string,
    head: string,
    tier: string,
): Promise<R2Todo[]> {
    const { deps, temp } = env;
    const eligible = prs.filter((pr) => !pr.cross && pr.oid !== head); // フォークからの PR・同じコミットは対象にしない
    const marks = await mapLimit(eligible, MARK_CONCURRENCY, async (pr) => {
        const onTier = await hasMark(n, pr.oid, tier);
        const onTop = onTier === 0 && tier !== TOP_TIER ? await hasMark(n, pr.oid, TOP_TIER) : 1;
        return { pr, onTier, onTop };
    });
    const todo: R2Todo[] = [];
    for (const m of marks) {
        if (m.onTier === 2) throw new CannotJudge(`${m.pr.oid.slice(0, 7)} の ${tier} の印を確かめられません。`);
        if (m.onTier !== 0) continue; // tier に出ていない（リリースに失敗した PR など）
        if (tier !== TOP_TIER) {
            if (m.onTop === 2) throw new CannotJudge(`${m.pr.oid.slice(0, 7)} の ${TOP_TIER} の印を確かめられません。`);
            if (m.onTop === 0) continue; // 1 周が終わった（main まで届いた）
        }
        // 前のリリースのコミットは変わらないので、部品を保存してあれば、作り直さない
        todo.push({
            number: m.pr.number,
            oid: m.pr.oid,
            previous: deps.cachedPairs?.(m.pr.oid, branch) ?? null,
            wt: `${temp}/wt-${m.pr.number}`,
        });
    }
    return todo;
}

/** R2（積み重ね）: ブランチから tier へ前に出したリリースの部品が、今回に含まれるかを確かめる */
async function checkR2Rule(n: Net, env: R2Env, branch: string, head: string, tier: string): Promise<void> {
    const { git, log } = n;
    const { deps } = env;
    log("INFO", `R2（積み重ね）: ${branch} から ${tier} へ前に出したリリースの部品が、今回に含まれるかを確かめます...`);
    const prs = await listMergedPrs(n, branch, tier);
    // 今回の部品は、前のリリースの確認と同時に作る（sf の起動が遅いため、待ち時間を重ねる）。先に失敗しても、未処理の拒否にならないようにする
    const currentP = deps.buildPairs(".", branch);
    currentP.catch(() => undefined);
    const todo = await selectR2Todo(n, env, prs, branch, head, tier);
    // 保存がないものだけ、作業ツリーを作る（git の操作は 1 つずつ）
    for (const t of todo) {
        if (t.previous !== null) continue;
        const have = await git("cat-file", "-e", `${t.oid}^{commit}`).catch(() => ({ code: 1 }));
        if (have.code !== 0) {
            const fetched = await git("fetch", "--quiet", "origin", t.oid).catch(() => ({ code: 1 }));
            if (fetched.code !== 0)
                throw new CannotJudge(
                    `前のリリース（PR #${t.number}・${t.oid.slice(0, 7)}）のコミットを取得できません。`,
                );
        }
        const added = await git("worktree", "add", "--quiet", "--detach", t.wt, t.oid).catch(() => ({ code: 1 }));
        if (added.code !== 0) throw new CannotJudge(`前のリリース（PR #${t.number}）の作業ツリーを作れません。`);
        env.worktrees.push(t.wt);
    }
    // 部品を作る（sf の起動が遅いので、数を絞って同時に動かす）
    await mapLimit(
        todo.filter((t) => t.previous === null),
        BUILD_CONCURRENCY,
        async (t) => {
            t.previous = await deps.buildPairs(t.wt, branch, t.oid);
        },
    );
    const current = await currentP;
    if (!current || current.length === 0)
        throw new CannotJudge(`今回（${head.slice(0, 7)}）のマニフェストを作れません（または空）。`);
    for (const t of todo) {
        if (!t.previous || t.previous.length === 0) {
            throw new CannotJudge(
                `前のリリース（PR #${t.number}・${t.oid.slice(0, 7)}）のマニフェストを作れません（または空）。`,
            );
        }
        const missing = missingParts(t.previous, current);
        if (missing.length > 0) {
            env.violation(
                "R2",
                `前に ${tier} へ出したリリース（PR #${t.number}・${t.oid.slice(0, 7)}）の部品が、今回の deploy-target.txt・remove-target.txt にありません: ${missing.join(", ")}`,
            );
        }
    }
}

/** R0 の前提で集める事実（リポジトリ・段階）と、先に始めた読み取り */
type Prereqs = {
    repo: string;
    tiersUp: string[];
    isEnvBranch: (b: string) => boolean;
    headP: Promise<{ code: number; stdout: string }>;
    plan: PromoteCtx["plan"];
};

/**
 * R0 の前提: リポジトリ・段階。互いに関係しない読み取りは、先に同時に動かす
 * （Windows は、プロセスの起動に 1 回約 1 秒かかる。順に待たず、判定を速くする）
 */
async function loadPrereqs(
    n: Pick<Net, "box" | "log" | "git" | "must">,
    mode: Options["mode"],
    quick: boolean,
): Promise<Prereqs> {
    const { box, git, must, log } = n;
    const insideP = git("rev-parse", "--is-inside-work-tree");
    const originP = originRepo(box);
    const headP = git("rev-parse", "HEAD");
    const symP = mode === "plan" ? git("symbolic-ref", "--quiet", "--short", "HEAD") : null;
    // 表示用（--quick）は、直近 60 秒以内に取得していたら、取得を省く（Windows は 1 回 3 秒前後かかる）。取得した時刻と手元のブランチは FETCH_STAMP に残す
    const nowMs = box.clock.now().getTime();
    const stamp =
        quick && mode === "plan" && box.files.exists(FETCH_STAMP) ? box.files.readText(FETCH_STAMP).split("\n") : [];
    const mainFresh = stamp.length >= 2 && nowMs - Number(stamp[0]) >= 0 && nowMs - Number(stamp[0]) < FETCH_FRESH_MS;
    const skipped = { code: 0, stdout: "" };
    const fetchMainP = mainFresh ? Promise.resolve(skipped) : git("fetch", "--quiet", "origin", "main");
    // 手元のブランチの取得も、同時に始める（環境ブランチのときは、使わずに捨てる）
    const fetchBranchP =
        symP === null
            ? null
            : symP
                  .then((r) =>
                      r.code !== 0
                          ? { code: 1, stdout: "" }
                          : mainFresh && stamp[1] === r.stdout.trim()
                            ? skipped
                            : git("fetch", "--quiet", "origin", r.stdout.trim()),
                  )
                  .catch(() => ({ code: 1, stdout: "" }));
    for (const q of [insideP, originP, headP, symP, fetchMainP, fetchBranchP]) q?.catch(() => undefined); // 待たないうちの失敗を、未処理にしない
    await must(insideP, "Git リポジトリの中ではありません。");
    const origin = await originP;
    if (origin.kind === "none") throw new CannotJudge("origin の URL を取得できません。");
    if (origin.kind === "notGithub") throw new CannotJudge("origin が GitHub のリポジトリではありません。");
    const repo = `${origin.owner}/${origin.repo}`;

    await must(fetchMainP, "origin の main を取得できません。");
    const branchesTxt = await must(
        git("show", `origin/main:${BRANCH_LIST_FILE}`),
        `origin/main の ${BRANCH_LIST_FILE} を読めません。`,
    );
    const tiers = tierList(branchesTxt, { strict: true, fileName: BRANCH_LIST_FILE });
    if (!tiers.ok) {
        log("ERROR", tiers.error);
        throw new CannotJudge(`段階の構成を判断できません（origin/main の ${BRANCH_LIST_FILE}）。`);
    }
    const envList = envBranches(branchesTxt);
    return {
        repo,
        tiersUp: [...tiers.tiers].reverse(), // develop → staging → main（下の段階から）
        isEnvBranch: (b: string) => envList.includes(b),
        headP,
        plan: { symP, fetchBranchP, mainFresh, nowMs },
    };
}

/** sft ci promote-check の本体。一方通行のリリースの確認をする（読み取りのみ）。終了コードを返す */
export async function runPromoteCheck(args: readonly string[], box: Toolbox, deps: PromoteDeps): Promise<number> {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    const fail2 = (text: string): number => {
        log("ERROR", text);
        return PROMOTE_EXIT.cannotJudge;
    };

    const parsed = parseArgs(args);
    if (typeof parsed === "string") return fail2(parsed);
    const { mode, only, json, quick } = parsed;

    const result: PromoteResult = {
        mode,
        ok: false,
        skipped: false,
        branch: "",
        head: "",
        target: "",
        nextTier: "",
        prOpen: "",
        tiers: [],
        violations: [],
        error: "",
    };
    const emit = (ok: boolean) => {
        if (!json) return;
        box.output.out(promoteJson({ ...result, ok }));
    };
    const violation = (rule: "R1" | "R2" | "R3", detail: string) => {
        result.violations.push({ rule, detail });
        log("ERROR", `[${rule}] ${detail}`);
    };

    const temp = deps.makeTempDir();
    const worktrees: string[] = [];
    try {
        log("HEADER", "一方通行のリリースを確かめます (sft ci promote-check)");
        // 表示用（--quick）は、固まらないよう、1 回の呼び出しに時間の上限を付ける（超えたら判断できない扱い）
        const limit = quick ? { timeoutMs: QUICK_CALL_MS } : undefined;
        const git = async (...a: string[]) => box.run("git", a, limit);
        const gh = async (...a: string[]) => box.run("gh", a, limit);
        const must = async (r: Promise<{ code: number; stdout: string }>, why: string): Promise<string> => {
            let got: { code: number; stdout: string };
            try {
                got = await r;
            } catch {
                throw new CannotJudge(why);
            }
            if (got.code !== 0) throw new CannotJudge(why);
            return got.stdout;
        };

        const pre = await loadPrereqs({ box, log, git, must }, mode, quick);
        const { repo, tiersUp, isEnvBranch, headP, plan } = pre;
        result.tiers = tiersUp;
        const net: Net = { box, log, git, gh, must, repo };
        const r2env: R2Env = { deps, temp, worktrees, violation };

        // --- メイン ---
        const c: PromoteCtx = {
            box,
            log,
            git,
            gh,
            must,
            repo,
            repoLc: repo.toLowerCase(),
            tiersUp,
            isEnvBranch,
            result,
            violation,
            emit,
            targetsState: (branch) => targetsState(box, branch),
            targetsEmpty: (branch) => targetsEmpty(box, branch),
            markOrStop: (sha, tier) => markOrStop(net, sha, tier),
            checkR2Rule: (branch, head, tier) => checkR2Rule(net, r2env, branch, head, tier),
            opts: parsed,
            checkR1: only !== "stack",
            checkR2: only !== "sequence",
            checkR3: only !== "stack",
            plan,
        };
        const headNow = (await must(headP, "HEAD を読めません。")).trim();

        const early = mode === "pr" ? await runPrMode(c, headNow) : await runPlanMode(c, headNow);
        if (early !== null) return early;

        if (result.violations.length > 0) {
            log(
                "ERROR",
                `一方通行のリリースの決まりを破っています（${result.violations.length} 件。doc/design/one-way-promotion-design.md）。`,
            );
            emit(false);
            return PROMOTE_EXIT.violated;
        }
        log("SUCCESS", "一方通行のリリースの決まりを満たしています。");
        emit(true);
        return PROMOTE_EXIT.ok;
    } catch (e) {
        if (e instanceof CannotJudge) {
            result.error = e.message;
            log("ERROR", `[R0] 判断できません: ${e.message}`);
            emit(false);
            return PROMOTE_EXIT.cannotJudge;
        }
        throw e;
    } finally {
        for (const w of worktrees) await box.run("git", ["worktree", "remove", "--force", w]).catch(() => undefined);
        deps.removeDir(temp);
    }
}
