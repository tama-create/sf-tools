// tests/e2e/scn-tier.ts - e2e のシナリオ: tier-switch（段階を外す → 検証・リリースが止まる → 戻す → また動く。doc/design/tier-scaling-design.md 9.1）
// tests/e2e/scenario.sh の scn_tier_switch の移し先（段階 6 の C。doc/stage6-plan.md）。
//   2 段階以上のテスト用リポジトリで、いちばん下の有効な段階（3 段階なら develop・2 段階なら staging。以下「対象の段階」）を、
//   管理者用のクローンから sft project remove-tier・add-tier で外して戻す。
//   組織に書き込まないことは、組織に書き込むジョブ（wf-validate の「デプロイ検証」・wf-release の「リリース実行」）が skipped であることで確かめる。
//   書き込み: main の branches.txt（PR のマージ。終了時に、必ず元の中身に戻す）・対象の段階への PR とマージ（Hello World のファイル。終了時に消す）・
//             作業用ブランチ（終了時に消す）。ブランチ・PR・接続情報は、実行の前と同じにして終える
import { HELLO_SET } from "../../src/core/project/verify-gh.ts";
import { nativePath } from "./guards.ts";
import { runOk } from "./run-core.ts";
import { delegInput, gitOut } from "./run-project.ts";
import type { Scenario, ScnEnv } from "./scenario-core.ts";
import { putHello } from "./scn-github.ts";
import { jobConclusion } from "./scn-oneway.ts";

const BRANCHES = "sf-tools/config/branches.txt";
const hms = (): string => {
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, "0");
    return `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** ワークフローの定義に、workflow_dispatch（手動の起動）の条件があるか。コメントは除く（雛形は、ないことをコメントで説明している） */
export function hasDispatchTrigger(def: string): boolean {
    return def.split("\n").some((l) => l.replace(/#.*$/, "").includes("workflow_dispatch"));
}

export async function tierSwitch(s: ScnEnv): Promise<string | null> {
    const { rc, repo, chk, restore, info, allowMainCommits } = s;
    const clone = `${info.work}/admin/${info.repoName}`;
    if (rc.fs.kind(nativePath(`${clone}/.git`)) === "missing")
        return `管理者用のクローン（${clone}）がありません（run.ts が作ります）`;
    const git = (...a: string[]): Promise<string | null> => gitOut(rc, clone, a, nativePath);
    if (((await git("status", "--porcelain")) ?? "x") !== "") return "管理者用のクローンに、未コミットの変更があります";
    const orig = await repo.gh.fileText("main", BRANCHES);
    const tiers = (orig ?? "")
        .replace(/\r/g, "")
        .split("\n")
        .map((l) => l.trim());
    if (orig === null || !tiers.includes("staging"))
        return "2 段階以上（main + staging）のリポジトリではありません（main の branches.txt に staging がありません）";
    const t = tiers.includes("develop") ? "develop" : "staging"; // いちばん下の有効な段階（develop は、staging もあるときだけ有効）
    const dev0 = await repo.gh.branchSha(t);
    if (dev0 === null || dev0 === "") return `${t} ブランチがありません`;
    rc.log("INFO", `  対象の段階: ${t}（いちばん下の有効な段階）`);
    allowMainCommits.value = true; // main に、branches.txt の変更をマージする

    // 後始末の記録（書き込む前に登録する。途中で止まっても、終了時に戻す）
    let origPending = true; // main の branches.txt を、元の中身へ戻す必要があるか
    let openPr: string | null = null;
    const made: string[] = []; // 作ったブランチ
    // 実行前のブランチの一覧。sft が作ったブランチ（system-add-tier-*・system-remove-tier-*）は、途中で失敗しても、これとの差で見つけて、後始末する
    const beforeList = await repo.gh.branches();
    if (beforeList === null) return "ブランチの一覧を取得できません（実行前の状態を記録できないため、実行しません）";
    const before = new Set(beforeList);
    const devFiles: string[] = []; // 対象の段階に入った Hello World のファイル（実行前から有ったものは除く）
    const keep = new Set<string>();
    const okBranch = (b: string): boolean =>
        /^(system-(add|remove)-tier-(staging|develop)-[0-9]{14}|e2e-ts-[0-9]{6}b?)$/.test(b);
    const back = restore.add(`main の branches.txt・PR・ブランチ・${t} のファイル`, async () => {
        let ok = true;
        if (openPr !== null && !(await repo.prClose(openPr))) ok = false;
        // sft が作って、まだ記録していないブランチ（途中で失敗したとき）も、後始末の対象にする。名前の形式が合うものだけ
        for (const b of (await repo.gh.branches()) ?? []) {
            if (!before.has(b) && /^system-(add|remove)-tier-(staging|develop)-[0-9]{14}$/.test(b) && !made.includes(b))
                made.push(b);
        }
        for (const b of made) {
            const prs = await repo.gh.gh([
                "pr",
                "list",
                "-R",
                repo.repo,
                "--state",
                "open",
                "--head",
                b,
                "--json",
                "number",
                "--jq",
                ".[].number",
            ]);
            for (const n of (prs ?? "").split("\n").filter((x) => /^[0-9]+$/.test(x)))
                if (!(await repo.prClose(n))) ok = false;
        }
        for (const b of made) await repo.cancelPrRuns(b);
        if (origPending) {
            const now = await repo.gh.fileText("main", BRANCHES);
            if (
                now !== orig &&
                !(await repo.gh.filePut("main", BRANCHES, orig, "e2e: tier-switch の後始末（branches.txt を元に戻す）"))
            )
                ok = false;
        }
        for (const f of devFiles)
            if (
                !keep.has(f) &&
                !(await repo.gh.fileDelete(t, f, `e2e: tier-switch の後始末（${f.split("/").pop()} を消す）`))
            )
                ok = false;
        for (const b of made) {
            if (!okBranch(b)) {
                ok = false;
                continue;
            }
            if ((await s.state.hasBranch(b)) && !(await repo.gh.branchDelete(b))) ok = false;
        }
        return ok;
    });
    const prByHead = async (prefix: string): Promise<{ n: string; br: string } | null> => {
        const out = await repo.gh.gh([
            "pr",
            "list",
            "-R",
            repo.repo,
            "--state",
            "open",
            "--json",
            "number,headRefName",
            "--jq",
            `.[] | select(.headRefName | startswith("${prefix}")) | "\\(.number) \\(.headRefName)"`,
        ]);
        // 実行前からあるブランチの PR は、対象にしない
        const line = (out ?? "").split("\n").find((l) => l.trim() !== "" && !before.has(l.trim().split(" ")[1] ?? ""));
        if (line === undefined) return null;
        const [n, br] = line.trim().split(" ");
        return n !== undefined && br !== undefined ? { n, br } : null;
    };
    const tierIsListed = async (): Promise<boolean> =>
        ((await repo.gh.fileText("main", BRANCHES)) ?? "")
            .replace(/\r/g, "")
            .split("\n")
            .some((l) => l.trim() === t);
    const deleg = delegInput(rc, clone);

    // --- 1・2: 対象の段階を外す → PR をマージ ---
    if (
        !(await chk.chk(`sft project remove-tier ${t} が成功した`, () =>
            runOk(rc, "remove-tier", clone, ["project", "remove-tier", t], { input: `${deleg}Y\n`, tee: false }),
        ))
    )
        return null;
    await chk.chk("GitHub の設定を変えないことが表示された", () =>
        (rc.readFile(`${rc.tmp}/remove-tier.out`) ?? "").includes(
            "ブランチ・Secrets / Variables・Ruleset・Salesforce 組織は、変えません",
        ),
    );
    let pr = await prByHead(`system-remove-tier-${t}-`);
    if (!(await chk.chk("段階を外す PR ができた", () => pr !== null)) || pr === null) return null;
    made.push(pr.br);
    const rel0 = await repo.gh.latestPrRun("wf-release.yml", pr.br);
    if (!(await chk.chk("段階を外す PR をマージした", () => repo.prMerge((pr as { n: string }).n)))) return null;
    if (!(await chk.chk(`main の branches.txt から ${t} が消えた`, async () => !(await tierIsListed())))) return null;

    // --- 6: main へのマージで、対象の段階のブランチは変わらない（下りの伝播はしない）。マージで動く wf-release（対象なし）の完了を待つ ---
    const run1 = await repo.gh.waitPrRun("wf-release.yml", pr.br, rel0);
    if (!(await chk.chk("wf-release が完了した（段階を外す PR のマージ。リリース対象なし）", () => run1 !== null)))
        return null;
    const dev1 = (await repo.gh.branchSha(t)) ?? "";
    await chk.chk(`${t} の先頭が変わらない（伝播しない）`, () => dev1 !== "" && dev1 === dev0);

    // --- 3・4: 対象の段階への PR → 検証しない → マージ → リリースしない ---
    // 実行前から対象の段階に有る Hello World のファイル（run.ts のリリースの履歴）は、後始末で消さない
    for (const p of HELLO_SET.paths("all")) if ((await repo.gh.fileProbe(t, p)) !== "absent") keep.add(p); // 有るか判断できないときも、消さない側に倒す
    let br = `e2e-ts-${hms()}`;
    made.push(br);
    if (!(await chk.chk(`テスト用ブランチ（${br}）を ${t} から作った`, () => repo.gh.branchCreate(br, dev1))))
        return null;
    if (!(await chk.chk("リリース対象（Hello World）を、ブランチに追加した", () => putHello(s, br)))) return null;
    let b0 = await repo.gh.latestPrRun("wf-validate.yml", br);
    let prn = await repo.prCreate(br, `e2e: tier-switch（無効の ${t} へ）`, t);
    if (!(await chk.chk(`${t} への PR を作った`, () => prn !== null)) || prn === null) return null;
    openPr = prn;
    let v = await repo.gh.waitPrRun("wf-validate.yml", br, b0);
    if (!(await chk.chk(`wf-validate が完了した（無効の ${t} への PR）`, () => v !== null)) || v === null) return null;
    await chk.chk("wf-validate のログに「段階として無効」が出た", () => repo.gh.logHas(v as number, "段階として無効"));
    await chk.chk(
        "wf-validate の「デプロイ検証」が skipped（組織に検証のデプロイをしない）",
        async () => (await jobConclusion(s, v as number, "デプロイ検証")) === "skipped",
    );
    b0 = await repo.gh.latestPrRun("wf-release.yml", br);
    if (!(await chk.chk(`${t} への PR をマージした`, () => repo.prMerge(prn as string)))) return null;
    openPr = null;
    for (const p of HELLO_SET.paths("all")) devFiles.push(p); // 対象の段階に入った Hello World のファイルは、終了時に消す（実行前から有ったものを除く）
    devFiles.push(`sf-tools/release/${br}/deploy-target.txt`, `sf-tools/release/${br}/remove-target.txt`);
    const r1 = await repo.gh.waitPrRun("wf-release.yml", br, b0);
    if (!(await chk.chk(`wf-release が完了した（無効の ${t} へのマージ）`, () => r1 !== null)) || r1 === null)
        return null;
    await chk.chk("wf-release のログに「段階として無効」が出た", () => repo.gh.logHas(r1, "段階として無効"));
    await chk.chk(
        "wf-release の「リリース実行」が skipped（組織にリリースしない）",
        async () => (await jobConclusion(s, r1, "リリース実行")) === "skipped",
    );

    // --- 5: wf-release は、手動で実行できない（workflow_dispatch がない。PR を通らずに組織へ出す道はない。一方通行の決まり）---
    await chk.chk(`wf-release を ${t} で手動の実行できない（workflow_dispatch がない）`, async () => {
        // 通信の失敗を「できない」と取り違えないよう、ワークフローの定義に workflow_dispatch がないことも、読んで確かめる
        // コメント（雛形は「workflow_dispatch は、ない」と説明している）は除いて見る（`on: [push, workflow_dispatch]` の書き方も拾う）
        const def = await repo.gh.fileText("main", ".github/workflows/wf-release.yml");
        const trigger = hasDispatchTrigger(def ?? "");
        return def !== null && !trigger && (await repo.gh.dispatch("wf-release.yml", t)) === null;
    });

    // --- 7・8: 戻す（接続情報が残っているので、つなぎ直さない）→ PR をマージ ---
    if (
        !(await chk.chk(`sft project add-tier ${t}（つなぎ直さずに戻す）が成功した`, () =>
            runOk(rc, "add-tier", clone, ["project", "add-tier", t], { input: `${deleg}Y\nY\n`, tee: false }),
        ))
    )
        return null;
    await chk.chk("つなぎ直さなかった（ブラウザのログインなし）", () =>
        (rc.readFile(`${rc.tmp}/add-tier.out`) ?? "").includes("つなぎ直さずに、段階だけ戻します"),
    );
    pr = await prByHead(`system-add-tier-${t}-`);
    if (!(await chk.chk("段階を戻す PR ができた", () => pr !== null)) || pr === null) return null;
    made.push(pr.br);
    if (!(await chk.chk("段階を戻す PR をマージした", () => repo.prMerge((pr as { n: string }).n)))) return null;
    if (!(await chk.chk(`main の branches.txt に ${t} が戻った`, () => tierIsListed()))) return null;
    origPending = false; // 戻った（終了時に書き戻さない）

    // --- 9: 対象の段階への PR → また検証される ---
    const dev2 = (await repo.gh.branchSha(t)) ?? "";
    br = `e2e-ts-${hms()}b`;
    made.push(br);
    if (!(await chk.chk(`テスト用ブランチ（${br}）を ${t} から作った`, () => repo.gh.branchCreate(br, dev2))))
        return null;
    if (!(await chk.chk("リリース対象を、ブランチに追加した", () => putHello(s, br)))) return null;
    b0 = await repo.gh.latestPrRun("wf-validate.yml", br);
    prn = await repo.prCreate(br, `e2e: tier-switch（戻した ${t} へ）`, t);
    if (!(await chk.chk(`${t} への PR を作った（戻したあと）`, () => prn !== null)) || prn === null) return null;
    openPr = prn;
    v = await repo.gh.waitPrRun("wf-validate.yml", br, b0);
    if (!(await chk.chk(`wf-validate が完了した（戻した ${t} への PR）`, () => v !== null)) || v === null) return null;
    await chk.chk(
        `wf-validate の「デプロイ検証」が動いて成功した（${t} の組織で dry-run）`,
        async () => (await jobConclusion(s, v as number, "デプロイ検証")) === "success",
    );

    // 後始末（PR を閉じる・作ったブランチを消す・対象の段階に入れたファイルを消す）
    await chk.chk(`後始末をした（PR・ブランチ・${t} のファイル）`, () => back.now());
    return null;
}

export const TIER_SCENARIOS: Scenario[] = [
    {
        name: "tier-switch",
        desc: "段階の増減: 対象の段階を外す（検証・リリースが止まる）→ 戻す（また動く）。branches.txt の PR を、実際にマージする",
        writes: "main の branches.txt（PR のマージ。終了時に、元の中身に戻す）・対象の段階への PR・ブランチ e2e-ts-*・system-*-tier-*（終了時に消す）",
        run: tierSwitch,
    },
];
