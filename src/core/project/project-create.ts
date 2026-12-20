/**
 * sft project create: 新しい force-XXXX を GitHub に作り、sf-tools とつなぐまでを進める（管理者向け。Phase 1〜10 は create-setup.ts・create-connect.ts）。
 * 【使い方】 どこからでも sft project create（作業フォルダ ~/sft-work へ移って動く。移るのは src/commands/project.ts）。書式: sft project create [--owner OWNER] [--project XXXX] [--resume N | --only N]（両方を指定すると、--only だけが効く）
 * 【流れ】
 *   1. 引数（--only・--resume は 1〜10 の整数だけ）。admin・force-* の中（Git の作業ツリーの一番上が force-* も）では動かさない
 *   2. オーナーと XXXX を決める（引数 → この作業フォルダに途中（進捗が 2〜9）のセットアップがあれば、続けるかを聞く → gh のログインの管理者の組織と自分 → 入力。入力した既存の名前は、この作業フォルダの admin に、そのクローンか
 *      状態ファイルがあるときだけ受け付ける。--project で指定した名前は、形だけを確かめる）
 *   3. 開始画面（通しの実行は、作るもの・用意するもの・9 つのステップを出して Enter を待つ。--resume N（2 以上）・--only は「続行しますか？」）→
 *      gh の認証ユーザーがオーナー（組織なら有効な管理者）か
 *   4. admin/ を作る（ここから、admin/logs/project-create.log にも記録する: log-box.ts）。admin/force-XXXX が別のリポジトリのクローンなら止める。同時実行のロック（admin/.sf-init-XXXX.lock の中の PID。
 *      PID がもういなければ引き継ぐ。
 *      引き継ぎは、ロックの中に印（takeover）を作れた 1 つだけが行う）
 *   5. 前回の状態: 進捗が 2〜9 で同じリポジトリなら「続きをやる / 最初から / 中断」。完了済みなら「接続を見る / 動作を確かめる /
 *      最初から / 終了」（状態ファイルが残っていれば、先に後片付け）。完了済みで --resume・--only は止める
 *   6. 新しく始めるとき: クローンの完了の印を 0 にし、状態ファイルを消す
 *   7. Phase を順に動かす（「続きをやる」は Phase 1 を足す）。Phase 2 以降の成功ごとに、進捗（SF_INIT_DONE_PHASE・SF_INIT_DONE_AT・
 *      SF_INIT_SFT_VERSION）を上書きする（--only のときは書かない）。失敗したら、やり直し方を出して止める
 *   8. 後処理（終わりが Phase 10 のとき）: Token の値の行を消す → 最初のメタデータの同期（wf-metasync を起動して待ち、クローンに pull）→
 *      動作の確認を聞く（通しの実行・端末のときだけ）→ admin ブランチにして push → 完了の印を付けて状態ファイルを消す → 完了画面（最後に、PR のレビュー承認の設定のおすすめを出し、手順書を開くか聞く）
 *      （--only 10 は、Token の行の削除と admin ブランチの push はするが、同期・完了の印・状態ファイルの削除はしない）
 * 【版の固定】 sft 自身の更新はしない。進捗に sft の版を書き、版が違う
 *   進捗からは再開しない（doc/design/architecture.md 2.4.2）。Ctrl+C は無効にしない
 * 【終了コード】 0 = 成功（完了済みの画面の「見る」「終了」を含む）/ 1 = 止めた / 20 = AI 操作の確認待ち。完了済みの画面の「動作を確かめる」は、
 *   その終了コード
 *
 * @packageDocumentation
 */

import { fileLoggedBox } from "../log/log-box.ts";
import type { Ask } from "../shared/ai-answers.ts";
import { ghExistingProjects, ghOwnerCandidates } from "../shared/gh-identity.ts";
import { normalizeProjectName } from "../shared/identity.ts";
import { redactedOrigin } from "../shared/origin.ts";
import { scopeBox } from "../shared/scoped-box.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import {
    clearSetupMark,
    cloneMatchesRepo,
    cloneSetupCompleted,
    markSetupComplete,
    stateMatchesRepo,
} from "./admin-clone.ts";
import { phaseInitialCommit, phasePatToken, phaseRepoRules, phaseSfAuth, phaseSlack } from "./create-connect.ts";
import { phaseCheckEnv, phaseGenFiles, phaseProjectInfo, phaseRepoCreate, phaseSetupBranches } from "./create-setup.ts";
import {
    type CreateCtx,
    type CreateDeps,
    CreateStop,
    confirmYes,
    dropStateLines,
    envFileName,
    exec,
    lockDirName,
    minuteText,
    progressFileName,
    readKv,
} from "./create-state.ts";
import { EcaStop } from "./eca.ts";
import { runProjectStatus } from "./project-status.ts";
import { runProjectVerify } from "./project-verify.ts";
import { ghOwnerProblem } from "./update-secret.ts";
import { VerifyGh } from "./verify-gh.ts";

/** sft project create が使う部品（作成の部品に、ワークフローの雛形の場所などを足したもの） */
export type ProjectCreateDeps = CreateDeps & {
    /** ワークフローの雛形（status の確かめに使う） */
    workflowTemplateDir: string;
};

const REVIEW_GUIDE_URL = "https://tama-create.github.io/sf-tools/admin/setup.html#review-required";

const OWNER_RE = /^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

// 利用者に見せるステップ（9 つ）と Phase の対応（doc/design/wizard-ux-design.md 3.1）
const STEP_TITLES = [
    "",
    "準備の確認",
    "プロジェクトの確認",
    "リポジトリの作成",
    "ブランチの構成",
    "GitHub の Token",
    "Slack の通知",
    "リポジトリの設定",
    "Salesforce の接続",
    "動作の確認",
];
const STEP_PURPOSES = [
    "",
    "必要なツールと、GitHub へのログインを確認します。",
    "作るリポジトリの名前と場所を、確認します。",
    "GitHub にリポジトリを作り、設定ファイルを用意します。",
    "コードを、段階的に確認してから、最後の段階（main）に出す流れ（ブランチの構成）を選びます。",
    "自動で動くワークフローが、リポジトリを更新するための、Token を登録します。",
    "ワークフローの結果を、Slack に通知するための設定をします。",
    "ここまでの内容を、リポジトリに反映し、保護のルールを設定します。",
    "Salesforce の各組織と、GitHub を、接続します。",
    "作ったリポジトリが、実際に動くこと（環境全体・リリース・削除）を、確認します。",
];
const TOTAL = 9;
//                 Phase: 0  1  2  3  4  5  6  7  8  9  10
const PHASE_STEP = [0, 1, 2, 3, 3, 4, 5, 6, 7, 7, 8];
/** Phase の見出し（番号の位置に合わせた並び。0 番は空） */
export const PHASE_TITLES = [
    "",
    "準備の確認",
    "プロジェクトの確認",
    "リポジトリの作成",
    "設定ファイルの作成",
    "ブランチの構成",
    "GitHub の Token",
    "Slack の通知",
    "初回のコミット",
    "リポジトリの設定",
    "Salesforce の接続",
];
const PHASES: ((ctx: CreateCtx) => Promise<void>)[] = [
    async () => {},
    phaseCheckEnv,
    phaseProjectInfo,
    phaseRepoCreate,
    phaseGenFiles,
    phaseSetupBranches,
    phasePatToken,
    phaseSlack,
    phaseInitialCommit,
    phaseRepoRules,
    phaseSfAuth,
];

type Args = { owner: string; project: string; only: number | null; resume: number };

const USAGE = [
    "使い方:",
    "  sft project create                    # Phase 1〜10 を順に実行（途中で止まった状態があれば、続き / 最初からを選ぶ）",
    "  sft project create --project XXXX     # プロジェクト名（force-XXXX の XXXX）を指定する（--owner でオーナーも指定できる）",
    "  sft project create --resume N         # Phase N から最後まで順に実行（質問なし）",
    "  sft project create --only N           # Phase N のみ実行",
].join("\n");

/** sft project create の引数（--owner・--project・--resume・--only）を読む */
export function parseCreateArgs(args: readonly string[]): Args {
    const a: Args = { owner: "", project: "", only: null, resume: 1 };
    const phase = (opt: string, v: string | undefined): number => {
        if (v === undefined || !/^([1-9]|10)$/.test(v))
            throw new CreateStop(
                1,
                `${opt} には、Phase 番号（1〜10 の整数）を指定してください: ${v || "（指定なし）"}`,
            );
        return Number(v);
    };
    for (let i = 0; i < args.length; i++) {
        const k = args[i] as string;
        const v = args[i + 1];
        if (k === "-v" || k === "--verbose") continue;
        if (k === "--owner" || k === "--project") {
            if (v === undefined || v === "")
                throw new CreateStop(
                    1,
                    k === "--owner"
                        ? "--owner には、GitHub のオーナー（組織名またはユーザー名）を指定してください。"
                        : "--project には、プロジェクト名（force-XXXX の XXXX の部分）を指定してください。",
                );
            if (k === "--owner") a.owner = v;
            else a.project = v;
        } else if (k === "--only") a.only = phase(k, v);
        else if (k === "--resume") a.resume = phase(k, v);
        else throw new CreateStop(1, `不明なオプションです: ${k}\n${USAGE}`);
        i++;
    }
    return a;
}

function out(box: Toolbox, ls: string[]): void {
    for (const l of ls) box.output.err(l);
}

const RULE = "────────────────────────────────────────────────────────";
const BANNER = "════════════════════════════════════════════════════════";

function banner(box: Toolbox, title: string): void {
    out(box, ["", BANNER, `  ${title}`, BANNER]);
}

function stepHeader(box: Toolbox, n: number): void {
    const done = STEP_TITLES.slice(1, n).join("・");
    out(box, ["", RULE, `  ステップ ${n} / ${TOTAL}: ${STEP_TITLES[n]}`]);
    if (done !== "") out(box, [`  （完了: ${done}）`]);
    out(box, [RULE, "", `  ${STEP_PURPOSES[n]}`]);
}

/** 管理者向けの警告（赤い枠。中身の幅は 54） */
function adminWarning(box: Toolbox, extra: string[]): void {
    const lines = ["!!  このコマンドは管理者専用です", "    管理者以外は絶対に実行しないでください", "", ...extra];
    const width = (s: string) => [...s].reduce((w, ch) => w + ((ch.codePointAt(0) ?? 0) > 0x7e ? 2 : 1), 0);
    out(box, [`╔${"═".repeat(54)}╗`]);
    for (const l of lines) {
        const s = `  ${l}`;
        out(box, [`║${s}${" ".repeat(Math.max(0, 54 - width(s)))}║`]);
    }
    out(box, [`╚${"═".repeat(54)}╝`]);
}

/** Enter / Y で進み、N / q・入力の終わりで止める（wizard_confirm） */
async function waitReady(deps: CreateDeps, box: Toolbox): Promise<void> {
    for (;;) {
        const v = await deps.prompts.line("  ▶ 用意ができたら Enter を押してください（q で中断）: ");
        if (v === null || /^[nNqQ]$/.test(v)) throw new CreateStop(1, "中断しました。");
        if (v === "" || /^[yY]$/.test(v)) return;
        box.output.err("  Enter を押すと、進みます。やめる場合は、q を入力してください。");
    }
}

/** この作業フォルダの、途中で止まったセットアップ（進捗が 2〜9 で、状態ファイルが owner/force-XXXX を指すもの） */
function unfinished(root: Toolbox, adminDir: string, owner: string): { owner: string; project: string }[] {
    return root.files.listDir(adminDir).flatMap((name) => {
        const project = /^\.sf-init-(.+)\.progress$/.exec(name)?.[1];
        if (project === undefined || normalizeProjectName(project) !== project) return [];
        const done = Number(readKv(root, `${adminDir}/${name}`).SF_INIT_DONE_PHASE);
        const full = readKv(root, `${adminDir}/${envFileName(project)}`).REPO_FULL_NAME ?? "";
        const [o = "", repo = ""] = full.split("/");
        if (!(done >= 2 && done < 10) || repo !== `force-${project}` || !OWNER_RE.test(o)) return [];
        if (owner !== "" && o.toLowerCase() !== owner.toLowerCase()) return [];
        return [{ owner: o, project }];
    });
}

/** オーナーと XXXX を決める（引数 → 途中のセットアップの続き → 対話） */
async function resolveIdentity(
    root: Toolbox,
    deps: CreateDeps,
    ask: Ask,
    a: Args,
): Promise<{ owner: string; project: string }> {
    const err = (l: string) => root.output.err(l);
    let project = "";
    if (a.project !== "") {
        const n = normalizeProjectName(a.project);
        if (n === null)
            throw new CreateStop(
                1,
                `プロジェクト名（force-XXXX の XXXX）が正しくありません: ${a.project}\n  英数字・ハイフン・アンダースコア・ピリオドだけを使えます（先頭は英数字）。force- は、自動で付きます。`,
            );
        if (n !== a.project) err(`[INFO] force- は自動で付くため、「${n}」として扱います。`);
        project = n;
    }
    if (a.owner !== "" && !OWNER_RE.test(a.owner))
        throw new CreateStop(1, `GitHub のオーナー名が正しくありません: ${a.owner}（英数字とハイフンのみ）`);
    let owner = a.owner;
    const pending = project === "" ? unfinished(root, `${deps.cwd}/admin`, owner) : [];
    if (pending.length > 0) {
        const i = await deps.prompts.choose("途中のセットアップがあります。続けますか:", [
            ...pending.map((p) => `${p.owner}/force-${p.project} の続き`),
            "別のプロジェクトを、新しく作る",
        ]);
        if (i === "quit") throw new CreateStop(1, "中断しました。");
        const picked = pending[i];
        if (picked !== undefined) return picked;
    }
    if (owner === "") {
        const list = await ghOwnerCandidates(root, "admin");
        if (list.length === 1) {
            owner = list[0] as string;
            err(`[INFO]   GitHub のオーナー: ${owner}（gh のログインから取得）`);
        } else if (list.length > 1) {
            const i = await deps.prompts.choose("GitHub のオーナーを選んでください:", list);
            if (i === "quit") throw new CreateStop(1, "中断しました。");
            owner = list[i] as string;
        } else
            for (;;) {
                const v = await deps.prompts.text("  GitHub のオーナー（組織名またはユーザー名）を入力してください: ");
                if (v === "quit") throw new CreateStop(1, "中断しました。");
                if (OWNER_RE.test(v)) {
                    owner = v;
                    break;
                }
                err("[WARNING]   オーナー名が正しくありません（英数字とハイフンのみ）。");
            }
    }
    if (project !== "") return { owner, project };
    const existing = await ghExistingProjects(root, owner);
    out(root, [
        "",
        "  リポジトリ名は「force-XXXX」の形です。",
        "  「force-」は自動で付きます。XXXX の部分だけを入力してください。",
        "     例: acme と入力 → force-acme",
    ]);
    if (existing.length > 0)
        out(root, ["", `  ${owner} に、すでにあるプロジェクト（XXXX）:`, `     ${existing.join(" / ")}`]);
    out(root, [""]);
    for (;;) {
        const raw = await deps.prompts.text("  XXXX（force- の後ろ）を入力してください: ");
        if (raw === "quit") throw new CreateStop(1, "中断しました。");
        const n = normalizeProjectName(raw);
        if (n === null) {
            err(
                "[WARNING]   使えない名前です。英数字・ハイフン・アンダースコア・ピリオドだけを使ってください（先頭は英数字）。",
            );
            continue;
        }
        if (n !== raw) err(`[INFO]   force- は自動で付くため、「${n}」として扱います。`);
        if (existing.some((e) => e.toLowerCase() === n.toLowerCase())) {
            const admin = `${deps.cwd}/admin`;
            if (
                (await cloneMatchesRepo(root, `${admin}/force-${n}`, owner, `force-${n}`)) ||
                stateMatchesRepo(root, `${admin}/${envFileName(n)}`, owner, `force-${n}`)
            ) {
                // この作業フォルダに、同じリポジトリのクローンか途中の状態がある: 受け付ける（次の画面で、完了済み・続きのどちらかが出る）
                err(
                    `[INFO]   ${owner}/force-${n} の作業フォルダが、すでにあります（${admin}）。状態に応じて、次の画面に進みます。`,
                );
                return { owner, project: n };
            }
            err(`[WARNING]   ${owner}/force-${n} は、すでに存在します。別の名前を入力してください。`);
            continue;
        }
        out(root, [
            "",
            `  XXXX = ${n}`,
            `  → 作るリポジトリ         : ${owner}/force-${n}`,
            `  → 管理者用の作業フォルダ : ${deps.cwd}/admin/force-${n}`,
        ]);
        if (await confirmYes(ask, "  これでよいですか？")) return { owner, project: n };
    }
}

/** 同時実行のロック（admin/.sf-init-XXXX.lock/pid）。取れなければ止める。戻り値: 外す関数 */
function takeLock(ctx: CreateCtx): () => void {
    const { admin, deps } = ctx;
    const dir = lockDirName(ctx.project);
    const pidFile = `${dir}/pid`;
    admin.files.makeDir(dir);
    // 「なければ作る」を 1 回の操作で行う（同時に起動した 2 つが、両方とも取れないように）
    const create =
        deps.createExclusive ??
        ((path: string, text: string) => {
            admin.files.writeText(path, text);
            return true;
        });
    const started = () =>
        new CreateStop(1, `同じプロジェクト（${ctx.project}）の sft project create が、いま始まりました。`);
    const claim = () => {
        if (!create(`${ctx.adminDir}/${pidFile}`, `${deps.pid}\n`)) throw started();
    };
    if (!admin.files.exists(pidFile)) claim();
    else {
        const stale = admin.files.readText(pidFile);
        const pid = Number(stale.trim());
        if (Number.isInteger(pid) && pid > 0 && pid !== deps.pid && deps.pidAlive(pid))
            throw new CreateStop(
                1,
                `同じプロジェクト（${ctx.project}）の sft project create が、すでに実行中です（PID ${pid}。${ctx.adminDir}/${dir}）。`,
            );
        admin.output.err(
            `[WARNING] 前回の sft project create の、古いロックを引き継ぎます（実行中のプロセスは、ありません）: ${ctx.adminDir}/${dir}`,
        );
        // 古いロックの引き継ぎは、引き継ぎの印を作れた 1 つだけが行う
        const guard = `${ctx.adminDir}/${dir}/takeover`;
        if (!create(guard, `${deps.pid}\n`))
            throw new CreateStop(
                1,
                `古いロックを、別の実行が引き継いでいます。実行中の sft project create がないのに続くときは、${guard} を消してください。`,
            );
        try {
            if (admin.files.exists(pidFile)) {
                if (admin.files.readText(pidFile) !== stale) throw started();
                admin.files.removeFile(pidFile);
            }
            claim();
        } finally {
            admin.files.removeFile(`${dir}/takeover`);
        }
    }
    return () => {
        try {
            // 自分のロックだけを外す（pid のファイルがないのは、別の実行が取っている途中）
            if (!admin.files.exists(pidFile) || admin.files.readText(pidFile).trim() !== String(deps.pid)) return;
            deps.removeDir(`${ctx.adminDir}/${dir}`);
        } catch {
            // 外せなくても、次回は PID がいないので引き継げる
        }
    };
}

async function requireOriginMain(box: Toolbox, repo: string, why: string): Promise<void> {
    if ((await exec(box, "gh", ["api", `repos/${repo}/branches/main`]))?.code !== 0)
        throw new CreateStop(
            1,
            `${why}が、${repo} の main ブランチを確認できません（状態ファイルと、実際の GitHub が、食い違っている可能性があります）。`,
        );
}

async function ensureAdminBranch(box: Toolbox, dir: string): Promise<boolean> {
    if ((await exec(box, "git", ["-C", dir, "rev-parse", "--git-dir"]))?.code !== 0) return false;
    const cur = (await exec(box, "git", ["-C", dir, "symbolic-ref", "--short", "HEAD"]))?.stdout.trim() ?? "";
    if (cur === "admin") return true;
    const has =
        (await exec(box, "git", ["-C", dir, "rev-parse", "--verify", "--quiet", "refs/heads/admin"]))?.code === 0;
    return (
        (await exec(box, "git", ["-C", dir, "checkout", ...(has ? ["admin"] : ["-b", "admin", "main"])]))?.code === 0
    );
}

const pushAdminBranch = async (box: Toolbox, dir: string) =>
    (await exec(box, "git", ["-C", dir, "push", "--no-verify", "-u", "origin", "refs/heads/admin:refs/heads/admin"]))
        ?.code === 0;

/** 前回、完了の直前で止まったときの後片付け（admin ブランチ・push・完了の印・状態ファイルの削除） */
async function finishUnfinished(ctx: CreateCtx, dir: string): Promise<void> {
    const box = ctx.admin;
    if (!box.files.exists(`${dir}/.git`)) return;
    if (!(await cloneMatchesRepo(box, dir, ctx.owner, `force-${ctx.project}`))) return;
    box.output.err(
        "[INFO] 前回のセットアップの、最後の後片付け（admin ブランチ・完了の印・状態ファイルの整理）が、済んでいません。いま、済ませます。",
    );
    if (await ensureAdminBranch(box, dir)) {
        if (!(await pushAdminBranch(box, dir)))
            box.output.err(`[WARNING] admin ブランチを GitHub に push できませんでした: ${dir}`);
    } else box.output.err(`[WARNING] 管理者用のクローンを admin ブランチにできませんでした: ${dir}`);
    if (await markSetupComplete(box, dir)) removeState(ctx);
    else box.output.err(`[WARNING] 完了の印を付けられなかったため、状態ファイルは、残します: ${dir}`);
}

function removeState(ctx: CreateCtx): void {
    try {
        ctx.admin.files.removeFile(ctx.envFile);
        ctx.admin.files.removeFile(ctx.progressFile);
    } catch {
        ctx.admin.output.err(`[WARNING] 状態ファイルを削除できませんでした: ${ctx.adminDir}/${ctx.envFile}`);
    }
}

type Completed = { repo: string; dir: string; at: string };

/** 完了済みのプロジェクトか（状態ファイルが 2 つあれば進捗 10 と同じリポジトリ。なければクローンの完了の印） */
async function completed(ctx: CreateCtx): Promise<Completed | null> {
    const box = ctx.admin;
    const repoName = `force-${ctx.project}`;
    if (box.files.exists(ctx.envFile) && box.files.exists(ctx.progressFile)) {
        const p = readKv(box, ctx.progressFile);
        if (p.SF_INIT_DONE_PHASE !== "10" || !stateMatchesRepo(box, ctx.envFile, ctx.owner, repoName)) return null;
        const s = readKv(box, ctx.envFile);
        return {
            repo: s.REPO_FULL_NAME ?? "",
            dir: s.REPO_DIR || `${ctx.adminDir}/${repoName}`,
            at: p.SF_INIT_DONE_AT ?? "",
        };
    }
    const dir = `${ctx.adminDir}/${repoName}`;
    if (!(await cloneSetupCompleted(box, dir, ctx.owner, repoName))) return null;
    return { repo: `${ctx.owner}/${repoName}`, dir, at: "" };
}

/** 最初のメタデータの同期（wf-metasync を起動して待ち、クローンに pull）。成功 = true */
async function initialMetadataSync(box: Toolbox, repo: string, dir: string): Promise<boolean> {
    const err = (l: string) => box.output.err(l);
    const timeout = Number(box.env("SF_INIT_SYNC_TIMEOUT") ?? "") || 1200;
    const g = new VerifyGh(box, repo, { ...new VerifyGh(box, repo).t, wfTimeoutMs: timeout * 1000 });
    err(
        "[INFO]   Salesforce のメタデータを、リポジトリに同期します（wf-metasync。組織の大きさにより、数分かかります）...",
    );
    const id = await g.dispatch("wf-metasync.yml", "main");
    if (id === null) {
        err("[WARNING]   wf-metasync を起動できませんでした。");
        return false;
    }
    const url = `https://github.com/${repo}/actions/runs/${id}`;
    err(`[INFO]   同期を起動しました: ${url}`);
    if (!(await g.waitRun(id))) {
        // 続いたままだと、あとの wf-metasync（動作の確認など）と重なるため、取り消す
        if ((await g.gh(["run", "cancel", String(id), "-R", repo])) !== null)
            err(`[WARNING]   同期が、${timeout} 秒以内に、終わらなかったため、取り消しました: ${url}`);
        else
            err(
                `[WARNING]   同期が、${timeout} 秒以内に、終わりませんでした（取り消しもできませんでした。GitHub の Actions で確認してください）: ${url}`,
            );
        return false;
    }
    const c = await g.conclusion(id);
    if (c !== "success") {
        err(`[WARNING]   同期が、失敗しました（結果: ${c || "不明"}）。ログ: ${url}`);
        return false;
    }
    err("[SUCCESS]   Salesforce のメタデータを、リポジトリ（main）に同期しました。");
    const cur = (await exec(box, "git", ["-C", dir, "symbolic-ref", "--short", "HEAD"]))?.stdout.trim() ?? "";
    if (cur !== "main" && (await exec(box, "git", ["-C", dir, "checkout", "main"]))?.code !== 0) {
        err(`[WARNING]   main に切り替えられませんでした: ${dir}`);
        return false;
    }
    await exec(box, "git", ["-C", dir, "config", "core.longpaths", "true"]);
    if ((await exec(box, "git", ["-C", dir, "pull", "--ff-only", "origin", "main"]))?.code !== 0) {
        err(`[WARNING]   同期した内容を、クローンに取り込めませんでした: ${dir}`);
        return false;
    }
    err("[SUCCESS]   同期した内容を、管理者用のクローンに取り込みました。");
    return true;
}

async function create(args: readonly string[], root: Toolbox, deps: ProjectCreateDeps, ask: Ask): Promise<number> {
    const err = (l: string) => root.output.err(l);
    const a = parseCreateArgs(args);
    const fullStart = a.resume === 1 && a.only === null;
    // 1. 実行場所: admin・force-* の中では動かさない（その中に admin/ ができて、別のクローンに書き込む経路になる）
    const base = deps.cwd.split(/[\\/]/).pop() ?? "";
    const top = (await exec(root, "git", ["rev-parse", "--show-toplevel"]))?.stdout.trim() ?? "";
    const topBase = top.split(/[\\/]/).pop() ?? "";
    if (base === "admin" || base.startsWith("force-") || (top !== "" && topBase.startsWith("force-")))
        throw new CreateStop(
            1,
            `sft project create は、管理者用フォルダ（admin）・クローン（force-*）の中では実行できません: ${deps.cwd}`,
        );

    // 2〜3. オーナーと XXXX・開始画面
    const { owner, project } = await resolveIdentity(root, deps, ask, a);
    if (fullStart) {
        banner(root, "新しい Salesforce プロジェクトを作ります");
        out(root, [
            "",
            `  作るもの   : ${owner}/force-${project}（GitHub のリポジトリ）`,
            "  かかる時間 : 30〜60 分ほどが目安です（ブラウザでの作業・Salesforce の反映待ちを含みます）",
            "",
        ]);
    } else err("[HEADER] 新規 Salesforce プロジェクトの初期セットアップを開始します (sft project create)");
    adminWarning(root, ["新規 Salesforce リポジトリを GitHub に作成し", "初期セットアップを行います。"]);
    // 前回の状態があれば、書き込む先（クローンの場所）を、確認の前に見せる
    const saved = readKv(root, `${deps.cwd}/admin/${envFileName(project)}`).REPO_DIR ?? "";
    if (saved !== "") {
        const slashed = (p: string) => p.replace(/\\/g, "/").toLowerCase();
        err(`[INFO] 前回の状態のクローンの場所: ${saved}`);
        if (slashed(saved) !== slashed(`${deps.cwd}/admin/force-${project}`))
            err(
                `[WARNING] ふつうの場所（${deps.cwd}/admin/force-${project}）と違います。書き込み先を確かめてください。`,
            );
    }
    if (fullStart) {
        out(root, [
            "",
            "  【先に、用意してください】",
            `    □ GitHub : ${owner} の管理者としてログインしたブラウザ`,
            "    □ Slack : 通知用の「共有チャンネル」（全員が参加するもの）。まだなければ、いま Slack で作ってください",
            "    □ Salesforce : 接続する組織の、システム管理者のアカウント（ブランチの構成で選ぶ数: 1〜3 組織）",
            "",
            "  【これから行うこと】",
            ...STEP_TITLES.slice(1).map((t, i) => `    ${i + 1}. ${t}`),
        ]);
        await waitReady(deps, root);
    } else if (!(await confirmYes(ask, "続行しますか？"))) throw new CreateStop(1, "中断しました。");
    const ownerProblem = await ghOwnerProblem(root, owner);
    if (ownerProblem !== null) throw new CreateStop(1, ownerProblem);

    // 4. admin/
    const adminDir = `${deps.cwd}/admin`;
    try {
        root.files.makeDir(adminDir);
    } catch {
        throw new CreateStop(1, `管理者用フォルダの作成に失敗しました: ${adminDir}`);
    }
    // ここから、admin/logs/project-create.log にも記録する（admin/ を作る前は、画面だけ。force-* の中などに作らないため）
    // ロックを取ってから、ログの箱を作る（箱は、ログを空にするので、同時実行で弾かれる側が、実行中のログを消さないため）
    const admin = scopeBox(root, adminDir);
    const repoName = `force-${project}`;
    const cloneDir = `${adminDir}/${repoName}`;
    if (admin.files.exists(`${cloneDir}/.git`) && !(await cloneMatchesRepo(admin, cloneDir, owner, repoName)))
        throw new CreateStop(
            1,
            `管理者用フォルダ（${adminDir}）の ${repoName} は、${owner}/${repoName} のクローンではありません（origin: ${await redactedOrigin(admin, cloneDir)}）。`,
        );
    const ctx: CreateCtx = {
        admin,
        deps,
        ask,
        owner,
        project,
        adminDir,
        envFile: envFileName(project),
        progressFile: progressFileName(project),
        tierResume: a.only === null,
    };
    const unlock = takeLock(ctx);
    try {
        const logged = fileLoggedBox(root, `${adminDir}/logs/project-create.log`, "sft project create");
        return await afterLock(
            { ...ctx, admin: scopeBox(logged, adminDir) },
            a,
            fullStart,
            logged,
            deps.workflowTemplateDir,
        );
    } finally {
        unlock();
    }
}

async function afterLock(
    ctx: CreateCtx,
    a: Args,
    fullStart: boolean,
    root: Toolbox,
    workflowTemplateDir: string,
): Promise<number> {
    const { admin, deps } = ctx;
    const err = (l: string) => admin.output.err(l);
    const repoName = `force-${ctx.project}`;
    let start = a.only ?? a.resume;
    const end = a.only ?? 10;
    let resumed = false;

    // 5. 前回の状態
    if (fullStart) {
        const p = readKv(admin, ctx.progressFile);
        const s = readKv(admin, ctx.envFile);
        const done = /^[0-9]+$/.test(p.SF_INIT_DONE_PHASE ?? "") ? Number(p.SF_INIT_DONE_PHASE) : 0;
        const hasBoth = admin.files.exists(ctx.envFile) && admin.files.exists(ctx.progressFile);
        if (hasBoth && done >= 2 && done < 10 && stateMatchesRepo(admin, ctx.envFile, ctx.owner, repoName)) {
            const ver = p.SF_INIT_SFT_VERSION ?? "";
            // 版が違う進捗からは、続けない（architecture.md 2.4.2）。「最初から」は選べる（[1] を出さない）
            const stale = ver !== "" && ver !== deps.version;
            if (stale)
                err(
                    `[WARNING] 前回のセットアップは、別の版の sft（${ver}）で進めたものです（今の版: ${deps.version}）。続きからは、再開できません。`,
                );
            const next = done + 1;
            out(admin, [
                "",
                `[INFO] 前回のセットアップは、「${PHASE_TITLES[done]}」まで完了しています${p.SF_INIT_DONE_AT ? `（${p.SF_INIT_DONE_AT}）` : ""}。（${s.REPO_FULL_NAME}）`,
                "",
                ...(stale ? [] : [`    [1] 「${PHASE_TITLES[next]}」から、続きをやる   ← おすすめ`]),
                "    [2] 最初からやり直す（作成済みのリポジトリ・admin フォルダは、そのまま使います）",
                "    [q] 中断",
                "",
            ]);
            const k = await deps.prompts.key(
                `  ▶ 番号を入力してください [${stale ? "2" : "1-2"}/q]: `,
                stale ? /^[2qQ]$/ : /^[12qQ]$/,
            );
            if (k === "1") {
                // 初回のコミット（push）まで終えた記録なのに main がなければ、続けない（状態と GitHub が食い違っている）
                if (done >= 8)
                    await requireOriginMain(
                        admin,
                        s.REPO_FULL_NAME ?? "",
                        `「${PHASE_TITLES[done]}」まで完了と記録されています`,
                    );
                resumed = true;
                start = next;
            } else if (k !== "2") throw new CreateStop(1, "中断しました。");
        } else {
            const c = await completed(ctx);
            if (c !== null) {
                const leftover = admin.files.exists(ctx.envFile) || admin.files.exists(ctx.progressFile);
                if (leftover) {
                    await requireOriginMain(admin, c.repo, "セットアップは完了と記録されています");
                    await finishUnfinished(ctx, c.dir);
                }
                out(admin, [
                    "",
                    `[INFO] このプロジェクトは、セットアップが、すでに完了しています${c.at ? `（${c.at}）` : ""}。（${c.repo}）`,
                    "",
                    "    [1] いまの Salesforce の接続を、見る（何も変更しません）   ← おすすめ",
                    "    [2] 動作を、確認する（Hello World を、各段階にリリースして、削除します。約 20 分）",
                    "    [3] 最初から、やり直す（作成済みのリポジトリは、そのまま使い、設定を、上書きします）",
                    "    [q] 終了",
                    "",
                ]);
                const k = await deps.prompts.key("  ▶ 番号を入力してください [1-3/q]: ", /^[123qQ]$/);
                if (k === "1" || k === "2") {
                    if (!root.files.exists(c.dir))
                        throw new CreateStop(1, `管理者用のフォルダが見つかりません: ${c.dir}`);
                    const repo = scopeBox(root, c.dir);
                    if (k === "1") {
                        // 不足があっても（終了コード 1）、表示のとおり。ここでは失敗にしない
                        await runProjectStatus([], repo, { folderName: repoName, templateDir: workflowTemplateDir });
                        return 0;
                    }
                    return runProjectVerify([], repo, { folderName: repoName }, ctx.ask);
                }
                if (k !== "3") return 0;
            }
        }
    }
    if (!fullStart && (await completed(ctx)) !== null) {
        err(`[ERROR]   このプロジェクト（${ctx.owner}/${repoName}）は、セットアップが、すでに完了しています。`);
        err("[WARNING]   接続先を付け替える        : force-* の中で sft project reconnect <main|staging|develop>");
        err(
            "[WARNING]   いまの状態を見る・動作を確認する・最初からやり直す : --resume / --only を付けずに（--owner / --project は付けてよい）sft project create を実行して、選んでください",
        );
        throw new CreateStop(1, "完了済みのプロジェクトでは、--resume / --only は使えません。");
    }

    // 6. 新しく始める: 完了の印を 0 にし、前回の状態ファイルを消す
    if (fullStart && !resumed) {
        const cloneDir = `${ctx.adminDir}/${repoName}`;
        const mark =
            (await exec(admin, "git", ["-C", cloneDir, "config", "--get", "sf-tools.setup-complete"]))?.stdout.trim() ??
            "";
        if (
            !admin.files.exists(ctx.envFile) &&
            !admin.files.exists(ctx.progressFile) &&
            mark === "0" &&
            (await cloneMatchesRepo(admin, cloneDir, ctx.owner, repoName))
        )
            err(
                "[INFO] 前回の「最初から、やり直す」が、途中で止まっています。最初から、やり直します（作成済みのリポジトリ・クローンは、そのまま使います）。",
            );
        await clearSetupMark(admin, cloneDir);
        removeState(ctx);
    }

    // 7. Phase
    if (!fullStart) err(`[INFO] 実行フェーズ: Phase ${start} 〜 Phase ${end}`);
    if (a.only !== null)
        err(
            "[WARNING] --only は、指定した Phase だけを実行します。進捗は、更新しません（通常の「続きをやる」の状態は、変わりません）。",
        );
    const list: number[] = [];
    if (resumed) list.push(1);
    for (let n = start; n <= end; n++) list.push(n);
    let lastStep = 0;
    let shownDir = "";
    for (const n of list) {
        if (a.only === null && PHASE_STEP[n] !== lastStep) {
            lastStep = PHASE_STEP[n] as number;
            stepHeader(admin, lastStep);
        }
        // 状態ファイルが指すリポジトリと、今回の指定が違えば、書き込む Phase を動かさない（--resume / --only）
        if (n >= 3 && !stateMatchesRepo(admin, ctx.envFile, ctx.owner, repoName))
            throw new CreateStop(
                1,
                `状態ファイル（${ctx.envFile}）が、${ctx.owner}/${repoName} のものではないか、ありません。指定を確かめるか、--resume / --only を付けずに実行してください。`,
            );
        // 状態ファイルのクローンの場所が、別のリポジトリのクローンなら、書き込む Phase を動かさない
        if (n >= 4) {
            const dir = readKv(admin, ctx.envFile).REPO_DIR ?? "";
            if (dir !== "" && dir !== shownDir) {
                shownDir = dir;
                err(`[INFO] 書き込むクローン: ${dir}（${ctx.owner}/${repoName}）`);
            }
            if (
                dir !== "" &&
                !(admin.files.exists(`${dir}/.git`) && (await cloneMatchesRepo(admin, dir, ctx.owner, repoName)))
            )
                throw new CreateStop(1, `クローン先（${dir}）は、${ctx.owner}/${repoName} のクローンではありません。`);
        }
        try {
            await (PHASES[n] as (c: CreateCtx) => Promise<void>)(ctx);
        } catch (e) {
            if (!(e instanceof CreateStop) && !(e instanceof EcaStop)) throw e;
            if (e.code === 20) throw e;
            if (e.message !== "") err(`[ERROR] ${e.message}`);
            if (a.only === null) {
                out(admin, [
                    "",
                    "  ✖ うまくいきませんでした",
                    `     原因     : 「${PHASE_TITLES[n]}」で、中断しました（上の表示を、確認してください）`,
                ]);
                out(admin, [
                    n >= 3
                        ? `  【やり直し】 もう一度 sft project create を実行し、「続きをやる」を選ぶと、「${PHASE_TITLES[n]}」の最初から、再開します（ここまでの内容は、保存されています）`
                        : "  【やり直し】 もう一度 sft project create を実行してください（最初から、始まります）",
                ]);
            }
            throw new CreateStop(1, `「${PHASE_TITLES[n]}」が失敗しました。`);
        }
        // 成功した Phase を記録する（上書き。Phase 10 の段階ごとの記録も、ここで消える）
        if (a.only === null && n >= 2 && admin.files.exists(ctx.envFile)) {
            try {
                admin.files.writeText(
                    ctx.progressFile,
                    `SF_INIT_DONE_PHASE=${n}\nSF_INIT_DONE_AT="${minuteText(admin.clock.now())}"\nSF_INIT_SFT_VERSION="${deps.version}"\n`,
                );
            } catch {
                throw new CreateStop(1, `進捗ファイルを更新できません: ${ctx.adminDir}/${ctx.progressFile}`);
            }
        }
    }
    return finish(ctx, a, start, end, fullStart);
}

async function finish(ctx: CreateCtx, a: Args, start: number, end: number, fullStart: boolean): Promise<number> {
    const { admin, deps } = ctx;
    const err = (l: string) => admin.output.err(l);
    const s = readKv(admin, ctx.envFile);
    const repo = s.REPO_FULL_NAME || `${ctx.owner}/force-${ctx.project}`;
    const dir = s.REPO_DIR ?? "";
    // a. Token の値を、残るファイルに入れない（最後まで実行したときだけ。途中までなら、Phase 8 が使う）
    if (end === 10) {
        try {
            dropStateLines(admin, ctx.envFile, /^[A-Z_]*TOKEN_VALUE=/);
        } catch {
            err("[WARNING] 状態ファイルから Token の値の行を消せませんでした。");
        }
    }
    // b. 最初のメタデータの同期
    let sync: "" | "done" | "failed" = "";
    if (end === 10 && a.only === null && start <= 10 && dir !== "" && (s.REPO_FULL_NAME ?? "") !== "") {
        err("[HEADER] 最初のメタデータの同期（Salesforce → GitHub → この管理者用のクローン）");
        sync = (await initialMetadataSync(admin, repo, dir)) ? "done" : "failed";
    }
    // c. 動作の確認（通しの実行・端末のときだけ聞く。失敗しても、セットアップは失敗にしない）
    let verify: "" | "done" | "failed" | "skipped" = "";
    if (
        end === 10 &&
        fullStart &&
        admin.env("GITHUB_ACTIONS") !== "true" &&
        (deps.interactive || admin.env("SF_INIT_VERIFY_ASK") === "1")
    ) {
        stepHeader(admin, TOTAL);
        const count = Number(s.BRANCH_COUNT || "1") || 1;
        out(admin, [
            "",
            "  環境全体の確認と、Hello World（誰も使わない、単純な Apex）の、リリースと削除を、各段階の組織で行います。",
            `  所要時間の目安: 約 ${count * 6 + 3} 分（Actions の混み具合で、前後します）。実際の組織にデプロイします（Hello World は、最後に削除します）。`,
            "",
        ]);
        let run = false;
        for (;;) {
            const v = await deps.prompts.line("  ▶ 動作を確認しますか？ [Enter = 確認する / s = あとで]: ");
            if (v === null || /^[sSqQnN]$/.test(v)) break;
            if (v === "" || /^[yY]$/.test(v)) {
                run = true;
                break;
            }
            err("  Enter を押すと、確認します。あとで確認する場合は、s を入力してください。");
        }
        if (run) {
            const repoBox = scopeBox(admin, dir || ".");
            const folder = { folderName: `force-${ctx.project}`, confirmed: true };
            verify = (await runProjectVerify([], repoBox, folder, ctx.ask)) === 0 ? "done" : "failed";
        } else verify = "skipped";
    }
    // d. admin ブランチ（動作の確認のあと）
    let branchLine = "     ・ブランチは admin です（このコンピューターと GitHub の両方にあります）";
    let staleLine =
        "     ・admin は、main から古くなります。使う前に、main を取り込んでください（git pull origin main）";
    if (end === 10 && dir !== "") {
        if (verify === "done" || verify === "failed") {
            const cur = (await exec(admin, "git", ["-C", dir, "symbolic-ref", "--short", "HEAD"]))?.stdout.trim() ?? "";
            if (
                cur === "main" &&
                (await exec(admin, "git", ["-C", dir, "pull", "--ff-only", "origin", "main"]))?.code !== 0
            )
                err(`[WARNING] 動作の確認のあとの main を、取り込めませんでした: ${dir}`);
        }
        if (!(await ensureAdminBranch(admin, dir))) {
            err(`[WARNING] 管理者用のクローンを admin ブランチにできませんでした: ${dir}`);
            branchLine =
                "     ・admin ブランチを作れませんでした（main のままです）。管理者用フォルダで、git switch -c admin を実行してください";
        } else if (!(await pushAdminBranch(admin, dir))) {
            err(`[WARNING] admin ブランチを GitHub に push できませんでした: ${dir}`);
            branchLine =
                "     ・admin ブランチは、このコンピューターだけにあります（GitHub に push できませんでした）。管理者用フォルダで、git push -u origin refs/heads/admin:refs/heads/admin を実行してください";
        }
    } else if (end !== 10) {
        branchLine = "     ・ブランチは、そのままです（途中までの実行のため）";
        staleLine = "";
    } else {
        branchLine = "     ・ブランチは、そのままです（状態ファイルに、クローンの場所（REPO_DIR）がないため）";
        staleLine = "";
    }
    // e. 完了の印と、状態ファイルの削除（印を付けられなければ、状態ファイルは残す）
    if (end === 10 && a.only === null) {
        if (await markSetupComplete(admin, dir)) removeState(ctx);
        else
            err(
                `[WARNING] 完了の印を付けられなかったため、状態ファイルは、残します（クローン: ${dir || "なし"}）: ${ctx.adminDir}/${ctx.envFile}`,
            );
    }
    // f. 完了画面
    const count = Number(s.BRANCH_COUNT || "1") || 1;
    const adminRepoDir = dir || `${ctx.adminDir}/force-${ctx.project}`;
    const verifyLine =
        verify === "done"
            ? "4. 動作の確認: 成功しました（リリースと削除を、各段階の組織で確認済みです）"
            : verify === "failed"
              ? "4. 動作の確認: 失敗した項目があります。上の [NG] を確認してください（やり直し: 同じ sft project create で 2 を選ぶ。組織にサンプルが残ったときの削除のみ: sft project verify --cleanup）"
              : verify === "skipped"
                ? `4. 動作の確認は、あとで行えます: 管理者用フォルダで、sft project verify（または、作業フォルダ（${deps.cwd}）で、同じオーナー・プロジェクト名で sft project create を再実行して、2 を選ぶ）`
                : "4. 動作の確認は、あとで行えます: 管理者用フォルダで、sft project verify";
    const syncLine =
        sync === "done"
            ? "5. Salesforce のメタデータは、同期済みです（リポジトリにも、この管理者用のクローンにも、入っています）。以後は、平日 3 時間おきに、自動で同期されます"
            : sync === "failed"
              ? `5. Salesforce のメタデータの同期は、できませんでした（セットアップは、完了しています）。次の定期実行（平日 3 時間おき）で入ります。すぐ同期するには: gh workflow run wf-metasync.yml -R ${repo}（終わったら、管理者用フォルダで git pull origin main）`
              : end !== 10
                ? "5. （途中までの実行のため、メタデータの同期は、行っていません。定期実行は、平日 3 時間おきです）"
                : a.only !== null
                  ? "5. （--only の実行のため、メタデータの同期は、行っていません。定期実行は、平日 3 時間おきです）"
                  : "5. （状態ファイルに、リポジトリの情報（REPO_DIR・REPO_FULL_NAME）がないため、メタデータの同期は、行っていません。定期実行は、平日 3 時間おきです）";
    banner(admin, `できました: ${repo}`);
    out(admin, [
        "",
        `  設定したもの : GitHub リポジトリ / Token / Slack 通知 / Salesforce の接続（${count} 組織）`,
        "",
        "  【次にやること】",
        "    1. 開発を始める人は、次のコマンドを実行してください（どこで実行しても、ホームの sft-work に作られます）",
        "         sft job",
        "    2. リポジトリを見る:",
        `         https://github.com/${repo}`,
        "    3. 【管理者用フォルダ】は、残してあります（削除しないでください）:",
        `         ${adminRepoDir}`,
        "         ・ワークフローの更新・接続の確認・接続先の付け替えなど、管理者のメンテナンスに使います",
        `    ${branchLine}`,
        ...(staleLine !== "" ? [`    ${staleLine}`] : []),
        "         ・日常の開発には使わないでください（開発は、上の sft job で作るジョブフォルダで行います）",
        `    ${verifyLine}`,
        `    ${syncLine}`,
        "",
    ]);
    await recommendReview(admin, deps);
    return 0;
}

/**
 * GitHub のおすすめの設定（PR のレビュー承認）を、目立つ形で案内し、手順書を開くかを聞く。
 * 会社ごとにやり方が違うので、自動では設定しない。端末でないとき（Actions・AI 操作を含む）は、聞かずに場所だけを出す
 */
export async function recommendReview(box: Toolbox, deps: CreateDeps): Promise<void> {
    banner(box, "★ おすすめの GitHub の設定: PR のレビュー承認を必須にする");
    out(box, [
        "  決めた人が承認するまで、本番（main）へマージできないようにできます。",
        "  会社のやり方に合わせて、GitHub の画面で設定してください。手順書:",
        `    ${REVIEW_GUIDE_URL}`,
        "",
    ]);
    if (!deps.interactive || box.env("GITHUB_ACTIONS") === "true" || box.env("SF_TOOLS_AI") === "1") return;
    const v = await deps.prompts.line("  ▶ 手順書をブラウザで開きますか？ [Enter = 開く / s = あとで]: ");
    if (v === "" || /^[yY]$/.test(v ?? "")) await deps.openBrowser(REVIEW_GUIDE_URL).catch(() => undefined);
}

/** sft project create の本体。Phase 1〜10 を順に進める。終了コードを返す */
export async function runProjectCreate(
    args: readonly string[],
    box: Toolbox,
    deps: ProjectCreateDeps,
    ask: Ask,
): Promise<number> {
    try {
        return await create(args, box, deps, ask);
    } catch (e) {
        if (!(e instanceof CreateStop) && !(e instanceof EcaStop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
