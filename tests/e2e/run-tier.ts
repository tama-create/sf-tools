// tests/e2e/run-tier.ts - e2e の通し検証の第 3 段: --add-tier（管理者用のクローン = admin ブランチから、staging を追加する）の確認
// 新しく作った 1 層のリポジトリに、staging の段階を足す。確認すること: 実行できる（組織への接続・Secret / Variable・ブランチ・PR）、
// 終わったあとも admin ブランチにいる（main に居座らない）、main へ直接 push していない。そのあと、管理者と同じく PR をマージし、
// staging が段階として有効になる（main の branches.txt に入る。staging のブランチは、そのマージで変わらない = 伝播しない）ことを確かめる
// （--no-actions のときは、マージしない）。Hello World の確認のあとに行う（先に行うと、リポジトリが 2 層になり、リリースの確認の対象が変わるため）
import { nativePath } from "./guards.ts";
import { runOk } from "./run-core.ts";
import { type HelloEnv, runOkOrRetry } from "./run-hello.ts";
import { makeAddTierInput, toStdin } from "./run-input.ts";
import { delegInput, gitOut } from "./run-project.ts";

/**
 * --add-tier staging の確認。入力は makeAddTierInput（run-input.ts。ログイン先の 1 = login.salesforce.com。e2e では、認証 URL で
 * ログインするため、選んだ URL は使われない）。管理者用のクローンに、固定した版が入っていなければ、最初に、npm ci の確認（Y）が出る
 */
export async function addTierCheck(h: HelloEnv): Promise<void> {
    const { rc, chk, repo, state, info, opts } = h;
    const t = "staging";
    const sfx = "STG";
    const clone = `${info.work}/admin/${info.repoName}`;
    const git = (...a: string[]): Promise<string | null> => gitOut(rc, clone, a, nativePath);
    const branchIsAdmin = async (): Promise<boolean> => (await git("symbolic-ref", "--short", "HEAD")) === "admin";
    const title = `chore: ${t} tier を追加`;
    rc.log("HEADER", `--add-tier ${t}（管理者用のクローン = admin ブランチから実行）`);
    const mainBefore = await state.branchSha("main");
    await chk.chk("add-tier: 実行前、管理者用のクローンは admin ブランチにいる", branchIsAdmin);
    if (
        !(await chk.chk(`add-tier: sft project add-tier ${t} が成功した（組織への接続・ブランチ・PR）`, () =>
            runOk(rc, "sft-add-tier", clone, ["project", "add-tier", t], {
                input: `${delegInput(rc, clone)}${toStdin(makeAddTierInput())}`,
                env: { SFT_SECRET_STDIN: "1" },
            }),
        ))
    )
        return;
    await chk.chk("add-tier: 終わったあとも、admin ブランチにいる（main に居座らない）", branchIsAdmin);
    await chk.chk(`add-tier: GitHub に ${t} ブランチができた`, () => state.hasBranch(t));
    await chk.chk(`add-tier: Secret SF_CONSUMER_KEY_${sfx} が登録された`, () =>
        state.hasSecret(`SF_CONSUMER_KEY_${sfx}`),
    );
    await chk.chk(`add-tier: Variable SF_USERNAME_${sfx} が登録された`, () => state.hasVariable(`SF_USERNAME_${sfx}`));
    await chk.chk(`add-tier: Variable SF_INSTANCE_URL_${sfx} が登録された`, () =>
        state.hasVariable(`SF_INSTANCE_URL_${sfx}`),
    );
    await chk.chk("add-tier: branches.txt を更新する PR が作られた", () => state.hasOpenPrTitled(title));
    await chk.chk(
        "add-tier: main へ、直接 push していない（PR を作るだけ）",
        async () => (await state.branchSha("main")) === mainBefore && mainBefore !== "",
    );
    // 管理者と同じく、PR をマージする（段階は、main の branches.txt に入って、はじめて有効になる。doc/design/tier-scaling-design.md 3.2）。
    //   マージしないと、staging は無効のまま（検証・リリースが止まる）。--no-actions のときは、ワークフローの完了を待てないため、マージしない
    if (opts.noActions) {
        rc.log("INFO", "  add-tier: PR のマージを省略しました（--no-actions）。");
        return;
    }
    const pr = await state.openPrTitled(title);
    if (!(await chk.chk("add-tier: PR の番号が分かった", () => pr !== null)) || pr === null) return;
    const bRel = await repo.gh.latestPrRun("wf-release.yml", pr.branch);
    const stgBefore = await state.branchSha(t); // マージのあと、変わらないこと = 伝播しないことを確かめる
    if (!(await chk.chk("add-tier: PR をマージした（管理者の操作と同じ）", () => repo.prMerge(pr.number)))) return;
    await chk.chk(`add-tier: main の branches.txt に ${t} が入った`, () => state.mainBranchesHas(t));
    // マージで動く wf-release（リリース対象のフォルダがないため、スキップして成功）の完了を待つ（このあとのシナリオと重ならないように）
    const rid = await repo.gh.waitPrRun("wf-release.yml", pr.branch, bRel);
    if ((await chk.chk("add-tier: マージ後の wf-release が実行され、完了した", () => rid !== null)) && rid !== null)
        await chk.chk("add-tier: マージ後の wf-release が成功した（リリース対象なしでスキップ）", () =>
            runOkOrRetry(h, rid, "add-tier: wf-release"),
        );
    await chk.chk(`add-tier: マージのあとも、${t} のブランチの先頭が変わらない（main からの伝播はしない）`, () =>
        state.branchUnchanged(t, stgBefore),
    );
}
