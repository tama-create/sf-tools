// tests/e2e/github.ts - e2e の、GitHub での PR の作成・マージ・Actions の待ちの部品（Hello World のリリースと削除の通しの確認用）。
// PR・実行の操作そのものは、src/core/project/verify-gh.ts の VerifyGh（sft project verify と共通）を使う。
//   ブランチの作成・ファイルの追加・commit・push は、sft のコマンドで行う（通常の運用と同じ道）。ここが行うのは、PR の作成・マージ
//   （通常の運用では GitHub の画面）と、Actions の実行の確認だけ。
// **操作できるのは、テスト用のリポジトリ（{E2E_OWNER}/force-e2e-日時）だけ**。実行前のガード（guards.ts の guardEnv）を通っていなければ動かない。
//   この安全ガードを緩めないこと（CLAUDE.md 2.4）

import { VerifyGh, verifyTiming } from "../../src/core/project/verify-gh.ts";
import type { Toolbox } from "../../src/core/shared/toolbox.ts";
import { type Env, isTargetRepo } from "./guards.ts";

const PR_BODY = "e2e の通し検証（自動作成）。マージ後に、リポジトリごと削除されます。";

/** 操作してよいリポジトリか（オーナーが鍵一式の E2E_OWNER で、名前がテスト用の形）。そうでなければ例外 */
export function checkRepo(env: Env, guardOk: boolean, repo: string): void {
    if (!guardOk) throw new Error("e2e のガードを通っていないため実行できません。");
    const slash = repo.indexOf("/");
    const owner = slash < 0 ? "" : repo.slice(0, slash);
    const name = slash < 0 ? "" : repo.slice(slash + 1);
    if (owner === "" || owner !== (env.E2E_OWNER ?? "") || !isTargetRepo(name))
        throw new Error(`テスト用ではないリポジトリには、操作できません: ${repo}`);
}

/** テスト用リポジトリ 1 つに対する操作の窓口 */
export class E2eRepo {
    readonly gh: VerifyGh;
    readonly repo: string;
    private readonly box: Toolbox;
    constructor(box: Toolbox, guardOk: boolean, repo: string) {
        checkRepo({ E2E_OWNER: box.env("E2E_OWNER") }, guardOk, repo);
        this.repo = repo;
        this.box = box;
        this.gh = new VerifyGh(box, repo, verifyTiming(box));
    }

    /** PR を作り、番号を返す（失敗は null）。base の既定は main */
    prCreate(head: string, title: string, base = "main"): Promise<string | null> {
        return this.gh.prCreate(head, title, PR_BODY, base);
    }
    /** PR をマージする（マージコミット）。ブランチ保護の必須チェックが終わる（画面のマージのボタンが押せる）まで待つ */
    async prMerge(n: string): Promise<boolean> {
        await this.waitMergeable(n);
        const head = await this.gh.prHead(n);
        return head !== null && this.gh.prMerge(n, head);
    }
    /** 必須チェックが通っていない PR を、管理者がブランチ保護を越えてマージする（うっかりのマージの再現） */
    async prMergeBypass(n: string): Promise<boolean> {
        const head = await this.gh.prHead(n);
        if (head === null) return false;
        const args = ["pr", "merge", n, "-R", this.repo, "--merge", "--match-head-commit", head, "--admin"];
        return (await this.gh.gh(args)) !== null;
    }
    /**
     * mergeStateStatus が BLOCKED・UNKNOWN（読めないときも）の間は待つ。E2E_MERGE_TRIES 回（既定 60）まで、E2E_POLL_SEC おき。
     * 上限を超えても、マージは試みる（断られれば、prMerge が false）
     */
    private async waitMergeable(n: string): Promise<void> {
        const tries = positive(this.box.env("E2E_MERGE_TRIES"), 60);
        const pollMs = verifyTiming(this.box).pollMs;
        const args = ["pr", "view", n, "-R", this.repo, "--json", "mergeStateStatus", "--jq", ".mergeStateStatus"];
        for (let i = 1; i <= tries; i++) {
            const status = await this.gh.gh(args);
            if (status !== null && status !== "BLOCKED" && status !== "UNKNOWN") return;
            if (i < tries) await this.box.clock.sleep(pollMs);
        }
    }
    /** PR を、マージせずに閉じる（ブランチは残る）。wf-sequence の確認で、わざと順序外・環境ブランチからの PR を出したあとに使う */
    prClose(n: string): Promise<boolean> {
        return this.gh.prClose(n);
    }

    /** PR の会話欄のコメントを、1 つの文字列にしたもの。取得に失敗したら null */
    private async comments(n: string): Promise<string | null> {
        return this.gh.gh([
            "pr",
            "view",
            n,
            "-R",
            this.repo,
            "--json",
            "comments",
            "--jq",
            '[.comments[].body] | join("\\n---\\n")',
        ]);
    }

    /**
     * PR の会話欄のコメントに、指定した文字列が含まれているか。投稿の反映が遅れることがあるため、E2E_COMMENT_TRIES 回（既定 5）まで、
     * E2E_POLL_SEC（既定 5 秒）おきにやり直す。上限までに見つからなければ false
     */
    async commentHas(n: string, want: string): Promise<boolean> {
        const tries = positive(this.box.env("E2E_COMMENT_TRIES"), 5);
        const pollMs = verifyTiming(this.box).pollMs;
        for (let i = 1; i <= tries; i++) {
            if ((await this.comments(n))?.includes(want)) return true;
            if (i < tries) await this.box.clock.sleep(pollMs);
        }
        return false;
    }

    /** コメントに、指定した文字列が含まれていないこと。取得に失敗したときは、「含まれていない」と取り違えず、false */
    async commentAbsent(n: string, want: string): Promise<boolean> {
        const text = await this.comments(n);
        return text !== null && !text.includes(want);
    }

    /** PR の先端のコミット（head.sha）。取得できない・40 桁の 16 進でなければ null */
    async prHeadSha(n: string): Promise<string | null> {
        const sha = await this.gh.gh(["pr", "view", n, "-R", this.repo, "--json", "headRefOid", "--jq", ".headRefOid"]);
        return sha !== null && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
    }

    /**
     * コミットに、リリースの印（commit status の context sf-tools/released-<段階>。wf-release が、組織へのリリースの成功後に付ける）があるか。
     * 同じ context の一番新しい状態が success で、付けたのが github-actions[bot] のときだけ、あるとみなす（doc/design/one-way-promotion-design.md 2.1）。
     * 取得に失敗したときも false
     */
    async releaseMarkOk(sha: string, tier: string): Promise<boolean> {
        const rows = await this.markRows(sha, tier);
        const last = rows?.at(-1);
        return last !== undefined && last.slice(last.indexOf(" ") + 1) === "success github-actions[bot]";
    }

    /**
     * コミットに、その段階のリリースの印（success で、github-actions[bot] が付けたもの）が、付いていないこと。
     * 取得に失敗したときは、「付いていない」と取り違えず、false（releaseMarkOk の否定とは違う）
     */
    async releaseMarkAbsent(sha: string, tier: string): Promise<boolean> {
        const rows = await this.markRows(sha, tier);
        if (rows === null) return false;
        const last = rows.at(-1);
        return !(last !== undefined && last.slice(last.indexOf(" ") + 1) === "success github-actions[bot]");
    }

    /** その段階の印の状態の一覧（作成日時の順）。取得に失敗したら null */
    private async markRows(sha: string, tier: string): Promise<string[] | null> {
        if (!/^[0-9a-f]{40}$/.test(sha) || !/^[a-z]+$/.test(tier)) return null;
        // 全ページを取り（--paginate）、作成日時の並べ替えで一番新しいものを見る
        const out = await this.gh.gh([
            "api",
            "--paginate",
            `repos/${this.repo}/commits/${sha}/statuses?per_page=100`,
            "--jq",
            `.[] | select(.context == "sf-tools/released-${tier}") | "\\(.created_at) \\(.state) \\(.creator.login)"`,
        ]);
        if (out === null) return null;
        return out
            .split(String.fromCharCode(10))
            .filter((l) => l.trim() !== "")
            .sort();
    }

    /**
     * PR のイベントで起動して、まだ待っている・実行中のワークフローを、すべて取り消す。マージしない PR を閉じたあとに、走り出した検証
     * （wf-validate）を止めるために使う。取り消せなくても、失敗にしない。push のイベントで起動したもの（wf-release など）は、対象にしない
     */
    async cancelPrRuns(branch: string): Promise<void> {
        for (const status of ["queued", "in_progress"]) {
            const ids = await this.gh.gh([
                "run",
                "list",
                "-R",
                this.repo,
                "--branch",
                branch,
                "--event",
                "pull_request",
                "--status",
                status,
                "--json",
                "databaseId",
                "--jq",
                ".[].databaseId",
            ]);
            for (const id of (ids ?? "").split("\n")) {
                if (/^[0-9]+$/.test(id)) await this.gh.gh(["run", "cancel", id, "-R", this.repo]);
            }
        }
    }
}

function positive(v: string | undefined, def: number): number {
    return v !== undefined && /^[0-9]+$/.test(v) && Number(v) >= 1 ? Number(v) : def;
}
