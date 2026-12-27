/**
 * sft project verify: 実際のリポジトリと組織で、リリース・削除が動くことを検証する（管理者向け）。
 * 既定は、誰も使わない Hello World の Apex（SfToolsE2eHello / SfToolsE2eHelloTest）を、各段階にリリースして、削除する。
 * オプション:
 *   --plan（診断と実行内容の表示だけ）・--no-metasync（環境の確認の wf-metasync を省く）・--cleanup（削除だけ。# \@ignore-missing を付ける）
 *   --components: Hello World の代わりに、パターン別のサンプル（verify-samples.ts）を develop の組織だけに入れて消す（develop がなければ止める）。
 *     develop に、サンプル以外のラベルを含む labels のファイルがあれば、CustomLabels を含めない
 *   --with-objects（--components と）: オブジェクト系も含め、削除を 2 段階（段階 2 = 項目・オブジェクト）にする
 *   --validate-only（--components と。--cleanup とは不可）: PR を出して wf-validate の成功を確かめ、マージせずに閉じる（組織に何も反映しない）
 * 流れ:
 *   0. GitHub Actions の上・force-* でない・origin が GitHub でなければ止める。始めの確認（admin-gate.ts: 警告 → gh の認証ユーザーが管理者か →
 *      「続けますか？」）を、診断より先に通す。--plan（何も変えない）と、sft project create から呼ばれたとき（警告は出し済み）は、管理者かだけを確かめる。
 *      段階はリモートのブランチから（main は必須。staging があれば staging、develop と staging の両方があれば develop も。develop → staging → main）
 *   1. 診断（diag.ts の runDiag。不足があれば止める）。--cleanup 以外は、検証用と同じパスのファイルが、どれかの段階にあれば止める
 *   2. 実行内容の表示（段階ごとの組織の名前・種類・接続ユーザー。本番・種類を判定できない組織は、そう書く）。--plan はここで 0
 *   3. 実行の確認「検証を始めますか？」（本番を含むときは、文面で明示する）。呼び出し元が確認済み（deps.confirmed）なら省く
 *   3b. 環境の確認（--cleanup 以外）: ~/sf-tools/logs/*.log と ./sf-tools/logs/*.log に Token・認証 URL がない・
 *      wf-metasync を手動で 1 回動かして成功する（JWT ログインと sft の取得のステップも。--no-metasync で省く）。NG があれば止める
 *   4. リリース（--cleanup 以外）: main の先頭から verify-hello-HHMMSS（--components は verify-comp-HHMMSS）を作り（ファイル・リリース対象・
 *      空の削除対象）、段階ごとに PR → wf-validate（main・staging は wf-sequence も）→ マージ → wf-release。失敗したワークフローは、ログの末尾を表示して 1 回だけ再実行する。
 *      段階ごとに確かめる: JWT ログインのステップが成功・接続ユーザーが登録済み・ログの SF_USERNAME がその段階の接続ユーザー・
 *      リリースは、ログに SfToolsE2eHello が出ている（Slack の通知の成功は、注意の表示だけ）。確認の失敗は記録して続け、流れの失敗は案内を出して 1
 *   5. 削除（--validate-only 以外）: main（--components は develop）の先頭から verify-*-delete-HHMMSS（ファイルの削除と削除対象）を作り、
 *      同じ順に PR → wf-validate → マージ → wf-release と、同じ確認（削除は、名前の代わりに、ログのデプロイが成功し、削除の対象が
 *      「組織にない」として外されていないことを確かめる）。--with-objects は続けて verify-comp-delete2-HHMMSS（項目・オブジェクト）
 *   5b. 作業用ブランチを消す（名前が verify-(hello|comp)(-delete|-delete2)-HHMMSS で、開いている PR がないものだけ）。途中で止めたときは残す
 *   6. 確認の成功・失敗の件数。終了コード: 0 = すべて成功（--plan を含む）/ 1 = 失敗した確認がある・止めた / 20 = 確認待ち（AI 操作）
 * ログファイルは、sft project の入口が sf-tools/logs/project-verify.log に書く（src/core/log/log-box.ts）
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { runDiag, tierSuffix } from "../shared/diag.ts";
import { stripTermCodes } from "../shared/log-format.ts";
import { hasSecret, maskSecrets } from "../shared/mask.ts";
import { projectHere } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { adminGate } from "./admin-gate.ts";
import { orgKindLabel } from "./project-status.ts";
import { ghOwnerProblem } from "./update-secret.ts";
import { EMPTY_TARGET, HELLO_SET, VerifyGh, type VerifySet } from "./verify-gh.ts";
import { labelsFileIsOurs, SAMPLE_LABELS_PATH, sampleSet } from "./verify-samples.ts";

/** sft project verify が使う部品（セットアップの診断など） */
export type ProjectVerifyDeps = {
    /** セットアップの診断（✗ の数）。省くと diag.ts の runDiag */
    diag?: (box: Toolbox, repo: string, tiers: readonly string[]) => Promise<number>;
    /** 呼び出し元（sft project create）で、管理者向けの警告と確認が済んでいる（実行の確認は出す）。環境変数では渡せない */
    warned?: boolean;
    /** 呼び出し元（sft project create）で、実行の確認まで済んでいる。環境変数では渡せない */
    confirmed?: boolean;
};

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

const JOB_RE = /^verify-(hello|comp)(-delete2?)?-[0-9]{6}$/;

/** ワークフローの雛形（templates/.github/workflows/）の、Salesforce へのログインのステップ名（テストで、一致を確かめる） */
export const LOGIN_STEP = "Salesforce 組織にログイン";
/** 同じく、sft を入れるステップ名 */
export const INSTALL_STEP = "自動化ツール（sft）を入れる";

/** ログの環境変数の表示に、その接続ユーザーでログインする指定があるか（行末まで一致。前方一致だと、sandbox の接尾辞つきと取り違える） */
function loggedInAs(log: string, user: string): boolean {
    return log.split("\n").some((l) => l.trimEnd().endsWith(` SF_USERNAME: ${user}`));
}

/** リモートのブランチの一覧から、段階（リリースの順）。main がなければ null */
export function verifyTiers(branches: readonly string[]): string[] | null {
    if (!branches.includes("main")) return null;
    const tiers: string[] = [];
    if (branches.includes("develop") && branches.includes("staging")) tiers.push("develop");
    if (branches.includes("staging")) tiers.push("staging");
    tiers.push("main");
    return tiers;
}

type Run = {
    box: Toolbox;
    g: VerifyGh;
    set: VerifySet;
    /** 表示名（Hello World / サンプル（パターン別のコンポーネント）） */
    what: string;
    cleanup: boolean;
    /** --cleanup のやり直しの案内（コマンド） */
    cleanupCmd: string;
    ok: number;
    ng: number;
    flaky: number;
    left: string[];
    vars: Map<string, string>;
};

const err = (r: Run, l: string) => r.box.output.err(l);

/** 1 件の確認を数えて表示する */
function check(r: Run, desc: string, pass: boolean): boolean {
    if (pass) {
        r.ok++;
        err(r, `[SUCCESS]   [OK] ${desc}`);
    } else {
        r.ng++;
        err(r, `[ERROR]   [NG] ${desc}`);
    }
    return pass;
}

/** 実行が成功したか。失敗したらログの末尾を表示して、1 回だけ再実行する */
async function runOk(r: Run, id: number, label: string): Promise<boolean> {
    if ((await r.g.conclusion(id)) === "success") return true;
    err(r, `[WARNING] ${label}: 失敗しました。失敗したステップのログ（末尾 30 行）:`);
    for (const line of await r.g.failedLogTail(id, 30)) err(r, `    ${maskSecrets(stripTermCodes(line))}`);
    err(r, `[WARNING] ${label}: 一時的な失敗の可能性があるため、1 回だけ再実行します。`);
    if (!(await r.g.rerunAndWait(id))) return false;
    if ((await r.g.conclusion(id)) !== "success") return false;
    r.flaky++;
    err(r, `[WARNING] ${label}: 再実行で成功しました（一時的な失敗だった可能性があります）。`);
    return true;
}

/**
 * 削除を、組織に反映したか。削除のログには、消すものの名前が出ない版があるため、デプロイの成功と、
 * 削除の対象が「組織にない」として外されていないことで確かめる。ログに「削除するもの:」の行があれば、対象の名前が出ていることも確かめる
 */
function deletionDone(log: string, marker = ""): boolean {
    if (!log.includes("Status: Succeeded") || log.includes("削除の対象から外しました")) return false;
    const listed = marker === "" ? [] : log.split("\n").filter((l) => l.includes(" 削除するもの: "));
    return listed.length === 0 || listed.some((l) => l.includes(marker));
}

/** 段階ごとの確認（その段階の接続ユーザーで、組織に入ったか） */
async function evidence(r: Run, tier: string, id: number, kind: string): Promise<void> {
    const sfx = tierSuffix(tier);
    const user = r.vars.get(`SF_USERNAME_${sfx}`) ?? "";
    check(
        r,
        `${kind}（${tier}）: ${tier} の組織への JWT ログインが成功した`,
        (await r.g.stepConclusion(id, LOGIN_STEP)) === "success",
    );
    check(r, `${kind}（${tier}）: ${tier} の接続ユーザー（SF_USERNAME_${sfx}）が、登録されている`, user !== "");
    if (kind === "削除") {
        await r.g.logHas(id, "Status: Succeeded"); // ログ全体が返るまで読み直す
    } else check(r, `${kind}（${tier}）: ログに、${r.set.marker} が出ている`, await r.g.logHas(id, r.set.marker));
    const log = (await r.g.log(id)) ?? "";
    if (kind === "削除") check(r, `${kind}（${tier}）: 削除を、組織に反映した`, deletionDone(log, r.set.marker));
    if (user !== "")
        check(
            r,
            `${kind}（${tier}）: ログインしたユーザーが、${tier} の接続ユーザー（${user}）と一致する`,
            loggedInAs(log, user),
        );
    const slack = log.split("\n").some((l) => /Slack (の応答|response)/.test(l) && l.includes('"ok":true'));
    if (!slack)
        err(
            r,
            `[WARNING]   [注意] ${kind}（${tier}）: Slack への通知の成功（ok:true）を、確認できませんでした（検証の成否には、含めません）。`,
        );
}

/** PR → wf-validate（main・staging は wf-sequence も）→ マージ → wf-release。最後まで進めば、wf-release の実行 ID。途中で失敗すれば null */
async function prFlow(
    r: Run,
    label: string,
    branch: string,
    title: string,
    base: string,
    mode: "release" | "delete" | "validate",
): Promise<number | null> {
    const bVal = await r.g.latestPrRun("wf-validate.yml", branch);
    const bRel = await r.g.latestPrRun("wf-release.yml", branch);
    // main・staging は、ブランチ保護が「順序チェック」も必須にする。終わる前にマージすると、GitHub に断られる
    const ordered = base !== "develop" && mode !== "validate";
    const bSeq = ordered ? await r.g.latestPrRun("wf-sequence.yml", branch) : 0;
    const listed = bVal !== null && bRel !== null && bSeq !== null;
    if (!check(r, `${label}: ワークフローの実行の一覧を読めた`, listed)) return null;
    if (bVal === null || bRel === null || bSeq === null) return null;
    const pr = await r.g.prCreate(branch, title, `sft project verify による検証（${r.what}）。`, base);
    if (!check(r, `${label}: PR を作成した（${base} 向け）`, pr !== null) || pr === null) return null;
    const head = await r.g.prHead(pr);
    if (!check(r, `${label}: PR の先端のコミットを読めた`, head !== null) || head === null) return null;
    const val = await r.g.waitPrRun("wf-validate.yml", branch, bVal, head);
    if (!check(r, `${label}: wf-validate（検証）が実行され、完了した`, val !== null) || val === null) return null;
    if (!check(r, `${label}: wf-validate が成功した`, await runOk(r, val, `${label}: wf-validate`))) return null;
    if (mode === "validate") {
        // 検証のみ: ログにサンプルが出ていること（注意のみ）→ PR は、マージせずに閉じる（組織には何も反映しない）
        if (!(await r.g.logHas(val, r.set.marker)))
            err(
                r,
                `[WARNING]   [注意] ${label}: wf-validate のログに、${r.set.marker} が出ていません（検証の成否には、含めません）。`,
            );
        return check(r, `${label}: PR を、マージせずに閉じた`, await r.g.prClose(pr)) ? val : null;
    }
    if (ordered) {
        const seq = await r.g.waitPrRun("wf-sequence.yml", branch, bSeq, head);
        if (!check(r, `${label}: wf-sequence（順序チェック）が実行され、完了した`, seq !== null) || seq === null)
            return null;
        if (!check(r, `${label}: wf-sequence が成功した`, await runOk(r, seq, `${label}: wf-sequence`))) return null;
    }
    if (!check(r, `${label}: PR をマージした`, await r.g.prMerge(pr, head))) {
        err(
            r,
            "[INFO]   PR のレビュー承認を必須にしていると、ここではマージできません。そのルール（手順書の review-required。以前の手順では review-main）の Enforcement status を Disabled にして、sft project verify をもう一度実行し、終わったら Active に戻してください。",
        );
        return null;
    }
    if (mode === "release" && !r.left.includes(base)) r.left.push(base); // マージした時点から、組織にクラスが入った可能性がある
    const rel = await r.g.waitPrRun("wf-release.yml", branch, bRel, head);
    if (!check(r, `${label}: wf-release が実行され、完了した`, rel !== null) || rel === null) return null;
    if (!check(r, `${label}: wf-release が成功した`, await runOk(r, rel, `${label}: wf-release`))) return null;
    return rel;
}

async function makeReleaseBranch(r: Run, branch: string): Promise<boolean> {
    const sha = await r.g.branchSha("main");
    if (!sha || !(await r.g.branchCreate(branch, sha))) return false;
    for (const p of r.set.paths("all")) {
        if (!(await r.g.filePut(branch, p, r.set.content(p) ?? "", `verify: ${r.what} を追加`))) return false;
    }
    if (
        !(await r.g.filePut(
            branch,
            `sf-tools/release/${branch}/deploy-target.txt`,
            r.set.deployTarget(),
            "verify: リリース対象",
        ))
    )
        return false;
    return r.g.filePut(
        branch,
        `sf-tools/release/${branch}/remove-target.txt`,
        EMPTY_TARGET,
        "verify: 削除対象（なし）",
    );
}

/** 削除用のブランチ（ファイルの削除と削除対象）。--components は、リリースした先（develop）の先頭から作る */
async function makeDeleteBranch(r: Run, branch: string, stage: "stage1" | "stage2", base: string): Promise<boolean> {
    const sha = await r.g.branchSha(base);
    if (!sha || !(await r.g.branchCreate(branch, sha))) return false;
    for (const p of r.set.paths(stage)) {
        if (!(await r.g.fileDelete(branch, p, `verify: ${r.what} を削除`))) return false;
    }
    if (
        !(await r.g.filePut(
            branch,
            `sf-tools/release/${branch}/deploy-target.txt`,
            EMPTY_TARGET,
            "verify: リリース対象（なし）",
        ))
    )
        return false;
    // --cleanup: どこまで消えているか分からないため、存在しない削除対象をエラーにしない（sft release が解釈する）
    const target = `${r.cleanup ? "# @ignore-missing\n" : ""}${r.set.removeTarget(stage)}`;
    return r.g.filePut(branch, `sf-tools/release/${branch}/remove-target.txt`, target, "verify: 削除対象");
}

function logsClean(r: Run): boolean {
    const home = r.box.env("HOME") || r.box.env("USERPROFILE") || "";
    // ~/sf-tools/logs と、この force-* の sf-tools/logs（project-*.log もここに入る）の両方を見る
    const dirs = [`${home}/sf-tools/logs`, "sf-tools/logs"];
    let found = false;
    for (const dir of dirs) {
        for (const name of r.box.files.listDir(dir)) {
            if (!name.endsWith(".log")) continue;
            let text = "";
            try {
                text = r.box.files.readText(`${dir}/${name}`);
            } catch {
                continue;
            }
            if (hasSecret(text)) {
                err(r, `[ERROR]     Token（または認証 URL）らしい文字列が、ログに残っています: ${dir}/${name}`);
                found = true;
            }
        }
    }
    return !found;
}

async function metasyncCheck(r: Run): Promise<void> {
    const id = await r.g.dispatch("wf-metasync.yml", "main");
    if (!check(r, "環境（wf-metasync）: 起動した", id !== null) || id === null) return;
    if (!check(r, "環境（wf-metasync）: 完了した", await r.g.waitRun(id))) return;
    if (!check(r, "環境（wf-metasync）: 成功した（Salesforce → Git の同期）", await runOk(r, id, "wf-metasync")))
        return;
    check(
        r,
        "環境（wf-metasync）: Salesforce 組織への JWT ログインが成功した",
        (await r.g.stepConclusion(id, LOGIN_STEP)) === "success",
    );
    check(
        r,
        "環境（wf-metasync）: sft の取得（npm ci）が成功した",
        (await r.g.stepConclusion(id, INSTALL_STEP)) === "success",
    );
}

function guidance(r: Run, repo: string): void {
    err(r, "");
    err(r, "[ERROR] 検証を、途中で止めました。");
    if (r.left.length > 0) {
        err(r, `[WARNING]   ${r.what} が、次の段階の組織に、残っている可能性があります: ${r.left.join(" ")}`);
        err(r, `[WARNING]   削除のみを、やり直すには、次を実行してください: ${r.cleanupCmd}`);
    }
    err(
        r,
        `[WARNING]   PR が残っているときは、GitHub の画面で、確認してください（https://github.com/${repo}/pulls）。`,
    );
}

async function deleteJobBranches(r: Run, branches: string[], repo: string): Promise<void> {
    err(r, "=== 後始末（作業用ブランチの削除） ===");
    let deleted = 0;
    for (const b of branches) {
        if (!JOB_RE.test(b)) {
            err(r, `[WARNING]   ${b}: 想定の形式の名前ではないため、削除しません。`);
            continue;
        }
        if (await r.g.branchHasOpenPr(b)) {
            err(r, `[WARNING]   ${b}: 開いている PR がある（または、確認できない）ため、削除しません。`);
            continue;
        }
        if (await r.g.branchDelete(b)) {
            err(r, `[INFO]   作業用ブランチを削除しました: ${b}`);
            deleted++;
        } else {
            err(
                r,
                `[WARNING]   ${b}: 削除できませんでした（GitHub の画面か、gh api -X DELETE repos/${repo}/git/refs/heads/${b} で、削除できます）。`,
            );
        }
    }
    if (deleted > 0) err(r, `[INFO]   PR の履歴は、PR の番号で残っています（${repo} の Pull requests）。`);
}

function stamp(box: Toolbox): string {
    const d = box.clock.now();
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 引数と、そこから決まる指定（オブジェクト系・Flow・削除の PR の本数・表示名など） */
type Flags = {
    plan: boolean;
    cleanup: boolean;
    noMetasync: boolean;
    components: boolean;
    validateOnly: boolean;
    /** オブジェクト系を含める（検証のみは常に含める＝何も作らない。通しは --with-objects のときだけ。削除した名前が 15 日間予約されるため） */
    objects: boolean;
    /** Flow を含める（API で削除できない場合があるため、通しには含めない。検証のみと --cleanup（リポジトリのファイルの削除）では含める） */
    flow: boolean;
    /** 削除の PR の本数 */
    delPrs: number;
    /** 表示名 */
    what: string;
    /** --cleanup のやり直しの案内（コマンド） */
    cleanupCmd: string;
};

/** 引数を読む。不明なオプション・組み合わせの誤りは止める */
function parseFlags(args: readonly string[]): Flags {
    let plan = false;
    let cleanup = false;
    let noMetasync = false;
    let components = false;
    let validateOnly = false;
    let withObjects = false;
    for (const a of args) {
        if (a === "--plan") plan = true;
        else if (a === "--cleanup") cleanup = true;
        else if (a === "--no-metasync") noMetasync = true;
        else if (a === "--components") components = true;
        else if (a === "--validate-only") validateOnly = true;
        else if (a === "--with-objects") withObjects = true;
        else if (a === "-v" || a === "--verbose")
            continue; // 受け付けるだけ（project のほかのサブコマンドと同じ）
        else throw new Stop(1, `不明なオプションです: ${a}`);
    }
    if (validateOnly && !components) throw new Stop(1, "--validate-only は、--components と一緒に指定してください。");
    if (validateOnly && cleanup)
        throw new Stop(
            1,
            "--validate-only と --cleanup は、一緒に指定できません（検証だけのときは、組織に、何も残りません）。",
        );
    if (withObjects && !components) throw new Stop(1, "--with-objects は、--components と一緒に指定してください。");
    const objects = components && (validateOnly || withObjects);
    const flow = components && (validateOnly || cleanup);
    return {
        plan,
        cleanup,
        noMetasync,
        components,
        validateOnly,
        objects,
        flow,
        delPrs: objects ? 2 : 1,
        what: components ? "サンプル（パターン別のコンポーネント）" : "Hello World",
        cleanupCmd: components
            ? `sft project verify --components${objects ? " --with-objects" : ""} --cleanup`
            : "sft project verify --cleanup",
    };
}

/** 検証の対象（リポジトリ・段階・サンプルに labels を含めるか） */
type Target = { repo: string; g: VerifyGh; tiers: string[]; labels: boolean };

/** 始めの警告に書く、すること */
function doing(f: Flags): string {
    if (f.validateOnly) return "サンプルを、検証します（反映はしません）";
    if (f.cleanup) return f.components ? "サンプルを、削除します" : "Hello World を、削除します";
    return f.components ? "サンプルを、リリースして、削除します" : "Hello World を、リリースして、削除します";
}

/**
 * 0. 実行できる場所か・管理者かを確かめ、リポジトリ・段階を決める。gate は、始めの警告と確認を出すか。
 * --components は、サンプルを develop の組織だけに入れる（本番・staging には入れない）
 */
async function resolveTarget(box: Toolbox, f: Flags, ask: Ask, gate: boolean): Promise<Target> {
    if (box.env("GITHUB_ACTIONS") === "true") throw new Stop(1, "GitHub Actions 上では、実行できません。");
    const origin = await projectHere(box);
    if (origin.kind !== "ok") throw new Stop(1, origin.reason);
    const repo = `${origin.owner}/${origin.repo}`;
    const out = (l: string) => box.output.err(l);
    out(`=== リポジトリの検証（${repo}） ===`);
    if (gate) {
        const stopped = await adminGate(box, ask, ["実際のリポジトリと組織を使います", doing(f)], repo);
        if (stopped !== null) throw new Stop(stopped.code, stopped.message);
    } else {
        const owner = await ghOwnerProblem(box, origin.owner);
        if (owner !== null) throw new Stop(1, owner);
    }
    const g = new VerifyGh(box, repo);
    const list = await g.branches();
    if (list === null) throw new Stop(1, "ブランチの一覧を取得できません。");
    let tiers = verifyTiers(list);
    if (tiers === null) throw new Stop(1, "ブランチ main が見つかりません。");

    let labels = true;
    if (f.components) {
        if (!tiers.includes("develop"))
            throw new Stop(
                1,
                "--components は、develop の組織がある構成（develop・staging・main の 3 層）だけで、実行できます（サンプルを、staging・本番の組織には、入れません）。",
            );
        tiers = ["develop"];
        // 既存の labels のファイルを上書きして消さない。サンプルのラベルだけのファイル（前回の検証の残り）は、サンプルとして扱う
        const found = await g.fileProbe("develop", SAMPLE_LABELS_PATH);
        if (found === "unknown")
            throw new Stop(1, `ファイルがあるかを確かめられないため、中止します（develop: ${SAMPLE_LABELS_PATH}）。`);
        if (found === "present") {
            if (labelsFileIsOurs((await g.fileText("develop", SAMPLE_LABELS_PATH)) ?? "")) {
                out(
                    "[INFO]   develop の labels のファイルは、サンプルのラベル（前回の検証の残り）だけです。サンプルの一部として扱います。",
                );
            } else {
                labels = false;
                out(
                    `[WARNING]   develop に、すでに labels のファイル（${SAMPLE_LABELS_PATH}）があるため、CustomLabels は、サンプルに含めません（上書きを避けるため）。`,
                );
            }
        }
    }
    return { repo, g, tiers, labels };
}

/** 1. 診断。--cleanup 以外は、検証用と同じパスのファイルが、どれかの段階にあれば止める */
async function diagnose(r: Run, deps: ProjectVerifyDeps, f: Flags, t: Target): Promise<void> {
    const out = (l: string) => err(r, l);
    if ((await (deps.diag ?? runDiag)(r.box, t.repo, t.tiers)) > 0)
        throw new Stop(1, "セットアップに不足があるため、検証を始められません（上の「直し方」を実行してください）。");
    if (f.cleanup) return;
    for (const tier of t.tiers) {
        for (const p of r.set.paths("all")) {
            const state = await t.g.fileProbe(tier, p);
            if (state === "unknown")
                throw new Stop(1, `ファイルがあるかを確かめられないため、中止します（${tier}: ${p}）。`);
            if (state === "present") {
                out(`[ERROR]   ${tier} ブランチに、検証用と同じ名前のファイルが、すでにあります: ${p}`);
                out(
                    `[WARNING]   このまま実行すると、そのファイルを、上書きして、削除します。前回の検証の残りであれば、${f.cleanupCmd} を実行してください。`,
                );
                throw new Stop(1, `検証用と同名のファイルが、すでにあります（${tier}: ${p}）。`);
            }
        }
    }
}

/** 2. 実行内容の表示（段階ごとの組織の名前・種類・接続ユーザー）。本番（または、種類を判定できない）組織を含むかを返す */
async function showPlan(r: Run, f: Flags, t: Target): Promise<boolean> {
    const out = (l: string) => err(r, l);
    const { tiers, repo, g, labels } = t;
    const { components, cleanup, validateOnly, objects, delPrs, noMetasync } = f;
    let needProd = false;
    out("");
    out("  【これから行うこと】");
    out(`    リポジトリ : ${repo}`);
    out("    段階（リリースの順）:");
    for (const tier of tiers) {
        const sfx = tierSuffix(tier);
        for (const n of ["SF_ORG_KIND", "SF_ORG_NAME", "SF_USERNAME"])
            r.vars.set(`${n}_${sfx}`, await g.variable(`${n}_${sfx}`));
        const kind = r.vars.get(`SF_ORG_KIND_${sfx}`) ?? "";
        const prod = !["developer", "sandbox", "trial"].includes(kind);
        if (prod) needProd = true;
        out(
            `      ${tier} → ${r.vars.get(`SF_ORG_NAME_${sfx}`) || "（名前なし）"} / ${orgKindLabel(kind || "unknown")} / ${r.vars.get(`SF_USERNAME_${sfx}`) || "（ユーザー未設定）"}${prod ? "  ← 本番（または、種類を判定できない）組織" : ""}`,
        );
    }
    const n = tiers.length;
    const files = r.set.paths("all").length;
    const lbl = labels ? "・表示ラベル" : "";
    if (components && validateOnly) {
        out(
            `    内容       : サンプル（${files} ファイル）の検証のみ（wf-validate = dry-run）。PR は、マージせずに閉じる`,
        );
        out("                 組織には、何も反映しません（develop のみ）");
    } else if (components && cleanup) {
        out(`    内容       : 削除のみ（サンプルを、develop の組織から消す。${delPrs} 本の PR）`);
    } else if (components && objects) {
        out(
            `    内容       : サンプル（${files} ファイル。Apex・トリガー・LWC・Aura・権限セット・Layout・メール テンプレート${lbl}・`,
        );
        out(
            "                 オブジェクト・項目）を、develop の組織にリリースして、削除する（develop のみ。Flow は、含めません: 検証のみ（--validate-only）で検証します）",
        );
        out(
            "                 PR を 3 本（リリース 1・削除 2: 段階 1 → 段階 2）作成してマージする。組織と、リポジトリのファイルは、最後に消える",
        );
        out(
            "                 ※ 削除したカスタムオブジェクトの名前は、15 日間、予約されます（再作成には、ごみ箱から消す必要があります）",
        );
    } else if (components) {
        out(
            `    内容       : サンプル（${files} ファイル。Apex・LWC・Aura・権限セット・メール テンプレート${lbl}）を、`,
        );
        out(
            "                 develop の組織にリリースして、削除する（develop のみ。オブジェクト系・Flow は、含めません: 検証のみ（--validate-only）で検証します）",
        );
        out(
            "                 PR を 2 本（リリース 1・削除 1）作成してマージする。組織と、リポジトリのファイルは、最後に消える",
        );
    } else if (cleanup) {
        out(`    内容       : 削除のみ（Hello World のクラスを、各段階の組織から消す。${n} 本の PR）`);
    } else {
        out(
            `    内容       : Hello World（${HELLO_SET.marker} / SfToolsE2eHelloTest）を、各段階にリリースして、削除する`,
        );
        out(
            `                 PR を ${n * 2} 本（リリース ${n}・削除 ${n}）作成してマージする。組織のクラスと、リポジトリのファイルは、最後に消える`,
        );
    }
    if (!cleanup) {
        out(
            `    最初の確認 : 環境全体（ログに Token が残っていないこと${noMetasync ? "" : "・wf-metasync の実行"}）。NG があれば、リリースへ進みません`,
        );
        if (!noMetasync)
            out(
                "                 ※ wf-metasync は、Salesforce（main の組織）の変更を、main に同期します。変更があれば、main にコミットされます",
            );
    }
    // 目安: PR 1 本（検証 → マージ → リリース）が約 3 分。wf-metasync が約 3 分
    let est = n * (cleanup ? 1 : 2) * 3;
    if (components) est = validateOnly ? 4 : cleanup ? delPrs * 3 : (1 + delPrs) * 3 + 1;
    if (!cleanup && !noMetasync) est += 3;
    out(`    目安の時間 : 約 ${est} 分（Actions の混み具合で、前後します）`);
    out(
        "    残るもの   : リポジトリに、PR・コミットの履歴（作業用ブランチは、最後に削除します）。Slack に、通知（段階ごとに数通）",
    );
    return needProd;
}

/** 3. 実行の確認（本番を含むときは、文面で明示する。sft project create で答え済み（deps.confirmed）なら、呼ばない） */
async function confirmStart(r: Run, f: Flags, repo: string, needProd: boolean, ask: Ask): Promise<void> {
    err(r, "");
    if (needProd)
        err(r, `[WARNING] 本番（または、種類を判定できない）組織に、${f.what} を、リリースして、削除します。`);
    const a = await ask("", `${needProd ? "本番の組織を含みます。" : ""}${repo} の検証を始めますか？`);
    if (a === "need") throw new Stop(20, "");
    if (a !== "yes") throw new Stop(1, "中断しました。");
}

/** 作業用ブランチの名前（同じ時刻の印で揃える） */
type Jobs = { release: string; delete: string; delete2: string };

/** 3b・4. 環境の確認とリリース（検証のみは、PR をマージせずに閉じる）。途中で止めたら、案内を出して false */
async function releasePhase(r: Run, f: Flags, t: Target, jobs: Jobs): Promise<boolean> {
    const out = (l: string) => err(r, l);
    const { tiers } = t;
    const { what, validateOnly, noMetasync } = f;
    out("=== 環境の確認 ===");
    const stopIfNg = () => {
        if (r.ng === 0) return;
        out("");
        out(
            "[ERROR] 環境の確認で、NG があります。これ以上は、進みません（リリースも、wf-metasync も、行っていません）。",
        );
        out("[WARNING]   上の [NG] を直してから、もう一度、実行してください。");
        throw new Stop(1, "");
    };
    check(r, "環境: ローカルのログに、Token・認証 URL が残っていない", logsClean(r));
    stopIfNg();
    if (!noMetasync) await metasyncCheck(r);
    else out("[INFO]   wf-metasync の実行は、省略しました（--no-metasync）。");
    stopIfNg();
    out(
        validateOnly
            ? `=== 検証のみ（${tiers.join(" ")}。マージしない） ===`
            : `=== リリース（${tiers.join(" ")}） ===`,
    );
    let stopped = !check(
        r,
        `リリース用のブランチ ${jobs.release} を作成した（${what}のファイルとリリース対象）`,
        await makeReleaseBranch(r, jobs.release),
    );
    for (const tier of stopped ? [] : tiers) {
        if (validateOnly) {
            if (
                (await prFlow(
                    r,
                    `検証（${tier}）`,
                    jobs.release,
                    `verify: ${what} を検証（マージしない）`,
                    tier,
                    "validate",
                )) === null
            )
                stopped = true;
            if (stopped) break;
            continue;
        }
        const id = await prFlow(r, `リリース（${tier}）`, jobs.release, `verify: ${what} をリリース`, tier, "release");
        if (id === null) {
            stopped = true;
            break;
        }
        await evidence(r, tier, id, "リリース"); // 確認の失敗は記録して続ける（削除まで行って、組織を元に戻すため）
    }
    return !stopped;
}

/**
 * 5. 削除（--cleanup は、どの段階に残っているか分からないため、すべての段階を対象にする）。--components は develop の先頭から作る。
 * --with-objects は続けて段階 2（項目・オブジェクト）。途中で止めたら false。段階 2 のブランチを作ったかは madeDelete2 に返す
 */
async function deletePhase(r: Run, f: Flags, t: Target, jobs: Jobs): Promise<{ ok: boolean; madeDelete2: boolean }> {
    const out = (l: string) => err(r, l);
    const { tiers, g } = t;
    const { what, cleanup, components, objects } = f;
    out(`=== 削除（${tiers.join(" ")}） ===`);
    if (cleanup) r.left.push(...tiers);
    const delBase = components ? (tiers[0] as string) : "main";
    let madeDelete2 = false;
    let stopped = !check(
        r,
        `削除用のブランチ ${jobs.delete} を作成した（${what}のファイルの削除と削除対象）`,
        await makeDeleteBranch(r, jobs.delete, "stage1", delBase),
    );
    for (const tier of stopped ? [] : tiers) {
        const id = await prFlow(r, `削除（${tier}）`, jobs.delete, `verify: ${what} を削除`, tier, "delete");
        if (id === null) {
            stopped = true;
            break;
        }
        await evidence(r, tier, id, "削除");
        if (!objects) r.left = r.left.filter((x) => x !== tier); // オブジェクト系を含めるときは、段階 2 のあとで消えたとみなす
    }
    // --with-objects: 段階 2（項目・オブジェクト）。段階 1 で、参照するもの（トリガー・テストクラスなど）を消したあとに消す
    if (!stopped && objects) {
        out(`=== 削除（項目・オブジェクト。${tiers.join(" ")}） ===`);
        madeDelete2 = true;
        stopped = !check(
            r,
            `削除用のブランチ ${jobs.delete2} を作成した（項目・オブジェクトの削除と削除対象）`,
            await makeDeleteBranch(r, jobs.delete2, "stage2", delBase),
        );
        for (const tier of stopped ? [] : tiers) {
            const id = await prFlow(
                r,
                `削除・項目とオブジェクト（${tier}）`,
                jobs.delete2,
                `verify: ${what}（項目・オブジェクト）を削除`,
                tier,
                "delete",
            );
            if (id === null) {
                stopped = true;
                break;
            }
            await g.logHas(id, "Status: Succeeded"); // ログ全体が返るまで読み直す
            check(
                r,
                `削除・項目とオブジェクト（${tier}）: 削除を、組織に反映した`,
                deletionDone((await g.log(id)) ?? ""),
            );
            r.left = r.left.filter((x) => x !== tier);
        }
    }
    return { ok: !stopped, madeDelete2 };
}

/** 6. 確認の成功・失敗の件数と、結果の文。終了コードを返す */
function report(r: Run, f: Flags, repo: string): number {
    const out = (l: string) => err(r, l);
    out("");
    out("=== 結果 ===");
    out(`[INFO]   確認: ${r.ok} 件成功 / ${r.ng} 件失敗`);
    if (r.flaky > 0) out(`[WARNING]   再実行で成功したワークフローが ${r.flaky} 件あります（一時的な失敗の可能性）。`);
    if (r.ng === 0) {
        if (f.validateOnly)
            out(
                "[SUCCESS] 検証: すべて成功しました。サンプル（パターン別のコンポーネント）の検証（dry-run）が、develop の組織に対して通りました（反映はしていません）。",
            );
        else if (f.components) {
            out(
                "[SUCCESS] 検証: すべて成功しました。サンプル（パターン別のコンポーネント）の、リリースと削除が、develop の組織に対して動いています。",
            );
            if (!f.objects)
                out(
                    "[INFO]   オブジェクト系（トリガー・Layout・オブジェクト・項目）と Flow は、通しには含めていません（--validate-only で検証できます）。",
                );
        } else
            out(
                `[SUCCESS] 検証: すべて成功しました。${repo} は、段階ごとの組織に対して、リリースと削除が動いています。`,
            );
        return 0;
    }
    out("[ERROR] 検証: 失敗した確認があります（上の [NG] を確認してください）。");
    return 1;
}

async function verify(args: readonly string[], box: Toolbox, deps: ProjectVerifyDeps, ask: Ask): Promise<number> {
    const f = parseFlags(args);
    const t = await resolveTarget(box, f, ask, !f.plan && deps.warned !== true && deps.confirmed !== true);
    const set = f.components ? sampleSet({ objects: f.objects, flow: f.flow, labels: t.labels }) : HELLO_SET;
    const r: Run = {
        box,
        g: t.g,
        set,
        what: f.what,
        cleanup: f.cleanup,
        cleanupCmd: f.cleanupCmd,
        ok: 0,
        ng: 0,
        flaky: 0,
        left: [],
        vars: new Map(),
    };

    await diagnose(r, deps, f, t);
    const needProd = await showPlan(r, f, t);
    if (f.plan) {
        err(r, "[INFO] --plan のため、ここで終了します（何も変更していません）。");
        return 0;
    }
    if (deps.confirmed !== true) await confirmStart(r, f, t.repo, needProd, ask);

    const st = stamp(box);
    const kindName = f.components ? "comp" : "hello";
    const jobs: Jobs = {
        release: `verify-${kindName}-${st}`,
        delete: `verify-${kindName}-delete-${st}`,
        delete2: `verify-comp-delete2-${st}`,
    };
    let madeDelete2 = false;

    if (!f.cleanup && !(await releasePhase(r, f, t, jobs))) {
        guidance(r, t.repo);
        return 1;
    }
    if (!f.validateOnly) {
        const d = await deletePhase(r, f, t, jobs);
        madeDelete2 = d.madeDelete2;
        if (!d.ok) {
            guidance(r, t.repo);
            return 1;
        }
    }

    // 5b. 後始末（--cleanup はリリース用、--validate-only は削除用のブランチを作っていない）
    const made = f.validateOnly
        ? [jobs.release]
        : [...(f.cleanup ? [] : [jobs.release]), jobs.delete, ...(madeDelete2 ? [jobs.delete2] : [])];
    await deleteJobBranches(r, made, t.repo);
    return report(r, f, t.repo);
}

/** sft project verify の本体。実際のリポジトリと組織で、リリース・削除が動くことを検証する。終了コードを返す */
export async function runProjectVerify(
    args: readonly string[],
    box: Toolbox,
    deps: ProjectVerifyDeps,
    ask: Ask,
): Promise<number> {
    try {
        return await verify(args, box, deps, ask);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
