// tests/e2e/scenario-core.ts - e2e のシナリオ方式（実環境の L2）の土台: 元に戻す仕組み・状態の記録と比較・シナリオに渡すもの
// tests/e2e/scenario.sh の _scn_restore・_scn_state・_chk の移し先（段階 6 の C。doc/stage6-plan.md）。外との出入りは、ctx（RunCtx）を通す。
//
// 守るもの:
//   ・書き込んだものは、終了時（中断・異常終了を含む）に、必ず元に戻す。戻す処理は、書き込む前に登録する（途中で止まっても、戻せるように）
//   ・戻す処理は、後に登録したものから先に動かす。1 つが失敗しても、残りは動かす。失敗があれば、報告する（手で戻す方法を、ログに出す）
//   ・削除してよいのは、シナリオが作る名前の形式だけ（呼び出し側が、登録するときに、確かめる）
import type { E2eRepo } from "./github.ts";
import type { RepoState } from "./repo-state.ts";
import type { Checker } from "./run-core.ts";
import type { ProjectInfo, RunCtx } from "./run-project.ts";

/** 元に戻す処理の 1 つ。fn は、戻せたら true */
type Restore = { label: string; fn: () => Promise<boolean>; done: boolean; inflight?: Promise<boolean> };

export class Restorer {
    private readonly items: Restore[] = [];
    private readonly log: (level: string, text: string) => void;
    constructor(log: (level: string, text: string) => void) {
        this.log = log;
    }

    /** 戻す処理を登録する（書き込む前に呼ぶ）。戻り値の now() で、その場で戻せる（戻せたら true。すでに戻していれば、何もせず true） */
    add(label: string, fn: () => Promise<boolean>): { now: () => Promise<boolean> } {
        const item: Restore = { label, fn, done: false };
        this.items.push(item);
        return { now: () => this.run(item) };
    }

    private run(item: Restore): Promise<boolean> {
        if (item.done) return Promise.resolve(true);
        // 終了シグナルの後始末と、通常の後始末が重なっても、同じものを、二重に動かさない
        item.inflight ??= this.exec(item).finally(() => {
            item.inflight = undefined;
        });
        return item.inflight;
    }

    private async exec(item: Restore): Promise<boolean> {
        let ok = false;
        try {
            ok = await item.fn();
        } catch (e) {
            this.log("ERROR", `  元に戻せませんでした（${item.label}）: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (ok) {
            item.done = true;
            this.log("INFO", `  元に戻しました: ${item.label}`);
        }
        return ok;
    }

    /** 戻していないものを、後に登録したものから順に、すべて戻す。失敗が 1 つでもあれば false */
    async runAll(): Promise<boolean> {
        let all = true;
        for (const item of [...this.items].reverse()) if (!(await this.run(item))) all = false;
        return all;
    }

    /** 戻していないものの数（テスト用） */
    get pending(): number {
        return this.items.filter((i) => !i.done).length;
    }
}

/** シナリオに渡すもの。シナリオは、確認を chk で数え、「実行できない」ときは、その理由を返す（なければ null） */
export type ScnEnv = {
    rc: RunCtx;
    repo: E2eRepo;
    state: RepoState;
    info: ProjectInfo;
    chk: Checker;
    restore: Restorer;
    /** main にコミットが増えてよいシナリオ（wf-metasync が反映する）は、状態の比較から main の SHA を外す */
    allowMainCommits: { value: boolean };
};

export type Scenario = {
    name: string;
    /** 一覧に出す説明 */
    desc: string;
    /** 書き込む内容（なければ空）。開始の警告に表示する */
    writes: string;
    run: (s: ScnEnv) => Promise<string | null>;
};

/**
 * リポジトリの状態の記録: main の SHA・ブランチの一覧（並べ替え）・開いている PR の数。取得に失敗したら null
 * （閉じた PR は履歴として残るため、数えない）
 */
export async function repoSnapshot(repo: E2eRepo, state: RepoState): Promise<string | null> {
    const sha = await state.branchSha("main");
    const branches = await repo.gh.branches();
    const prs = await repo.gh.gh([
        "pr",
        "list",
        "-R",
        repo.repo,
        "--state",
        "open",
        "--limit",
        "200",
        "--json",
        "number",
        "--jq",
        "length",
    ]);
    if (sha === "" || branches === null || prs === null) return null;
    return `main=${sha}\nbranches=${[...branches].sort().join(",")},\nopen_prs=${prs}`;
}

/** 2 つの記録の違い（なければ空）。allowMainCommits のときは、main の SHA を比べない */
export function snapshotDiff(before: string, after: string, allowMainCommits: boolean): string[] {
    const parse = (t: string): Map<string, string> =>
        new Map(t.split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    const b = parse(before);
    const a = parse(after);
    const diffs: string[] = [];
    for (const k of ["main", "branches", "open_prs"]) {
        if (k === "main" && allowMainCommits) continue;
        if (b.get(k) !== a.get(k)) diffs.push(`${k}: ${b.get(k) ?? "なし"} → ${a.get(k) ?? "なし"}`);
    }
    return diffs;
}
