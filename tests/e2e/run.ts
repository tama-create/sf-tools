// tests/e2e/run.ts - sft の通し検証（e2e）。実際の GitHub / Salesforce で、プロジェクトの作成から確認までを自動実行する
// tests/e2e/run.sh の移し先（段階 6 の C。doc/stage6-plan.md 4.2）。シェル版のコマンド（sf-job.sh など）ではなく、sft のコマンドだけを使う。
// 部品: run-input.ts（質問への入力）・shims.ts（差し替えコマンド）・run-core.ts（確認の記録・sft の実行）・run-project.ts（作成と確認）・
// repo-state.ts（リポジトリの状態）・cleanup.ts（前掃除・後掃除）・context.ts（鍵一式・ガード）。
//
// 【いまの範囲】（段階的に移植中。残りは doc/stage6-plan.md 4）
//   済み: 前掃除 → sft project create（Phase 1〜10）→ Secret・Variable・ブランチ・ワークフロー・管理者用フォルダの確認 → Token の漏れの確認 →
//         Hello World のリリースと削除（sft job → sft → dryrun → push → PR → wf-validate → マージ → wf-release → 印・wf-sequence）→ sft pr・sft deploy の拒否 →
//         再削除 → --add-tier（1 層のとき）→ 後掃除・検証の記録。--resume（Hello World の部分だけ）
//   未移植: --interrupt（中断→再開）
//
// 【使い方】 node tests/e2e/run.ts [オプション]
//
// 【前提】
//   ・node tests/e2e/doctor.ts で、足りないものを確認できる（読み取りのみ）
//   ・~/.sf-tools-e2e/fixture.env（鍵一式。bootstrap.ts で作成。E2E_FIXTURE 環境変数で場所を変更できる）
//   ・gh のログインユーザーが、fixture.env の E2E_GH_USER であること（テスト用の組織の管理者）
//   ・gh に delete_repo の権限があること: gh auth refresh -h github.com -s delete_repo
//   ・E2E_SFT: 動かす sft の入口（sft.js）。省くと、このリポジトリの bin/sft.js（dist を作ってあること）
//   ・E2E_TOOLS_BRANCH（development または main。既定 development）: sft project create の版の選択に答える版
//
// 【オプション】
//   --cleanup     : 終了時に、テスト用のものを削除する（既定は削除しない。次回の前掃除、または cleanup-cli.ts で削除される）
//   --keep        : 何もしない（既定が「削除しない」のため）
//   --with-args   : sft project create に、引数 --owner / --project を付けて実行する（既定は、引数なしの対話）
//   --layout N    : 新しく作るリポジトリの層数（1 = main のみ（既定）/ 2 = main + staging / 3 = main + staging + develop）。
//                   2・3 には、鍵一式に staging（3 は develop も）の組織が必要
//   --no-actions  : GitHub Actions の実行確認（Hello World のリリースと削除）を省略する
//   --no-add-tier : --add-tier の確認（1 層のとき、最後に staging を足し、その PR をマージする。約 6 分）を省略する
//   -y, --yes     : 開始の確認（続行しますか？）を省略する
//   -h, --help    : このヘルプを表示する
//
// 守るもの: 実行前のガード（guards.ts）を通る前は、何も操作しない。GitHub Actions 上では、専用のワークフロー以外から実行できない。
//   sf のエイリアスは、実行前の状態に戻す（認証 URL でのログインで置き換わるため）。削除は、名前の形式とオーナーが一致するものだけ
import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { realToolbox } from "../../src/io/toolbox.ts";
import { cleanupAll } from "./cleanup.ts";
import { fixturePath, loadFixtureEnv, passGuard, realCleanupCtx } from "./context.ts";
import { layoutTiers, nativePath, tierAvailable, tierUrl } from "./guards.ts";
import { findLatestProject, osLabel, recordLine, toolsBranch } from "./report.ts";
import { Checker, formatElapsed } from "./run-core.ts";
import { type HelloEnv, helloFlow } from "./run-hello.ts";
import {
  detectLayout,
  freshStart,
  openRepo,
  type ProjectInfo,
  projectInfo,
  type RunCtx,
  type RunOpts,
  showCreateFailure,
  tiersOf,
  verifyAdmin,
  verifyBasics,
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
        if (v === undefined || v === "") return { kind: "error", message: "--layout には、1・2・3 のいずれかを指定してください。" };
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
      message: "--layout は、新しくリポジトリを作るときだけ指定できます（--resume では、リポジトリの構成を自動で判定します）。",
    };
  if (opts.interrupt && opts.resume) return { kind: "error", message: "--interrupt は、新しくリポジトリを作るときだけ指定できます。" };
  if (opts.interrupt) return { kind: "error", message: "--interrupt は、まだ移植していません（シェル版: tests/e2e/run.sh）。" };
  return { kind: "run", opts };
}

/** 検証の記録の結果の欄に書く、実行の条件（省いた確認を含む） */
export function recordOptions(opts: RunOpts, layout: number): string {
  const parts = [`${layout} 層`];
  if (opts.withArgs) parts.push("--with-args");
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
  const file = fixturePath(process.env);
  let mode: string | null = null;
  if (process.platform !== "win32") {
    try {
      mode = (statSync(file).mode & 0o777).toString(8);
    } catch {
      mode = null;
    }
  }
  const loaded = loadFixtureEnv(box, process.env, file, mode);
  if (loaded.error !== null) {
    err(`[ERROR] ${loaded.error}`);
    return 1;
  }
  const guard = await passGuard(box, loaded.env);
  if (!guard.ok) {
    err(`[ERROR] ${guard.reason}`);
    return 1;
  }
  const env = guard.env;
  // 子のコマンド（sf・gh・sft）にも、GITHUB_ACTIONS・CI を渡さない
  delete process.env.GITHUB_ACTIONS;
  delete process.env.CI;
  const sf = await box.run("sf", ["--version"], { timeoutMs: 60_000 }).catch(() => null);
  if (sf === null || sf.code !== 0) {
    err("[ERROR] sf の終了コードが 0 ではないため、処理を中断しました（npm 版の Salesforce CLI が前提です）。");
    return 1;
  }
  const tools = toolsBranch(env);
  if (tools === null) {
    err(`[ERROR] E2E_TOOLS_BRANCH は development または main にしてください（値: ${env.E2E_TOOLS_BRANCH ?? ""}）。`);
    return 1;
  }
  const needTiers = layoutTiers(layout) ?? [];
  for (const t of needTiers) {
    if (!tierAvailable(env, t)) {
      err(`[ERROR] ${layout} 層の検証には、${t} の組織が必要ですが、鍵一式にありません（bootstrap.ts --add-orgs で追加してください）。`);
      return 1;
    }
  }

  const base = realCleanupCtx(box, env, true);
  const tmp = base.makeTempDir("e2e-run");
  const shimDir = join(tmp, "shims");
  const urlFile = (suffix: string): string => join(tmp, `sfdx-url${suffix}.txt`);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const e2eSft = env.E2E_SFT ?? "";
  const rc: RunCtx = {
    ...base,
    // 鍵一式の値（E2E_OWNER など）は、プロセスの環境変数ではなく、読み込んだ環境にある。リポジトリ操作の部品（E2eRepo）が読めるよう、道具の箱の env を差し替える
    box: { ...box, env: (name: string) => env[name] },
    env,
    tmp,
    shimDir,
    sft: ["node", e2eSft !== "" ? e2eSft : join(root, "bin", "sft.js")],
    now: () => Date.now(),
    platform: process.platform,
    toolsRoot: root,
    isDir: (p) => {
      try {
        return statSync(nativePath(p)).isDirectory();
      } catch {
        return false;
      }
    },
    appendFile: (p, t) => appendFileSync(p, t, "utf8"),
    makeDir: (p) => mkdirSync(nativePath(p), { recursive: true }),
    askYn: async (q) => {
      const k = await box.input.readKey(`${q} [y/N/q] `);
      if (k === null || k === "\u0003" || /^[qQ]$/.test(k.trim())) throw new Error("中断しました。");
      return /^[yY]$/.test(k.trim());
    },
    extraEnv: {
      E2E_SHIM_DIR: shimDir,
      E2E_SFDX_URL_FILE: urlFile(""),
      E2E_SFDX_URL_FILE_STG: urlFile("-stg"),
      E2E_SFDX_URL_FILE_DEV: urlFile("-dev"),
      E2E_TMP: tmp,
    },
  };

  const chk = new Checker((l, s) => err(`[${l}] ${s}`));
  let cleanRc = 0;
  let layoutDetected = layout;
  let aliasesSaved = false;
  const flaky = { count: 0 };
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
    if (opts.resume) {
      const latest = findLatestProject(rc.fs.listDir(nativePath(`${env.E2E_HOME_ROOT ?? ""}/${env.E2E_OWNER ?? ""}`)));
      if (latest === null)
        throw new Error(
          `再開できる、前回のテスト用の作業フォルダがありません（${env.E2E_HOME_ROOT ?? ""}/${env.E2E_OWNER ?? ""}/e2e-日時）。`,
        );
      info = projectInfo(env, opts.withArgs, latest);
      err(`[HEADER] 再開（--resume）: 前回残したテスト用リポジトリを使います（${info.repoFull}）`);
      err("[INFO]   前掃除・sft project create は、行いません。Hello World の部分だけを、再実行します。");
    } else {
      const fresh = await freshStart(rc, opts, layout, tools);
      info = fresh.info;
      initRc = fresh.initRc;
      initOut = fresh.initOut;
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
        await chk.chk(`指定した層数（${layout} 層）のとおりに、ブランチができた`, () => layoutDetected === layout);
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
          err("[INFO] --add-tier の確認を省略しました（鍵一式に staging の組織がありません。bootstrap.ts --add-orgs で追加できます）。");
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
  if (cleanRc !== 0) err("[ERROR]   後掃除に失敗したものがあります。node tests/e2e/cleanup-cli.ts で確認してください。");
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
  err("[INFO]   検証の記録（成功したときだけ、doc/dev-reference.md 9.7 の表に追記する。省いた確認は、結果の欄に書く）:");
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
