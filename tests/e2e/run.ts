// tests/e2e/run.ts - sft の通し検証（e2e）。実際の GitHub / Salesforce にテスト用のものを作って確かめる
// tests/e2e/run.sh の移し先（段階 6 の C。doc/stage6-plan.md）。部品: run-context.ts（鍵一式・ガード・本物の ctx）・run-project.ts（作成と確認）・
// run-hello.ts（Hello World のリリースと削除）・run-tier.ts（add-tier の確認）・cleanup.ts（掃除）。使い方の説明は doc/dev-guide.md の 4 章。
//
// 【使い方】 node tests/e2e/run.ts [--cleanup] [--with-args] [--layout 1|2|3] [--resume] [--interrupt] [--no-actions] [--no-add-tier] [-y]
//
// 【処理の流れ】 前掃除 → sft project create → 確認（Secret・Variable・ブランチ・ワークフロー・Token の漏れ）→
//   Hello World のリリースと削除（Actions）→ add-tier の確認（1 層のとき）→ sf のエイリアスを元に戻す → 検証の記録の 1 行
//
// 【環境変数】 E2E_SFT（使う sft の bin/sft.js。未指定はこの作業ツリー）・E2E_TOOLS_BRANCH（development か main）
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { realToolbox } from "../../src/io/toolbox.ts";
import { cleanupAll } from "./cleanup.ts";
import { layoutTiers, nativePath, tierAvailable, tierUrl } from "./guards.ts";
import { findLatestProject, osLabel, recordLine, toolsBranch } from "./report.ts";
import { checkSf, loadGuardedEnv, makeRunCtx } from "./run-context.ts";
import { Checker, formatElapsed, onTermination } from "./run-core.ts";
import { type HelloEnv, helloFlow } from "./run-hello.ts";
import {
    detectLayout,
    freshStart,
    type MidState,
    openRepo,
    type ProjectInfo,
    projectInfo,
    type RunOpts,
    showCreateFailure,
    tiersOf,
    verifyAdmin,
    verifyBasics,
    verifyInterrupt,
    verifyNoLeaks,
} from "./run-project.ts";
import { addTierCheck } from "./run-tier.ts";
import { aliasRestore, aliasSnapshot } from "./session.ts";
import { installShims } from "./shims.ts";

const USAGE =
    "使い方: node tests/e2e/run.ts [--cleanup] [--with-args] [--layout 1|2|3] [--no-actions] [--no-add-tier] [-y] （詳細は、ファイル冒頭のコメント）";

export type ParsedArgs = { kind: "run"; opts: RunOpts } | { kind: "help" } | { kind: "error"; message: string };

/** コマンドラインの解釈。誤りは、その文 */
export function parseRunArgs(argv: readonly string[]): ParsedArgs {
    const opts: RunOpts = {
        keep: true,
        noActions: false,
        resume: false,
        interrupt: false,
        addTierCheck: true,
        withArgs: false,
        layout: null,
        yes: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i] as string;
        switch (a) {
            case "-h":
            case "--help":
                return { kind: "help" };
            case "--keep":
                opts.keep = true;
                break;
            case "--cleanup":
                opts.keep = false;
                break;
            case "--no-actions":
                opts.noActions = true;
                break;
            case "--no-add-tier":
                opts.addTierCheck = false;
                break;
            case "--with-args":
                opts.withArgs = true;
                break;
            case "-y":
            case "--yes":
                opts.yes = true;
                break;
            case "--resume":
                opts.resume = true;
                break;
            case "--interrupt":
                opts.interrupt = true;
                break;
            case "--layout": {
                const v = argv[++i];
                if (v === undefined || v === "")
                    return { kind: "error", message: "--layout には、1・2・3 のいずれかを指定してください。" };
                if (!/^[123]$/.test(v)) return { kind: "error", message: `--layout は、1・2・3 のいずれかです: ${v}` };
                opts.layout = Number(v);
                break;
            }
            default:
                return { kind: "error", message: `不明なオプションです: ${a}` };
        }
    }
    if (opts.layout !== null && opts.resume)
        return {
            kind: "error",
            message:
                "--layout は、新しくリポジトリを作るときだけ指定できます（--resume では、リポジトリの構成を自動で判定します）。",
        };
    if (opts.interrupt && opts.resume)
        return { kind: "error", message: "--interrupt は、新しくリポジトリを作るときだけ指定できます。" };
    return { kind: "run", opts };
}

/** 検証の記録の結果の欄に書く、実行の条件（省いた確認を含む） */
export function recordOptions(opts: RunOpts, layout: number): string {
    const parts = [`${layout} 層`];
    if (opts.withArgs) parts.push("--with-args");
    if (opts.interrupt) parts.push("--interrupt（中断→再開）");
    if (opts.noActions) parts.push("--no-actions（Actions の確認を省略）");
    if (!opts.addTierCheck) parts.push("--no-add-tier（--add-tier の確認を省略）");
    if (opts.resume) parts.push("--resume（Hello World の部分のみ）");
    return parts.join("・");
}

export async function main(argv: readonly string[]): Promise<number> {
    const err = (s: string): void => console.error(s);
    const parsed = parseRunArgs(argv);
    if (parsed.kind === "help") {
        console.log(USAGE);
        return 0;
    }
    if (parsed.kind === "error") {
        err(`[ERROR] ${parsed.message}`);
        return 1;
    }
    const opts = parsed.opts;
    const layout = opts.layout ?? 1;
    const startMs = Date.now();

    const box = realToolbox();
    const guarded = await loadGuardedEnv(box);
    if (!guarded.ok) {
        err(`[ERROR] ${guarded.reason}`);
        return 1;
    }
    const env = guarded.env;
    const sfProblem = await checkSf(box);
    if (sfProblem !== null) {
        err(`[ERROR] ${sfProblem}`);
        return 1;
    }
    const tools = toolsBranch(env);
    if (tools === null) {
        err(
            `[ERROR] E2E_TOOLS_BRANCH は development または main にしてください（値: ${env.E2E_TOOLS_BRANCH ?? ""}）。`,
        );
        return 1;
    }
    const needTiers = layoutTiers(layout) ?? [];
    for (const t of needTiers) {
        if (!tierAvailable(env, t)) {
            err(
                `[ERROR] ${layout} 層の検証には、${t} の組織が必要ですが、鍵一式にありません（bootstrap.ts --add-orgs で追加してください）。`,
            );
            return 1;
        }
    }

    const rc = makeRunCtx(box, env);
    const { tmp, shimDir, toolsRoot: root } = rc;
    const urlFile = (suffix: string): string => join(tmp, `sfdx-url${suffix}.txt`);
    const e2eSft = env.E2E_SFT ?? "";

    const chk = new Checker((l, s) => err(`[${l}] ${s}`));
    let cleanRc = 0;
    let layoutDetected = layout;
    let aliasesSaved = false;
    const flaky = { count: 0 };
    // Ctrl-C・キャンセルでも、sf のエイリアスと認証 URL の一時ファイルは戻す（テスト用のリポジトリなどは、次回の前掃除で消える）
    const stopWatching = onTermination(
        async () => {
            if (aliasesSaved) await aliasRestore(rc, join(tmp, "aliases.txt")).catch(() => false);
            rc.removeDir(tmp);
        },
        (l, t) => err(`[${l}] ${t}`),
    );
    try {
        err("[HEADER] sft の通し検証（e2e）を開始します (run.ts)");
        for (const l of [
            "!!  実際の GitHub / Salesforce を操作します",
            "    ・テスト用のリポジトリ・外部クライアントアプリを作成します（終了後も残します。前回の残りは、最初に削除します）",
            "    ・sf の認証が、テスト用組織の認証 URL で置き換わります（終了時に、元に戻します）",
        ])
            err(l);
        err(`[INFO]   オーナー: ${env.E2E_OWNER ?? ""}  /  gh ユーザー: ${env.E2E_GH_USER ?? ""}`);
        err(`[INFO]   sft: ${rc.sft.join(" ")}（版の選択: ${tools}。${layout} 層）`);
        if (!opts.yes && !(await rc.askYn("続行しますか？"))) throw new Error("中断しました。");

        // 一時領域の準備: 差し替えコマンド・認証 URL のファイル・sf のエイリアスの保存
        installShims(shimDir, process.platform, ["sf", "code", "browser"]);
        for (const t of ["main", "staging", "develop"]) {
            const url = tierUrl(env, t) ?? "";
            if (url !== "") rc.writeFile(urlFile(t === "main" ? "" : t === "staging" ? "-stg" : "-dev"), url);
        }
        if (!(await aliasSnapshot(rc, join(tmp, "aliases.txt"))))
            throw new Error("sf のエイリアスの一覧を取得できません（実行前の状態を保存できないため、中断します）。");
        aliasesSaved = true;

        // 1・2. 前掃除 → sft project create（--resume は、前回残したリポジトリを使い、Hello World の部分だけを行う）
        let info: ProjectInfo;
        let initRc = 0;
        let initOut = "";
        let mid: MidState | undefined;
        if (opts.resume) {
            const latest = findLatestProject(
                rc.fs.listDir(nativePath(`${env.E2E_HOME_ROOT ?? ""}/${env.E2E_OWNER ?? ""}`)),
            );
            if (latest === null)
                throw new Error(
                    `再開できる、前回のテスト用の作業フォルダがありません（${env.E2E_HOME_ROOT ?? ""}/${env.E2E_OWNER ?? ""}/e2e-日時）。`,
                );
            info = projectInfo(env, opts.withArgs, latest);
            err(`[HEADER] 再開（--resume）: 前回残したテスト用リポジトリを使います（${info.repoFull}）`);
            err("[INFO]   前掃除・sft project create は、行いません。Hello World の部分だけを、再実行します。");
        } else {
            const fresh = await freshStart(rc, opts, layout, tools, opts.interrupt);
            info = fresh.info;
            initRc = fresh.initRc;
            initOut = fresh.initOut;
            mid = fresh.mid;
            err(`[INFO]   経過時間: ${formatElapsed(Date.now() - startMs)}（sft project create の終了）`);
        }

        // 3. 確認
        err("[HEADER] 確認");
        if (!opts.resume) {
            await chk.chk(`sft project create が正常終了した（終了コード ${initRc}）`, () => initRc === 0);
            if (initRc !== 0) showCreateFailure(rc, initOut);
        }
        if (initRc === 0) {
            const { repo, state } = openRepo(rc, info.repoFull);
            if (opts.resume && !(await repo.gh.gh(["repo", "view", info.repoFull, "--json", "name"])))
                throw new Error(`再開できるリポジトリがありません: ${info.repoFull}`);
            layoutDetected = await detectLayout(state);
            const tiers = tiersOf(layoutDetected);
            err(`[INFO]   リポジトリの構成: ${layoutDetected} 層（${tiers.join(" ")}）`);
            for (const t of tiers)
                if (!tierAvailable(env, t))
                    throw new Error(
                        `リポジトリは ${layoutDetected} 層ですが、${t} の組織が、鍵一式にありません（bootstrap.ts --add-orgs で追加してください）。`,
                    );
            if (!opts.resume) {
                await chk.chk(
                    `指定した層数（${layout} 層）のとおりに、ブランチができた`,
                    () => layoutDetected === layout,
                );
                if (mid !== undefined) await verifyInterrupt(rc, chk, state, mid, initOut); // 中断→再開（--interrupt）: 止まった時点の状態と、再開が正しかったこと
                await verifyBasics(rc, chk, state, tools, tiers);
                await verifyAdmin(rc, chk, state, info, initOut, opts, nativePath);
                const logs = [
                    { name: "sft-create の出力", text: rc.readFile(initOut) },
                    { name: "sft-create-rerun の出力", text: rc.readFile(`${tmp}/sft-create-rerun.out`) },
                ];
                await verifyNoLeaks(rc, chk, logs);
            }
            // 実行の ID が、同じ時刻の別の実行と重ならないよう、ジョブ名は、毎回、時刻付きの別の名前にする
            const d = new Date();
            const hms = `${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;
            const h: HelloEnv = {
                rc,
                chk,
                repo,
                state,
                info,
                opts,
                tiers,
                elapsed: (label) => err(`[INFO]   経過時間: ${formatElapsed(Date.now() - startMs)}（${label}）`),
                flaky,
                jobRelease: `e2e-hello-${hms}`,
                jobDelete: `e2e-hello-delete-${hms}`,
            };
            if (opts.noActions) err("[INFO] GitHub Actions の実行確認を省略しました（--no-actions）。");
            else {
                err(`[INFO] GitHub Actions を実行します（各待ち: 最大 ${env.E2E_WF_TIMEOUT ?? "1200"} 秒）...`);
                await helloFlow(h, opts.resume);
            }
            // --add-tier の確認（新しく作った 1 層のリポジトリのとき。staging の組織が必要）
            if (opts.addTierCheck && !opts.resume && layoutDetected === 1) {
                if (tierAvailable(env, "staging")) {
                    await addTierCheck(h);
                    h.elapsed("--add-tier の確認の終了");
                } else
                    err(
                        "[INFO] --add-tier の確認を省略しました（鍵一式に staging の組織がありません。bootstrap.ts --add-orgs で追加できます）。",
                    );
            }
        }

        // 4. 後掃除
        if (opts.keep) {
            err("[INFO] テスト用のものは、削除せずに残しました（次回の e2e の最初に、自動で削除されます）。");
            err(`[INFO]   リポジトリ: https://github.com/${info.repoFull}`);
            err("[INFO]   すぐに削除する場合: node tests/e2e/cleanup-cli.ts --yes");
        } else if (!(await cleanupAll(rc, "delete"))) cleanRc = 1;
    } catch (e) {
        err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
        cleanRc = 1;
        chk.fail++;
    } finally {
        stopWatching();
        if (aliasesSaved) await aliasRestore(rc, join(tmp, "aliases.txt")).catch(() => false);
        try {
            rc.removeDir(tmp); // 認証 URL のファイルを残さない
        } catch {
            // 一時フォルダの後始末の失敗は、結果に影響させない
        }
    }

    err("");
    err("[HEADER] 結果");
    err(`[INFO]   確認: ${chk.pass} 件成功 / ${chk.fail} 件失敗`);
    err(`[INFO]   経過時間: ${formatElapsed(Date.now() - startMs)}（全体）`);
    if (cleanRc !== 0)
        err("[ERROR]   後掃除に失敗したものがあります。node tests/e2e/cleanup-cli.ts で確認してください。");
    const commit = await box.run("git", ["-C", root, "rev-parse", "--short", "HEAD"]).then(
        (r) => r.stdout.trim(),
        () => "",
    );
    const dirty = await box.run("git", ["-C", root, "status", "--porcelain"]).then(
        (r) => r.stdout.trim() !== "",
        () => false,
    );
    const sftVersion = await box.run("node", [e2eSft !== "" ? e2eSft : join(root, "bin", "sft.js"), "--version"]).then(
        (r) => r.stdout.trim(),
        () => "",
    );
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, "0");
    err(
        "[INFO]   検証の記録（成功したときだけ、doc/dev-reference.md 9.7 の表に追記する。省いた確認は、結果の欄に書く）:",
    );
    console.log(
        recordLine({
            os: osLabel({
                platform: process.platform,
                arch: process.arch,
                isWsl: process.platform === "linux" && (process.env.WSL_DISTRO_NAME ?? "") !== "",
            }),
            node: process.versions.node,
            sft: sftVersion,
            commit,
            dirty,
            date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
            result: `e2e ${chk.pass} 件成功 / ${chk.fail} 件失敗（${recordOptions(opts, layoutDetected)}）`,
        }),
    );
    if (chk.fail === 0 && cleanRc === 0) {
        err("[SUCCESS] e2e: すべて成功しました（移植済みの範囲）。");
        return 0;
    }
    err("[ERROR] e2e: 失敗がありました。");
    return 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).then(
        (c) => process.exit(c),
        (e) => {
            console.error(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            process.exit(2);
        },
    );
}
