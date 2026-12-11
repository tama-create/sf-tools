// tests/e2e/run-hello.ts - e2e の通し検証の第 2 段: Hello World の Apex を、PR 経由でリリースし、続けて削除する（sft の本来の機能の通し）
// tests/e2e/run.sh の _hello_flow・_hello_local_job・_hello_pr_flow・_sequence_pr_check・_run_ok などの移し先（段階 6 の C。doc/stage6-plan.md）。
// 開発者の作業を、sft のコマンドで再現する（通常の運用と同じ道）:
//   sft job（ブランチ作成・clone・接続・準備）→ ファイルを書く → sft dryrun（ローカルの検証）→ sft push（commit・push）→ gh で PR → wf-validate → マージ → wf-release
// 段階（develop → staging → main）の数だけ、同じブランチから、段階ごとの PR を出す。各段階の組織にだけ、クラスができることを確かめる。
// 失敗した手順があれば、そこで止める（残ったクラスは、後掃除で削除される）。
import { HELLO_SET, VERIFY_APEX_HELLO, VERIFY_APEX_HELLO_TEST } from "../../src/core/project/verify-gh.ts";
import type { E2eRepo } from "./github.ts";
import { nativePath } from "./guards.ts";
import { apexCount, deleteApex, listTargetApex } from "./remote.ts";
import type { RepoState } from "./repo-state.ts";
import { formatRunFailure } from "./report.ts";
import { type Checker, execSft, runOk, runRefused, showFileTail } from "./run-core.ts";
import { type ProjectInfo, type RunCtx, type RunOpts, suffixOf } from "./run-project.ts";
import { sfAdminLogin } from "./session.ts";

export type HelloEnv = {
    rc: RunCtx;
    chk: Checker;
    repo: E2eRepo;
    state: RepoState;
    info: ProjectInfo;
    opts: RunOpts;
    /** リリースの順（develop → staging → main）の段階 */
    tiers: readonly string[];
    /** 経過時間の表示 */
    elapsed: (label: string) => void;
    /** 再実行で成功したワークフローの数（結果に表示する） */
    flaky: { count: number };
    /** ジョブ名（= ブランチ名） */
    jobRelease: string;
    jobDelete: string;
};

const tag = (h: HelloEnv, tier: string): string => (h.tiers.length > 1 ? `（${tier} の組織）` : "");
const tierCtx = (h: HelloEnv, tier: string): RunCtx => ({ ...h.rc, env: { ...h.rc.env, E2E_TIER: tier } });

/** 段階の組織への、管理用ログイン（問い合わせ用）ができたか */
export async function adminLoginOk(h: HelloEnv, tier: string): Promise<boolean> {
    try {
        await sfAdminLogin(tierCtx(h, tier), tier);
        return true;
    } catch {
        return false;
    }
}

/** 段階の組織にある、そのクラスの件数が、期待どおりか */
export async function apexIs(h: HelloEnv, tier: string, name: string, want: number): Promise<boolean> {
    return (await apexCount(tierCtx(h, tier), name)) === want;
}

/** --resume: 前回の残りの Hello World の Apex クラスが、組織にあれば、削除する（名前が完全に一致するものだけ。なければ、何もしない） */
export async function resumeCleanApex(h: HelloEnv, tier: string): Promise<boolean> {
    const c = tierCtx(h, tier);
    const names = await listTargetApex(c, VERIFY_APEX_HELLO, VERIFY_APEX_HELLO_TEST);
    if (names === null) return false;
    if (names.length === 0) return true;
    h.rc.log("WARNING", `  前回の残りの Apex クラスがあります。削除します: ${names.join(" ")}`);
    return deleteApex(c, names);
}

/** 失敗したワークフローの実行の、失敗したステップのログ（末尾）を表示する（鍵一式の値は伏せる）。後掃除でリポジトリが消えると、原因を追えなくなるため */
export async function showRunFailure(h: HelloEnv, id: number, label: string): Promise<void> {
    const n = Number(h.rc.env.E2E_FAIL_LOG_LINES ?? "40") || 40;
    h.rc.log("WARNING", `${label}: 失敗したステップのログ（末尾 ${n} 行）:`);
    const raw = await h.repo.gh.gh(["run", "view", String(id), "-R", h.repo.repo, "--log-failed"]);
    const lines = raw === null ? [] : formatRunFailure(raw, n, h.rc.env);
    if (lines.length === 0) {
        h.rc.log("WARNING", `  （ログを取得できませんでした。実行 ID: ${id}）`);
        return;
    }
    for (const l of lines) h.rc.log("WARNING", `    ${l}`);
}

/**
 * ワークフローの実行が成功したか。失敗したら、ログを表示し、1 回だけ再実行する（一時的な失敗への対策）。
 * 再実行で成功したら、成功（警告を表示し、flaky に数える）。再実行でも失敗したら、失敗
 */
export async function runOkOrRetry(h: HelloEnv, id: number, label: string): Promise<boolean> {
    if ((await h.repo.gh.conclusion(id)) === "success") return true;
    await showRunFailure(h, id, label);
    h.rc.log(
        "WARNING",
        `${label}: 失敗しました。一時的な失敗（Salesforce・通信側）の可能性があるため、1 回だけ再実行します（gh run rerun --failed）。`,
    );
    if (!(await h.repo.gh.rerunAndWait(id))) {
        h.rc.log("ERROR", `${label}: 再実行できなかった、または、完了しませんでした。`);
        return false;
    }
    if ((await h.repo.gh.conclusion(id)) === "success") {
        h.flaky.count++;
        h.rc.log(
            "WARNING",
            `${label}: 再実行で成功しました。一時的な失敗だった可能性があります（最初の失敗のログは、上に表示しています）。`,
        );
        return true;
    }
    h.rc.log("ERROR", `${label}: 再実行でも失敗しました。`);
    await showRunFailure(h, id, `${label}（再実行後）`);
    return false;
}

// ------------------------------------------------------------------------------
// ローカルの作業（sft job → ファイル → sft dryrun → sft push）
// ------------------------------------------------------------------------------

/** リリース: クラスと deploy-target.txt を書く（remove-target.txt は雛形のまま） */
export function writeRelease(rc: RunCtx, repoDir: string, job: string): void {
    for (const p of HELLO_SET.paths("all")) rc.writeFile(`${nativePath(repoDir)}/${p}`, HELLO_SET.content(p) ?? "");
    rc.writeFile(`${nativePath(repoDir)}/sf-tools/release/${job}/deploy-target.txt`, HELLO_SET.deployTarget());
}

/** 削除: remove-target.txt を書く（deploy-target.txt は雛形のまま） */
export function writeRemove(rc: RunCtx, repoDir: string, job: string): void {
    rc.writeFile(`${nativePath(repoDir)}/sf-tools/release/${job}/remove-target.txt`, HELLO_SET.removeTarget("stage1"));
}

/** ファイルを書く（書けなければ例外 → 確認の失敗になる） */
function writeThen(
    write: (rc: RunCtx, repoDir: string, job: string) => void,
    rc: RunCtx,
    repoDir: string,
    job: string,
): boolean {
    write(rc, repoDir, job);
    return true;
}

/** push した内容（手元の HEAD）が、GitHub のブランチの先頭と一致するか。どちらかが読めなければ、一致とみなさない */
export async function pushedToRemote(h: HelloEnv, repoDir: string, branch: string): Promise<boolean> {
    const git = async (args: string[]): Promise<string> => {
        const r = await h.rc.run("git", ["-C", nativePath(repoDir), ...args], { timeoutMs: 120_000 }).catch(() => null);
        return r !== null && r.code === 0 ? r.stdout.trim() : "";
    };
    const local = await git(["rev-parse", "HEAD"]);
    const remote = (await git(["ls-remote", "origin", `refs/heads/${branch}`])).split(/\s+/)[0] ?? "";
    return local !== "" && local === remote;
}

/**
 * ジョブの開始から push まで（同じブランチから、段階ごとに PR を出すため、1 回）。失敗したら false（続きの手順は進めない）。
 */
export async function localJob(
    h: HelloEnv,
    label: string,
    job: string,
    message: string,
    write: (rc: RunCtx, repoDir: string, job: string) => void,
    expectTests: boolean,
): Promise<boolean> {
    const { rc, chk, info } = h;
    const repoDir = `${info.work}/${job}/${info.repoName}`;
    const alias = rc.env.E2E_JOB_ALIAS ?? "e2e-job";
    // ① sft job: ジョブ名（--name）・確認（Y）・固定した版を npm ci で入れる確認（Y。新しいクローンには、最初は入っていない）。
    //   入れたあと、sft は、同じプロセスのまま、中の版に引き継ぐ。このとき、先に読み込まれた入力の残りが失われる（人が端末で打つときは、起きない）ため、
    //   ここの入力は、ここまで。組織のエイリアスの質問は、入力が尽きて、中断（終了コード 1）になる。作成と版の導入ができたことを、確かめる
    const pinned = `${repoDir}/sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js`;
    await execSft(rc, `sft-job-${job}`, info.work, ["job", "--name", job, ...info.jobArgs], { input: "Y\nY\n" });
    if (
        !(await chk.chk(
            `${label}: sft job で、ジョブ（ブランチ ${job}）を作り、clone し、固定した版を入れた`,
            () => rc.fs.kind(nativePath(pinned)) === "file",
        ))
    ) {
        showFileTail(rc, `${rc.tmp}/sft-job-${job}.out`, `sft-job-${job}`);
        return false;
    }
    // ② クローンの中で sft（引数なし）: 組織のエイリアス・ログイン先（2。e2e では、認証 URL でログインするため、選んだ URL は使われない）。
    //   接続 → VS Code（差し替え）→ 手元の準備（フック設置・release フォルダ）→ ランチャー（入力が尽きて終わる）
    if (
        !(await chk.chk(`${label}: sft（クローンの中）で、組織に接続し、手元の準備をした`, () =>
            runOk(rc, `sft-start-${job}`, repoDir, [], { input: `${alias}\n2\n` }),
        ))
    )
        return false;
    if (
        !(await chk.chk(
            `${label}: Git フック（pre-push）が設置された`,
            () => rc.fs.kind(nativePath(`${repoDir}/.git/hooks/pre-push`)) === "file",
        ))
    ) {
        // フックがなくても、続きの確認は進める（push の確認で、わかる）
    }
    if (
        !(await chk.chk(
            `${label}: リリース管理フォルダ release/${job}/ が用意された（雛形）`,
            () =>
                rc.fs.kind(nativePath(`${repoDir}/sf-tools/release/${job}/deploy-target.txt`)) === "file" &&
                rc.fs.kind(nativePath(`${repoDir}/sf-tools/release/${job}/remove-target.txt`)) === "file",
        ))
    )
        return false;
    if (!(await chk.chk(`${label}: ファイルを書いた`, () => writeThen(write, rc, repoDir, job)))) return false;
    if (
        !(await chk.chk(`${label}: sft dryrun で、ローカルから検証できた`, () =>
            runOk(rc, `sft-dryrun-${job}`, repoDir, ["dryrun", "--no-open"]),
        ))
    )
        return false;
    if (expectTests) {
        if (
            !(await chk.chk(`${label}: sft dryrun が、@isTest のクラスを検出した（--tests の指定）`, () =>
                (rc.readFile(`${rc.tmp}/sft-dryrun-${job}.out`) ?? "").includes("テストクラス合計: 1件"),
            ))
        )
            return false;
    }
    // コミットメッセージは、-m のファイルで渡す（VS Code を開かない）。push の最後の「次の段階への PR を出すか」には、N と答える
    const msgFile = `${rc.tmp}/commit-msg-${job}.txt`;
    rc.writeFile(msgFile, `${message}\n`);
    if (
        !(await chk.chk(`${label}: sft push で、commit と push ができた`, () =>
            runOk(rc, `sft-push-${job}`, repoDir, ["push", "-m", msgFile], { input: "N\n" }),
        ))
    )
        return false;
    await chk.chk(`${label}: push した内容が、GitHub のブランチ ${job} に届いている`, () =>
        pushedToRemote(h, repoDir, job),
    );
    return true;
}

// ------------------------------------------------------------------------------
// PR の流れ
// ------------------------------------------------------------------------------

/** 一方通行の順序チェックを確かめる段階か（2 層以上で、wf-sequence.yml があるとき。リポジトリの状態から決める） */
export type PrFlowOpts = { seqCheck: boolean };

/**
 * PR の作成 → wf-validate → マージ → wf-release → リリースの印。成功したら、wf-release の実行 ID を返す。失敗したら null。
 * 同じブランチから段階ごとに PR を出すため、PR を作る前の最新の実行 ID を覚え、それより新しい実行だけを、この PR の実行とみなす
 */
export async function prFlow(
    h: HelloEnv,
    label: string,
    branch: string,
    title: string,
    base: string,
    o: PrFlowOpts,
): Promise<number | null> {
    const { chk, repo } = h;
    const bSeq = await repo.gh.latestPrRun("wf-sequence.yml", branch);
    const bVal = await repo.gh.latestPrRun("wf-validate.yml", branch);
    const bRel = await repo.gh.latestPrRun("wf-release.yml", branch);
    const prn = await repo.prCreate(branch, title, base);
    if (!(await chk.chk(`${label}: PR を作成した`, () => prn !== null)) || prn === null) return null;
    const head = await repo.prHeadSha(prn);
    // wf-sequence（順序チェック。main・staging への PR だけで起動する）: 順序どおりなので、成功し、⛔ のコメントは付かない
    if (o.seqCheck && (base === "main" || base === "staging")) {
        const sid = await repo.gh.waitPrRun("wf-sequence.yml", branch, bSeq);
        if (
            (await chk.chk(`${label}: wf-sequence（順序チェック）が実行され、完了した`, () => sid !== null)) &&
            sid !== null
        ) {
            await chk.chk(
                `${label}: wf-sequence が成功した（順序どおり）`,
                async () => (await repo.gh.conclusion(sid)) === "success",
            );
            await chk.chk(`${label}: 順序どおりなので、PR に ⛔ のコメント（sf-tools:sequence）が付かない`, () =>
                repo.commentAbsent(prn, "sf-tools:sequence"),
            );
        }
    }
    const vid = await repo.gh.waitPrRun("wf-validate.yml", branch, bVal);
    if (!(await chk.chk(`${label}: wf-validate（検証）が実行され、完了した`, () => vid !== null)) || vid === null)
        return null;
    if (
        !(await chk.chk(`${label}: wf-validate が成功した（失敗したら、1 回だけ再実行）`, () =>
            runOkOrRetry(h, vid, `${label}: wf-validate`),
        ))
    )
        return null;
    if (!(await chk.chk(`${label}: PR をマージした`, () => repo.prMerge(prn)))) return null;
    const rid = await repo.gh.waitPrRun("wf-release.yml", branch, bRel);
    if (!(await chk.chk(`${label}: wf-release が実行され、完了した`, () => rid !== null)) || rid === null) return null;
    if (
        !(await chk.chk(`${label}: wf-release が成功した（失敗したら、1 回だけ再実行）`, () =>
            runOkOrRetry(h, rid, `${label}: wf-release`),
        ))
    )
        return null;
    // リリースの印（commit status: sf-tools/released-<段階>）が、PR の先端のコミットに付いた（次の段階の PR の、順序の確認が見る）
    await chk.chk(
        `${label}: リリースの印（sf-tools/released-${base}。github-actions[bot]）が、PR の先端のコミット（${(head ?? "").slice(0, 7)}）に付いた`,
        () => (head === null ? false : repo.releaseMarkOk(head, base)),
    );
    return rid;
}

/**
 * wf-sequence の、順序を守らない PR への動きの確認（2 層以上）。PR は、マージせずに閉じる（段階を飛び越えた変更を、組織に入れないため）。
 * 確認: wf-sequence が実行され、期待どおりの結果になる / PR の会話欄に、目印と文言のコメントが付く / Slack への通知が成功する
 */
export async function sequencePrCheck(
    h: HelloEnv,
    label: string,
    head: string,
    base: string,
    title: string,
    want: string,
    text: string,
): Promise<void> {
    const { chk, repo } = h;
    const bSeq = await repo.gh.latestPrRun("wf-sequence.yml", head);
    const prn = await repo.prCreate(head, title, base);
    if (!(await chk.chk(`${label}: PR を作成した`, () => prn !== null)) || prn === null) return;
    const sid = await repo.gh.waitPrRun("wf-sequence.yml", head, bSeq);
    if ((await chk.chk(`${label}: wf-sequence が実行され、完了した`, () => sid !== null)) && sid !== null) {
        await chk.chk(
            `${label}: wf-sequence の結果が ${want} だった`,
            async () => (await repo.gh.conclusion(sid)) === want,
        );
        await chk.chk(`${label}: PR の会話欄に、⛔ のコメント（sf-tools:sequence）が付いた`, () =>
            repo.commentHas(prn, "sf-tools:sequence"),
        );
        await chk.chk(`${label}: コメントの文言が正しい（${text}）`, () => repo.commentHas(prn, text));
        await chk.chk(`${label}: Slack への通知が成功した（ok:true）`, () => repo.gh.logHas(sid, '"ok":true'));
    }
    const bRel = await repo.gh.latestPrRun("wf-release.yml", head);
    await chk.chk(`${label}: PR を、マージせずに閉じた`, () => repo.prClose(prn));
    await repo.cancelPrRuns(head); // 走り出した検証（wf-validate）を止める（取り消せなくても、続ける）
    // PR を閉じても wf-release が起動する（対象なしで、すぐ終わる）。一覧に出るのが遅れると、同じブランチの次の PR の実行の基準（latestPrRun）に
    // 入らず、次の PR の wf-release と取り違える（実機 2026-12-12: 印・ログイン・Slack・クラスの 4 件が、誤って失敗した）。ここで待ち切る
    await repo.gh.waitPrRun("wf-release.yml", head, bRel);
}

// ------------------------------------------------------------------------------
// 通し
// ------------------------------------------------------------------------------

/** wf-release の Slack 通知が成功したか（ログに、Slack の応答 ok:true がある。見出しは「Slack の応答:」） */
export async function slackOk(h: HelloEnv, id: number): Promise<boolean> {
    const log = await h.repo.gh.log(id);
    return log?.split("\n").some((l) => /Slack (の応答|response)/.test(l) && l.includes('"ok":true')) === true;
}

/** リポジトリに保存された組織の ID（SF_ORG_ID_*）が、鍵一式のテスト用組織の ID と一致するか（管理用ログイン済みであること） */
export async function orgIdMatches(h: HelloEnv, tier: string): Promise<boolean> {
    const have =
        (await h.repo.gh.gh(["variable", "get", `SF_ORG_ID_${suffixOf(tier)}`, "-R", h.repo.repo]))?.replace(
            /\r/g,
            "",
        ) ?? "";
    const r = await h.rc
        .run("sf", ["org", "display", "--target-org", tierAliasOf(tier), "--json"], { timeoutMs: 120_000 })
        .catch(() => null);
    let want = "";
    try {
        want = ((JSON.parse(r?.stdout ?? "{}") as { result?: { id?: string } }).result?.id ?? "").toString();
    } catch {
        want = "";
    }
    return have !== "" && want !== "" && have.slice(0, 15) === want.slice(0, 15);
}

function tierAliasOf(tier: string): string {
    return tier === "staging"
        ? "sf-tools-e2e-admin-stg"
        : tier === "develop"
          ? "sf-tools-e2e-admin-dev"
          : "sf-tools-e2e-admin";
}

/** main へのマージのあと、環境ブランチ（staging・develop）の先頭が変わらないことを確かめるため、マージの前に覚える */
async function envShas(h: HelloEnv): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const t of h.tiers) out[t] = await h.state.branchSha(t);
    return out;
}

/**
 * Hello World のリリースと削除の通し。失敗した手順があれば、そこで止める（return）。
 * 段階ごとに、PR → wf-validate → マージ → wf-release。上流（develop）から main の順。各段階の組織にだけ、クラスができる
 */
export async function helloFlow(h: HelloEnv, resume: boolean): Promise<void> {
    const { rc, chk, tiers, info } = h;
    const n = tiers.length;
    // wf-sequence の確認は、段階が 2 つ以上あり、リポジトリに wf-sequence.yml があるときだけ（1 層では、前の段階がなく、順序チェックが成り立たない）
    const seqCheck = n >= 2 && (await h.state.hasWorkflow("wf-sequence.yml"));
    for (const t of tiers)
        if (
            !(await chk.chk(`Hello World: Salesforce への管理用ログイン（問い合わせ用）${tag(h, t)}ができた`, () =>
                adminLoginOk(h, t),
            ))
        )
            return;
    if (resume) {
        for (const t of tiers)
            if (
                !(await chk.chk(`Hello World: 前回の残りの Apex クラスを、確認した（あれば削除）${tag(h, t)}`, () =>
                    resumeCleanApex(h, t),
                ))
            )
                return;
    }
    for (const t of tiers)
        if (
            !(await chk.chk(`Hello World: リリース前は、Salesforce にクラスがない${tag(h, t)}`, () =>
                apexIs(h, t, VERIFY_APEX_HELLO, 0),
            ))
        )
            return;

    // ジョブの開始から push まで（1 回。同じブランチから、段階ごとに PR を出す）
    if (!(await localJob(h, "リリース", h.jobRelease, "e2e: Hello World をリリース", writeRelease, true))) return;

    // wf-sequence: 前の段階に、まだ出していないコミットを、main へ PR で出す（順序外）→ 失敗する（一方通行の決まり R1）。マージはしない
    if (seqCheck) {
        rc.log("HEADER", "wf-sequence: 順序外の PR（前の段階に出さずに、main へ）");
        await sequencePrCheck(
            h,
            "wf-sequence（順序外）",
            h.jobRelease,
            "main",
            "e2e: wf-sequence の順序外の確認（マージしない）",
            "failure",
            "一方通行の決まりにより",
        );
        h.elapsed("wf-sequence（順序外）の確認の終了");
    }

    let before: Record<string, string> = {};
    let lastRelease: number | null = null;
    for (let i = 0; i < n; i++) {
        const t = tiers[i] as string;
        const lbl = n > 1 ? `リリース（${t}）` : "リリース";
        // main へのマージの前に、環境ブランチの先頭を覚える（マージのあと、変わらないこと = 下りの伝播がないことを確かめる）
        if (t === "main") before = await envShas(h);
        const rid = await prFlow(h, lbl, h.jobRelease, "e2e: Hello World をリリース", t, { seqCheck });
        if (rid === null) return;
        lastRelease = rid;
        if (n > 1) h.elapsed(`${lbl}の終了`);
        await chk.chk(
            `wf-release: Salesforce 組織へのログインが成功した`,
            async () => (await h.repo.gh.stepConclusion(rid, "Salesforce 組織にログイン")) === "success",
        );
        await chk.chk(
            "wf-release: 自動化ツール（sft）の取得（npm ci）が成功した",
            async () => (await h.repo.gh.stepConclusion(rid, "自動化ツール（sft）を入れる")) === "success",
        );
        await chk.chk("wf-release: Slack への通知が成功した（ok:true）", () => slackOk(h, rid));
        // この段階の組織に、クラスができたこと。先の段階の組織には、まだ入っていないこと（意図した組織にだけ入る）
        if (
            !(await chk.chk(`リリース後: Salesforce への管理用ログイン（問い合わせ用）をやり直した${tag(h, t)}`, () =>
                adminLoginOk(h, t),
            ))
        )
            return;
        await chk.chk(`リリース後: Salesforce に ${VERIFY_APEX_HELLO} ができた${tag(h, t)}`, () =>
            apexIs(h, t, VERIFY_APEX_HELLO, 1),
        );
        await chk.chk(`リリース後: Salesforce に ${VERIFY_APEX_HELLO_TEST} ができた${tag(h, t)}`, () =>
            apexIs(h, t, VERIFY_APEX_HELLO_TEST, 1),
        );
        for (let j = i + 1; j < n; j++) {
            const later = tiers[j] as string;
            // 管理用ログインをやり直してから調べる（sft の起動の sf org logout が、同じユーザーの別名を消すことがあるため）
            await chk.chk(
                `リリース後: まだ、${later} の組織には、${VERIFY_APEX_HELLO} が入っていない（意図した組織にだけ入る）`,
                async () => (await adminLoginOk(h, later)) && (await apexIs(h, later, VERIFY_APEX_HELLO, 0)),
            );
        }
        // 最初の段階（develop など）をリリースしたあと、その環境ブランチから main へ、直接 PR を出す（許可されない）→ 失敗する。マージはしない
        if (i === 0 && seqCheck) {
            rc.log("HEADER", `wf-sequence: 環境ブランチからの直接の PR（${t} → main）`);
            await sequencePrCheck(
                h,
                `wf-sequence（${t} → main）`,
                t,
                "main",
                "e2e: wf-sequence の環境ブランチからの PR の確認（マージしない）",
                "failure",
                "環境ブランチからの PR は、許可されていません",
            );
            h.elapsed("wf-sequence（環境ブランチからの PR）の確認の終了");
        }
    }
    h.elapsed("リリース側（sft job → PR → wf-release）の終了");
    void lastRelease;

    // main へのマージのあと、staging・develop のブランチは変わらない（下りの伝播はしない）
    for (const t of tiers) {
        if (t === "main") continue;
        await chk.chk(`伝播しない: main へのマージのあと、${t} のブランチの先頭が変わらない`, () =>
            h.state.branchUnchanged(t, before[t] ?? ""),
        );
    }

    // 通常の運用で使う、そのほかの sft のコマンド（リリースしたジョブのクローンで実行する）
    const relDir = `${info.work}/${h.jobRelease}/${info.repoName}`;
    await chk.chk("sft pr: 全段階にリリース済みと表示する（このコミットに、全段階の印がある）", async () => {
        if (!(await runOk(rc, "sft-pr", relDir, ["pr"], { input: "N\n" }))) return false;
        const out = rc.readFile(`${rc.tmp}/sft-pr.out`) ?? "";
        return (
            out.includes("全段階にリリース済みです") && (out.match(/リリース済み（このコミット）/g)?.length ?? 0) >= n
        );
    });
    // 予約名の組織への、ローカルからの強制リリースは、確認の前に拒否される。予約名は main を使う（開発者の本物の組織に付いていることがある
    // prod・staging・develop は避ける。万一、拒否が働かなくなっても、main という名前の組織は、まず無いので、本物の組織への強制リリースにならない）
    await chk.chk("sft deploy: 共有環境（予約名 main）へのローカルからの強制リリースを、拒否する", async () => {
        if (
            !(await runRefused(rc, "sft-deploy-refused", relDir, ["deploy", "-t", "main", "--no-open"], {
                input: "N\n",
            }))
        )
            return false;
        const out = rc.readFile(`${rc.tmp}/sft-deploy-refused.out`) ?? "";
        return out.includes("共有環境（予約名）のため") && !out.includes("project deploy start");
    });

    // 削除: リリースと同じく、同じブランチから、develop → staging → main の順に、段階ごとの PR（remove-target.txt）で行う
    if (!(await localJob(h, "削除", h.jobDelete, "e2e: Hello World を削除", writeRemove, false))) return;
    for (let i = 0; i < n; i++) {
        const t = tiers[i] as string;
        const lbl = n > 1 ? `削除（${t}）` : "削除";
        if ((await prFlow(h, lbl, h.jobDelete, "e2e: Hello World を削除", t, { seqCheck })) === null) return;
        if (n > 1) h.elapsed(`${lbl}の終了`);
        if (
            !(await chk.chk(`削除後: Salesforce への管理用ログイン（問い合わせ用）をやり直した${tag(h, t)}`, () =>
                adminLoginOk(h, t),
            ))
        )
            return;
        await chk.chk(`削除後: Salesforce から ${VERIFY_APEX_HELLO} が消えた${tag(h, t)}`, () =>
            apexIs(h, t, VERIFY_APEX_HELLO, 0),
        );
        await chk.chk(`削除後: Salesforce から ${VERIFY_APEX_HELLO_TEST} が消えた${tag(h, t)}`, () =>
            apexIs(h, t, VERIFY_APEX_HELLO_TEST, 0),
        );
        for (let j = i + 1; j < n; j++) {
            const later = tiers[j] as string;
            // 削除用ジョブの sft の起動が、sf org logout で、同じユーザーの別名（main の管理用）を消す → ログインをやり直してから調べる（2 層の実機で確認）
            await chk.chk(
                `削除後: まだ、${later} の組織には、${VERIFY_APEX_HELLO} が残っている（意図した組織にだけ作用する）`,
                async () => (await adminLoginOk(h, later)) && (await apexIs(h, later, VERIFY_APEX_HELLO, 1)),
            );
        }
    }
    h.elapsed("削除側（sft job → PR → wf-release）の終了");
    // 同じ削除を、消えたあとにもう一度検証する。組織にない削除の対象を外し、反映するものもないので、何もせずに成功する
    const delDir = `${info.work}/${h.jobDelete}/${info.repoName}`;
    await chk.chk(
        "再削除: 消えたあとに、同じ削除を sft dryrun で検証すると、組織にないものを外して成功する",
        async () => {
            if (!(await runOk(rc, "sft-dryrun-again", delDir, ["dryrun", "--no-open"]))) return false;
            const out = rc.readFile(`${rc.tmp}/sft-dryrun-again.out`) ?? "";
            return (
                out.includes("削除の対象から外しました") &&
                out.includes(`ApexClass:${VERIFY_APEX_HELLO}`) &&
                out.includes("反映・削除するものがありません") &&
                !out.includes("project deploy start")
            );
        },
    );
}
