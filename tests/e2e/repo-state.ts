// tests/e2e/repo-state.ts - e2e の通し検証が、テスト用リポジトリの「いまの状態」を確かめる部品（Secret・Variable・ブランチ・ワークフロー・PR・branches.txt）
// tests/e2e/run.sh の _has_secret / _has_variable / _var_equals / _no_variable / _has_branch / _has_workflow / _no_workflow /
// _branch_sha / _branch_unchanged / _main_branches_has / _has_open_pr_titled の移し先（段階 6 の C。doc/stage6-plan.md）。
//
// 守るもの: 一覧が取れなかったとき（gh の一時的な失敗）を、「ない」と取り違えない。「ある」の確認は、取れなければ false。
// 「ない」の確認も、一覧が取れたときだけ true（取れなければ false）
import type { VerifyGh } from "../../src/core/project/verify-gh.ts";

/** 出力の各行の、最初の空白までの語（gh の secret list・variable list の名前の列） */
export const firstColumn = (text: string): string[] =>
    text
        .split("\n")
        .map((l) => l.trim().split(/\s+/)[0] ?? "")
        .filter((n) => n !== "");

export class RepoState {
    readonly gh: VerifyGh;
    constructor(gh: VerifyGh) {
        this.gh = gh;
    }

    private async names(args: string[]): Promise<string[] | null> {
        const out = await this.gh.gh(args);
        return out === null ? null : firstColumn(out);
    }

    /** Secret の名前の一覧。取れなければ null */
    secretNames(): Promise<string[] | null> {
        return this.names(["secret", "list", "-R", this.gh.repo]);
    }
    /** Variable の名前の一覧。取れなければ null */
    variableNames(): Promise<string[] | null> {
        return this.names(["variable", "list", "-R", this.gh.repo]);
    }

    async hasSecret(name: string): Promise<boolean> {
        return (await this.secretNames())?.includes(name) ?? false;
    }
    async hasVariable(name: string): Promise<boolean> {
        return (await this.variableNames())?.includes(name) ?? false;
    }
    /** 登録されていない（一覧が取れて、その名前がない）。取れなければ false */
    async noVariable(name: string): Promise<boolean> {
        const list = await this.variableNames();
        return list !== null && !list.includes(name);
    }
    /** Variable の値が、期待と一致するか（CR は除く）。取れなければ false */
    async varEquals(name: string, want: string): Promise<boolean> {
        const v = await this.gh.gh(["variable", "get", name, "-R", this.gh.repo]);
        return v !== null && v === want;
    }

    async hasBranch(name: string): Promise<boolean> {
        return (await this.gh.branches())?.includes(name) ?? false;
    }
    /** ブランチの先頭の SHA（取れなければ空） */
    async branchSha(name: string): Promise<string> {
        return (await this.gh.branchSha(name)) ?? "";
    }
    /** ブランチの先頭が、前の SHA と同じ（前の SHA が空・取れなければ、同じとみなさない） */
    async branchUnchanged(name: string, before: string): Promise<boolean> {
        return before !== "" && (await this.branchSha(name)) === before;
    }

    private workflowNames(): Promise<string[] | null> {
        return this.names(["api", `repos/${this.gh.repo}/contents/.github/workflows`, "--jq", ".[].name"]);
    }
    async hasWorkflow(name: string): Promise<boolean> {
        return (await this.workflowNames())?.includes(name) ?? false;
    }
    /** ワークフローがない（一覧を取得できて、空でなく、その名前がない）。取得できないときは、ないとみなさない */
    async noWorkflow(name: string): Promise<boolean> {
        const list = await this.workflowNames();
        return list !== null && list.length > 0 && !list.includes(name);
    }

    /** main の branches.txt に、その段階の行があるか */
    async mainBranchesHas(tier: string): Promise<boolean> {
        const text = await this.gh.fileText("main", "sf-tools/config/branches.txt");
        return text?.replace(/\r/g, "").split("\n").includes(tier) === true;
    }

    /** 開いている PR のうち、タイトルが一致する最初のもの（番号とブランチ）。なければ null */
    async openPrTitled(title: string): Promise<{ number: string; branch: string } | null> {
        const out = await this.gh.gh([
            "pr",
            "list",
            "-R",
            this.gh.repo,
            "--state",
            "open",
            "--json",
            "number,title,headRefName",
        ]);
        if (out === null) return null;
        try {
            const rows = JSON.parse(out) as { number: number; title: string; headRefName: string }[];
            const hit = rows.find((r) => r.title === title);
            return hit === undefined ? null : { number: String(hit.number), branch: hit.headRefName };
        } catch {
            return null;
        }
    }
    async hasOpenPrTitled(title: string): Promise<boolean> {
        return (await this.openPrTitled(title)) !== null;
    }
}
