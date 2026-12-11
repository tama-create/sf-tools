// tests/e2e/scn-oneway.ts - e2e のシナリオ: one-way（一方通行のリリースの決まり）
// tests/e2e/scenario.sh の scn_one_way の移し先（段階 6 の C。doc/stage6-plan.md。設計は doc/design/one-way-promotion-design.md 7 章）。
// 2 段階以上のリポジトリで動かす。P = いちばん下の有効な段階（2 段階なら staging・3 段階なら develop）、N = その次の段階（2 段階なら main・3 段階なら staging）。
//   1. 開発のブランチ（e2e-ow-時刻。main から作る）に Hello World を置き、P へ PR → wf-validate が成功 → マージ → wf-release が成功し、
//      PR の先端のコミットに、リリースの印（sf-tools/released-P。github-actions[bot]）が付く。P の組織にだけ、クラスができる
//   2. 積み重ね（R2）: deploy-target.txt から、クラスの本体を外して push → P へ PR → wf-validate が失敗する（抜けた部品が、ログに出る）。PR は閉じる
//   3. 順序（R1）: deploy-target.txt を戻して push（先端のコミットが変わり、P の印がない）→ N へ PR → wf-sequence の「順序チェック」が失敗し、⛔ のコメントが付く
//   4. 最後の守り: その PR を、そのままマージする（テスト用の組織は無料プランで、Ruleset がなく、マージできる）→ wf-release が
//      「一方通行の確認」で止める（組織へ出さない。N の組織にクラスがない・N の印が付かない・Slack に通知される）
//   後始末: P の組織のクラスを削除し、P・N のブランチに入れたファイル（実行前から有ったものは除く）を消し、PR を閉じ、ブランチを消す。
//   前提: P・N の組織が鍵一式にある・どちらの組織にも Hello World のクラスがない（あれば、実行できない。node tests/e2e/cleanup-cli.ts --yes で消す）
import { HELLO_SET, VERIFY_APEX_HELLO, VERIFY_APEX_HELLO_TEST } from "../../src/core/project/verify-gh.ts";
import { tierAvailable } from "./guards.ts";
import { apexCount, deleteApex } from "./remote.ts";
import type { Scenario, ScnEnv } from "./scenario-core.ts";
import { putHello } from "./scn-github.ts";
import { prepareShims } from "./scn-org.ts";
import { sfAdminLogin } from "./session.ts";

const hms = (): string => {
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, "0");
    return `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** ワークフローの実行の、ジョブの結果（success・skipped・failure など。なければ空） */
export async function jobConclusion(s: ScnEnv, runId: number, jobName: string): Promise<string> {
    const out = await s.repo.gh.gh([
        "run",
        "view",
        String(runId),
        "-R",
        s.repo.repo,
        "--json",
        "jobs",
        "--jq",
        `.jobs[] | select(.name == "${jobName}") | .conclusion`,
    ]);
    return (out ?? "").split("\n")[0]?.trim() ?? "";
}

/** その段階の組織の、Hello World のクラスの件数（取得できなければ null） */
export async function tierApexCount(s: ScnEnv, tier: string): Promise<number | null> {
    const { rc } = s;
    try {
        await sfAdminLogin(rc, tier);
    } catch {
        return null;
    }
    return apexCount({ ...rc, env: { ...rc.env, E2E_TIER: tier } }, VERIFY_APEX_HELLO);
}

/** main の branches.txt の、段階の一覧（取得できなければ null） */
export async function mainTiers(s: ScnEnv): Promise<string[] | null> {
    const text = await s.repo.gh.fileText("main", "sf-tools/config/branches.txt");
    return text === null
        ? null
        : text
              .replace(/\r/g, "")
              .split("\n")
              .map((l) => l.trim())
              .filter((l) => l !== "" && !l.startsWith("#"));
}

/** Slack の通知が成功したか（ログに、Slack の応答 ok:true がある） */
async function slackOk(s: ScnEnv, id: number): Promise<boolean> {
    const log = await s.repo.gh.log(id);
    return log?.split("\n").some((l) => /Slack (の応答|response)/.test(l) && l.includes('"ok":true')) === true;
}

const TEST_CLS = `force-app/main/default/classes/${VERIFY_APEX_HELLO_TEST}.cls`;

export async function oneWay(s: ScnEnv): Promise<string | null> {
    const { rc, repo, chk, restore, allowMainCommits } = s;
    const tiers = await mainTiers(s);
    if (tiers === null || !tiers.includes("staging"))
        return "2 段階以上（main + staging）のリポジトリではありません（main の branches.txt に staging がありません）";
    const p = tiers.includes("develop") ? "develop" : "staging";
    const n = p === "develop" ? "staging" : "main";
    if (!tierAvailable(rc.env, p) || !tierAvailable(rc.env, n))
        return `${p}・${n} の組織が、鍵一式にありません（bootstrap.ts --add-orgs で追加します）`;
    const prep = await prepareShims(s);
    if (prep !== null) return prep;
    for (const t of [p, n]) {
        const c = await tierApexCount(s, t);
        if (c !== 0)
            return `${t} の組織に、Hello World のクラスがある、または、件数を取得できません（node tests/e2e/cleanup-cli.ts --yes で消してください）`;
    }
    const sha = await repo.gh.branchSha("main");
    if (sha === null || sha === "") return "main の SHA を取得できません";
    rc.log("INFO", `  段階: ${p}（いちばん下）→ ${n}（次）`);
    allowMainCommits.value = true; // N が main のとき、main にマージする（後始末で、足したファイルを消す）
    const br = `e2e-ow-${hms()}`;

    // 後始末の記録（書き込む前に登録する。途中で止まっても、終了時に戻す）
    let openPr: string | null = null;
    let apexTier: string | null = null;
    const noted: { tier: string; path: string }[] = [];
    const noteFiles = async (tier: string): Promise<void> => {
        for (const path of [
            `sf-tools/release/${br}/deploy-target.txt`,
            `sf-tools/release/${br}/remove-target.txt`,
            ...HELLO_SET.paths("all"),
        ]) {
            // 実行前から有るものは、消さない。有るか判断できないとき（通信の失敗）も、消さない側に倒す（あるものを消さないため）
            if ((await repo.gh.fileProbe(tier, path)) === "absent") noted.push({ tier, path });
        }
    };
    const back = restore.add(`ブランチ ${br}・PR・${p} の組織のクラス・${p} と ${n} に入れたファイル`, async () => {
        if (!/^e2e-ow-[0-9]{6}$/.test(br)) throw new Error(`削除対象外のブランチ名です: ${br}`);
        let ok = true;
        if (openPr !== null && !(await repo.prClose(openPr))) ok = false;
        await repo.cancelPrRuns(br);
        if (apexTier !== null) {
            try {
                await sfAdminLogin(rc, apexTier);
                const c = await tierApexCount(s, apexTier);
                if (
                    c !== 0 &&
                    !(await deleteApex({ ...rc, env: { ...rc.env, E2E_TIER: apexTier } }, [
                        VERIFY_APEX_HELLO,
                        VERIFY_APEX_HELLO_TEST,
                    ]))
                )
                    ok = false;
            } catch {
                ok = false;
            }
        }
        for (const f of noted) {
            if (
                !(await repo.gh.fileDelete(
                    f.tier,
                    f.path,
                    `e2e: one-way の後始末（${f.path.split("/").pop()} を消す）`,
                ))
            )
                ok = false;
        }
        if ((await s.state.hasBranch(br)) && !(await repo.gh.branchDelete(br))) ok = false;
        return ok;
    });

    // --- 1. P へ、順序どおりにリリースする → 印が付く ---
    if (!(await chk.chk(`開発のブランチ（${br}）を main から作った`, () => repo.gh.branchCreate(br, sha)))) return null;
    await noteFiles(p);
    await noteFiles(n);
    if (!(await chk.chk("リリース対象と Hello World の Apex を、ブランチに追加した", () => putHello(s, br))))
        return null;
    let bSeq = await repo.gh.latestPrRun("wf-sequence.yml", br);
    let bVal = await repo.gh.latestPrRun("wf-validate.yml", br);
    let prn = await repo.prCreate(br, `e2e: one-way（${p} へ。順序どおり）`, p);
    if (!(await chk.chk(`${p} への PR を作った`, () => prn !== null)) || prn === null) return null;
    openPr = prn;
    const head1 = (await repo.prHeadSha(prn)) ?? "";
    if (p !== "develop") {
        // wf-sequence は、main・staging への PR だけで動く
        const sid = await repo.gh.waitPrRun("wf-sequence.yml", br, bSeq);
        await chk.chk(
            "wf-sequence が成功した（いちばん下の段階には、前の段階がない）",
            async () => sid !== null && (await repo.gh.conclusion(sid)) === "success",
        );
    }
    let vid = await repo.gh.waitPrRun("wf-validate.yml", br, bVal);
    if (
        !(await chk.chk(
            `wf-validate が成功した（${p} への PR）`,
            async () => vid !== null && (await repo.gh.conclusion(vid)) === "success",
        ))
    )
        return null;
    let bRel = await repo.gh.latestPrRun("wf-release.yml", br);
    apexTier = p; // マージの前に登録する（リリースされたら、終了時に、その組織から消す）
    if (!(await chk.chk(`${p} への PR をマージした`, () => repo.prMerge(prn as string)))) return null;
    openPr = null;
    let rid = await repo.gh.waitPrRun("wf-release.yml", br, bRel);
    if (
        !(await chk.chk(
            `wf-release が成功した（${p} の組織へリリース）`,
            async () => rid !== null && (await repo.gh.conclusion(rid)) === "success",
        ))
    )
        return null;
    await chk.chk(`PR の先端のコミット（${head1.slice(0, 7)}）に、リリースの印（sf-tools/released-${p}）が付いた`, () =>
        repo.releaseMarkOk(head1, p),
    );
    await chk.chk(`${p} の組織に、${VERIFY_APEX_HELLO} ができた`, async () => (await tierApexCount(s, p)) === 1);

    // --- 2. 積み重ね（R2）: 前に P へ出した部品を外す → P への PR の wf-validate が失敗する ---
    const putTarget = (text: string, msg: string): Promise<boolean> =>
        repo.gh.filePut(br, `sf-tools/release/${br}/deploy-target.txt`, text, msg);
    const testOnly = `[files]\n${TEST_CLS}\n\n[members]\n`;
    if (
        !(await chk.chk(`deploy-target.txt から、クラスの本体（${VERIFY_APEX_HELLO}.cls）を外して push した`, () =>
            putTarget(testOnly, "e2e: one-way（クラスの本体を外す）"),
        ))
    )
        return null;
    bVal = await repo.gh.latestPrRun("wf-validate.yml", br);
    prn = await repo.prCreate(br, `e2e: one-way（${p} へ。積み重ねの抜け）`, p);
    if (!(await chk.chk(`${p} への 2 回目の PR を作った`, () => prn !== null)) || prn === null) return null;
    openPr = prn;
    vid = await repo.gh.waitPrRun("wf-validate.yml", br, bVal);
    if (!(await chk.chk("wf-validate が完了した（積み重ねの抜け）", () => vid !== null)) || vid === null) return null;
    await chk.chk(
        "wf-validate が失敗した（前のリリースの部品が抜けている。成功してはいけない）",
        async () => (await repo.gh.conclusion(vid as number)) === "failure",
    );
    await chk.chk("ログに、積み重ねの決まり（R2）の違反が出た", () => repo.gh.logHas(vid as number, "[R2]"));
    await chk.chk(`ログに、抜けた部品（ApexClass:${VERIFY_APEX_HELLO}）が出た`, () =>
        repo.gh.logHas(vid as number, `ApexClass:${VERIFY_APEX_HELLO}`),
    );
    if (await chk.chk("積み重ねの抜けの PR を、マージせずに閉じた", () => repo.prClose(prn as string))) openPr = null;
    await repo.cancelPrRuns(br);

    // --- 3. 順序（R1）: P に出したあとに変えたコミットを、N へ出す → wf-sequence が失敗する ---
    if (
        !(await chk.chk(`deploy-target.txt を戻して push した（先端のコミットが変わる = ${p} の印がない）`, () =>
            putTarget(HELLO_SET.deployTarget(), "e2e: one-way（deploy-target を戻す）"),
        ))
    )
        return null;
    bSeq = await repo.gh.latestPrRun("wf-sequence.yml", br);
    prn = await repo.prCreate(br, `e2e: one-way（${n} へ。${p} に出していないコミット）`, n);
    if (!(await chk.chk(`${n} への PR を作った`, () => prn !== null)) || prn === null) return null;
    openPr = prn;
    const head3 = (await repo.prHeadSha(prn)) ?? "";
    await chk.chk(
        `先端のコミットが、${p} に出したものと違う（${head1.slice(0, 7)} → ${head3.slice(0, 7)}）`,
        () => head3 !== "" && head3 !== head1,
    );
    const sid = await repo.gh.waitPrRun("wf-sequence.yml", br, bSeq);
    if (!(await chk.chk(`wf-sequence が完了した（${n} への PR）`, () => sid !== null)) || sid === null) return null;
    await chk.chk(
        `wf-sequence の「順序チェック」が失敗した（${p} に出していないコミット。R1）`,
        async () => (await jobConclusion(s, sid, "順序チェック")) === "failure",
    );
    await chk.chk("ログに、順序の決まり（R1）の違反が出た", () => repo.gh.logHas(sid, "[R1]"));
    await chk.chk("PR の会話欄に、⛔（一方通行の決まりにより、マージできません）のコメントが付いた", () =>
        repo.commentHas(prn as string, "一方通行の決まりにより"),
    );

    // --- 4. 最後の守り: 止められた PR を、そのままマージする → wf-release が組織へ出さない ---
    await repo.cancelPrRuns(br); // 走っている検証（wf-validate）を止めてから、マージする（マージのあとは、wf-release を止めないよう、取り消さない）
    bRel = await repo.gh.latestPrRun("wf-release.yml", br);
    if (
        !(await chk.chk("止められた PR を、そのままマージした（Ruleset がない組織での、うっかりのマージ）", () =>
            repo.prMerge(prn as string),
        ))
    )
        return null;
    openPr = null;
    rid = await repo.gh.waitPrRun("wf-release.yml", br, bRel);
    if (!(await chk.chk(`wf-release が完了した（${n} へのマージ）`, () => rid !== null)) || rid === null) return null;
    await chk.chk(
        "wf-release が失敗した（一方通行の確認で止めた。成功してはいけない）",
        async () => (await repo.gh.conclusion(rid as number)) === "failure",
    );
    await chk.chk("wf-release のログに、順序の決まり（R1）の違反が出た", () => repo.gh.logHas(rid as number, "[R1]"));
    // Slack の応答の JSON は、日本語がエスケープされた形になるため、止めたときの絵文字（:no_entry:。成功は :white_check_mark:）で見分ける
    await chk.chk("止めたことが、Slack の通知の文面になった（:no_entry:。リリースを止めました）", () =>
        repo.gh.logHas(rid as number, ":no_entry:"),
    );
    await chk.chk("Slack への通知が成功した（ok:true）", () => slackOk(s, rid as number));
    await chk.chk(
        `${n} の組織に、${VERIFY_APEX_HELLO} がない（組織へ出していない）`,
        async () => (await tierApexCount(s, n)) === 0,
    );
    await chk.chk(`先端のコミットに、${n} のリリースの印が付いていない`, () => repo.releaseMarkAbsent(head3, n));

    // 後始末（P の組織のクラス・P と N に入れたファイル・ブランチ）
    await chk.chk(`後始末をした（${p} の組織のクラス・${p} と ${n} に入れたファイル・ブランチ）`, () => back.now());
    await chk.chk(`${p} の組織から、${VERIFY_APEX_HELLO} が消えた`, async () => (await tierApexCount(s, p)) === 0);
    return null;
}

export const ONEWAY_SCENARIOS: Scenario[] = [
    {
        name: "one-way",
        desc: "一方通行のリリース: P へ順序どおり → 印・積み重ね（R2）の抜けで検証失敗・順序（R1）違反で PR が止まる・そのままマージしても組織へ出さない",
        writes: "ブランチ e2e-ow-*・PR・P の組織の Hello World のクラス・P と N のブランチの Hello World のファイル（N が main のときは main へのマージを含む。終了時に、元へ戻す）",
        run: oneWay,
    },
];
