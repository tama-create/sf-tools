// sft project verify: 実際のリポジトリと組織で、リリース・削除が動くことを検証する（管理者向け）。phases/init/verify.sh の移し先。
// 誰も使わない Hello World の Apex（SfToolsE2eHello / SfToolsE2eHelloTest）を、各段階にリリースして、削除する。
// オプション: --plan（診断と実行内容の表示だけ）・--no-metasync（環境の確認の wf-metasync を省く）・--cleanup（削除だけ）
// 流れ:
//   0. GitHub Actions の上・force-* でない・origin が GitHub でない・gh の認証ユーザーがオーナー（組織なら有効な管理者）でなければ止める。
//      段階はリモートのブランチから（main は必須。staging があれば staging、develop と staging の両方があれば develop も。develop → staging → main）
//   1. 診断（diag.ts の runDiag。不足があれば止める）。--cleanup 以外は、検証用と同じパスのファイルが、どれかの段階にあれば止める
//   2. 実行内容の表示（段階ごとの組織の名前・種類・接続ユーザー。本番・種類を判定できない組織は、そう書く）。--plan はここで 0
//   3. 管理者向けの警告と確認（本番を含むときは、文面で明示する）。SF_VERIFY_CONFIRMED=1 なら省く（sf-project から呼ばれたとき）
//   3b. 環境の確認（--cleanup 以外）: SF_TOOLS_BRANCH が main か development・~/sf-tools/logs/*.log に Token・認証 URL がない・
//      wf-metasync を手動で 1 回動かして成功する（JWT ログインと sf-tools の取得のステップも。--no-metasync で省く）。NG があれば止める
//   4. リリース（--cleanup 以外）: main の先頭から verify-hello-HHMMSS を作り（クラスのファイル・リリース対象・空の削除対象）、
//      段階ごとに PR → wf-validate → マージ → wf-release。失敗したワークフローは、ログの末尾を表示して 1 回だけ再実行する。
//      段階ごとに確かめる: その段階の JWT ログインが成功・ほかの段階のログインは skipped・接続ユーザーが登録済みでログに出ている・
//      ログにクラス名が出ている（Slack の通知の成功は、注意の表示だけ）。確認の失敗は記録して続け、流れの失敗は案内を出して 1
//   5. 削除: main の先頭から verify-hello-delete-HHMMSS（ファイルの削除と削除対象。--cleanup では # @ignore-missing を付ける）を作り、
//      同じ順に PR → wf-validate → マージ → wf-release と、同じ確認
//   5b. 作業用ブランチを消す（名前が verify-hello(-delete)-HHMMSS で、開いている PR がないものだけ）。途中で止めたときは残す
//   6. 確認の成功・失敗の件数。終了コード: 0 = すべて成功（--plan を含む）/ 1 = 失敗した確認がある・止めた / 20 = 確認待ち（AI 操作）
// 未了: --components・--validate-only・--with-objects（パターン別のサンプル: lib/verify-samples.sh）・ログファイル（verify.log）
import type { Ask } from "./ai-answers.ts";
import { runDiag, tierSuffix } from "./diag.ts";
import { stripTermCodes } from "./log-format.ts";
import { maskSecrets } from "./mask.ts";
import { originRepo } from "./origin.ts";
import { orgKindLabel } from "./project-status.ts";
import type { Toolbox } from "./toolbox.ts";
import { ghOwnerProblem } from "./update-secret.ts";
import { EMPTY_TARGET, HELLO_SET, VerifyGh, type VerifySet } from "./verify-gh.ts";

export type ProjectVerifyDeps = {
  folderName: string;
  /** セットアップの診断（✗ の数）。省くと diag.ts の runDiag */
  diag?: (box: Toolbox, repo: string, tiers: readonly string[]) => Promise<number>;
};

class Stop extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const TOKEN_RE = /ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[bp]-[0-9A-Za-z-]{20,}|force:\/\/\S*:\S*:[^@\s]{20,}@/;
const JOB_RE = /^verify-hello(-delete)?-[0-9]{6}$/;
const TIER_ORDER = ["develop", "staging", "main"] as const;

/** ワークフローの、段階のログインのステップ名（文言を中立化する前に作られたリポジトリは、古い名前） */
export function loginStepNames(tier: string): string[] {
  const old: Record<string, string> = { main: "本番組織", staging: "ステージング組織", develop: "開発組織" };
  return [`${tier} の組織にログイン（JWT）`, `${old[tier] ?? tier}にログイン（JWT）`];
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
  cleanup: boolean;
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

/** 段階のログインのステップの結果。候補の名前を 1 回ずつ読み、どれもなければ新しい名前を既定の回数まで読み直す */
async function loginConclusion(r: Run, id: number, tier: string): Promise<string> {
  const names = loginStepNames(tier);
  for (const n of names) {
    const c = await r.g.stepConclusion(id, n, 1);
    if (c !== "") return c;
  }
  return r.g.stepConclusion(id, names[0] as string);
}

/** 段階ごとの確認（その段階の組織に入り、別の組織に入っていないか） */
async function evidence(r: Run, tier: string, id: number, kind: string): Promise<void> {
  const sfx = tierSuffix(tier);
  const user = r.vars.get(`SF_USERNAME_${sfx}`) ?? "";
  check(r, `${kind}（${tier}）: ${tier} の組織への JWT ログインが成功した`, (await loginConclusion(r, id, tier)) === "success");
  for (const u of TIER_ORDER) {
    if (u === tier) continue;
    const c = await loginConclusion(r, id, u);
    if (c !== "") check(r, `${kind}（${tier}）: ${u} の組織へのログインは、実行されていない（別の組織に入っていない）`, c === "skipped");
    else err(r, `[WARNING]   [注意] ${kind}（${tier}）: ${u} のログインのステップを、見つけられませんでした（古いワークフローの可能性）。`);
  }
  check(r, `${kind}（${tier}）: ${tier} の接続ユーザー（SF_USERNAME_${sfx}）が、登録されている`, user !== "");
  if (user !== "")
    check(r, `${kind}（${tier}）: ログインしたユーザーが、${tier} の接続ユーザー（${user}）と一致する`, await r.g.logHas(id, user));
  check(r, `${kind}（${tier}）: ログに、${r.set.marker} が出ている`, await r.g.logHas(id, r.set.marker));
  const log = (await r.g.log(id)) ?? "";
  const slack = log.split("\n").some((l) => /Slack (の応答|response)/.test(l) && l.includes('"ok":true'));
  if (!slack)
    err(
      r,
      `[WARNING]   [注意] ${kind}（${tier}）: Slack への通知の成功（ok:true）を、確認できませんでした（検証の成否には、含めません）。`,
    );
}

/** PR → wf-validate → マージ → wf-release。最後まで進めば、wf-release の実行 ID。途中で失敗すれば null */
async function prFlow(
  r: Run,
  label: string,
  branch: string,
  title: string,
  base: string,
  mode: "release" | "delete",
): Promise<number | null> {
  const bVal = await r.g.latestPrRun("wf-validate.yml", branch);
  const bRel = await r.g.latestPrRun("wf-release.yml", branch);
  const pr = await r.g.prCreate(branch, title, "sft project verify による検証（Hello World）。", base);
  if (!check(r, `${label}: PR を作成した（${base} 向け）`, pr !== null) || pr === null) return null;
  const val = await r.g.waitPrRun("wf-validate.yml", branch, bVal);
  if (!check(r, `${label}: wf-validate（検証）が実行され、完了した`, val !== null) || val === null) return null;
  if (!check(r, `${label}: wf-validate が成功した`, await runOk(r, val, `${label}: wf-validate`))) return null;
  if (!check(r, `${label}: PR をマージした`, await r.g.prMerge(pr))) return null;
  if (mode === "release" && !r.left.includes(base)) r.left.push(base); // マージした時点から、組織にクラスが入った可能性がある
  const rel = await r.g.waitPrRun("wf-release.yml", branch, bRel);
  if (!check(r, `${label}: wf-release が実行され、完了した`, rel !== null) || rel === null) return null;
  if (!check(r, `${label}: wf-release が成功した`, await runOk(r, rel, `${label}: wf-release`))) return null;
  return rel;
}

async function makeReleaseBranch(r: Run, branch: string): Promise<boolean> {
  const sha = await r.g.branchSha("main");
  if (!sha || !(await r.g.branchCreate(branch, sha))) return false;
  for (const p of r.set.paths("all")) {
    if (!(await r.g.filePut(branch, p, r.set.content(p) ?? "", "verify: Hello World を追加"))) return false;
  }
  if (!(await r.g.filePut(branch, `sf-tools/release/${branch}/deploy-target.txt`, r.set.deployTarget(), "verify: リリース対象")))
    return false;
  return r.g.filePut(branch, `sf-tools/release/${branch}/remove-target.txt`, EMPTY_TARGET, "verify: 削除対象（なし）");
}

async function makeDeleteBranch(r: Run, branch: string): Promise<boolean> {
  const sha = await r.g.branchSha("main");
  if (!sha || !(await r.g.branchCreate(branch, sha))) return false;
  for (const p of r.set.paths("stage1")) {
    if (!(await r.g.fileDelete(branch, p, "verify: Hello World を削除"))) return false;
  }
  if (!(await r.g.filePut(branch, `sf-tools/release/${branch}/deploy-target.txt`, EMPTY_TARGET, "verify: リリース対象（なし）")))
    return false;
  // --cleanup: どこまで消えているか分からないため、存在しない削除対象をエラーにしない（sf-release が解釈する）
  const target = `${r.cleanup ? "# @ignore-missing\n" : ""}${r.set.removeTarget("stage1")}`;
  return r.g.filePut(branch, `sf-tools/release/${branch}/remove-target.txt`, target, "verify: 削除対象");
}

function logsClean(r: Run): boolean {
  const home = r.box.env("HOME") || r.box.env("USERPROFILE") || "";
  const dir = `${home}/sf-tools/logs`;
  let found = false;
  for (const name of r.box.files.listDir(dir)) {
    if (!name.endsWith(".log")) continue;
    let text = "";
    try {
      text = r.box.files.readText(`${dir}/${name}`);
    } catch {
      continue;
    }
    if (TOKEN_RE.test(text)) {
      err(r, `[ERROR]     Token（または認証 URL）らしい文字列が、ログに残っています: ${dir}/${name}`);
      found = true;
    }
  }
  return !found;
}

async function metasyncCheck(r: Run): Promise<void> {
  const id = await r.g.dispatch("wf-metasync.yml", "main");
  if (!check(r, "環境（wf-metasync）: 起動した", id !== null) || id === null) return;
  if (!check(r, "環境（wf-metasync）: 完了した", await r.g.waitRun(id))) return;
  if (!check(r, "環境（wf-metasync）: 成功した（Salesforce → Git の同期）", await runOk(r, id, "wf-metasync"))) return;
  check(
    r,
    "環境（wf-metasync）: Salesforce 組織への JWT ログインが成功した",
    (await r.g.stepConclusion(id, "Salesforce 組織にログイン")) === "success",
  );
  check(
    r,
    "環境（wf-metasync）: sf-tools の取得が成功した（公開リポジトリを、Token なしで clone）",
    (await r.g.stepConclusion(id, "自動化ツール（sf-tools）を取得")) === "success",
  );
}

function guidance(r: Run, repo: string): void {
  err(r, "");
  err(r, "[ERROR] 検証を、途中で止めました。");
  if (r.left.length > 0) {
    err(r, `[WARNING]   Hello World が、次の段階の組織に、残っている可能性があります: ${r.left.join(" ")}`);
    err(r, "[WARNING]   削除のみを、やり直すには、次を実行してください: sft project verify --cleanup");
  }
  err(r, `[WARNING]   PR が残っているときは、GitHub の画面で、確認してください（https://github.com/${repo}/pulls）。`);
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

async function verify(args: readonly string[], box: Toolbox, deps: ProjectVerifyDeps, ask: Ask): Promise<number> {
  let plan = false;
  let cleanup = false;
  let noMetasync = false;
  for (const a of args) {
    if (a === "--plan") plan = true;
    else if (a === "--cleanup") cleanup = true;
    else if (a === "--no-metasync") noMetasync = true;
    else if (a === "--components" || a === "--validate-only" || a === "--with-objects")
      throw new Stop(1, `${a} は、まだ移していません。シェル版の sf-project.sh --verify ${a} を使ってください。`);
    else throw new Stop(1, `不明なオプションです: ${a}`);
  }
  if (box.env("GITHUB_ACTIONS") === "true") throw new Stop(1, "GitHub Actions 上では、実行できません。");
  if (!deps.folderName.startsWith("force-")) throw new Stop(1, "force-* フォルダで実行してください。");
  const origin = await originRepo(box);
  if (origin.kind !== "ok") throw new Stop(1, "origin が GitHub のリポジトリではありません（origin を確認してください）。");
  const repo = `${origin.owner}/${origin.repo}`;
  const out = (l: string) => box.output.err(l);
  out(`=== リポジトリの検証（${repo}） ===`);
  const owner = await ghOwnerProblem(box, origin.owner);
  if (owner !== null) throw new Stop(1, owner);
  const g = new VerifyGh(box, repo);
  const list = await g.branches();
  if (list === null) throw new Stop(1, "ブランチの一覧を取得できません。");
  const tiers = verifyTiers(list);
  if (tiers === null) throw new Stop(1, "ブランチ main が見つかりません。");
  const r: Run = { box, g, set: HELLO_SET, cleanup, ok: 0, ng: 0, flaky: 0, left: [], vars: new Map() };

  // 1. 診断
  if ((await (deps.diag ?? runDiag)(box, repo, tiers)) > 0)
    throw new Stop(1, "セットアップに不足があるため、検証を始められません（上の「直し方」を実行してください）。");
  if (!cleanup) {
    for (const t of tiers) {
      for (const p of r.set.paths("all")) {
        if ((await g.fileSha(t, p)) !== null) {
          out(`[ERROR]   ${t} ブランチに、検証用と同じ名前のファイルが、すでにあります: ${p}`);
          out(
            "[WARNING]   このまま実行すると、そのクラスを、上書きして、削除します。前回の検証の残りであれば、sft project verify --cleanup を実行してください。",
          );
          throw new Stop(1, `検証用と同名のクラスのファイルが、すでにあります（${t}: ${p}）。`);
        }
      }
    }
  }

  // 2. 実行内容の表示
  let needProd = false;
  out("");
  out("  【これから行うこと】");
  out(`    リポジトリ : ${repo}`);
  out("    段階（リリースの順）:");
  for (const t of tiers) {
    const sfx = tierSuffix(t);
    for (const n of ["SF_ORG_KIND", "SF_ORG_NAME", "SF_USERNAME"]) r.vars.set(`${n}_${sfx}`, await g.variable(`${n}_${sfx}`));
    const kind = r.vars.get(`SF_ORG_KIND_${sfx}`) ?? "";
    const prod = !["developer", "sandbox", "trial"].includes(kind);
    if (prod) needProd = true;
    out(
      `      ${t} → ${r.vars.get(`SF_ORG_NAME_${sfx}`) || "（名前なし）"} / ${orgKindLabel(kind || "unknown")} / ${r.vars.get(`SF_USERNAME_${sfx}`) || "（ユーザー未設定）"}${prod ? "  ← 本番（または、種類を判定できない）組織" : ""}`,
    );
  }
  const n = tiers.length;
  if (cleanup) out(`    内容       : 削除のみ（Hello World のクラスを、各段階の組織から消す。${n} 本の PR）`);
  else {
    out(`    内容       : Hello World（${HELLO_SET.marker} / SfToolsE2eHelloTest）を、各段階にリリースして、削除する`);
    out(
      `                 PR を ${n * 2} 本（リリース ${n}・削除 ${n}）作成してマージする。組織のクラスと、リポジトリのファイルは、最後に消える`,
    );
    out(
      `    最初の確認 : 環境全体（SF_TOOLS_BRANCH・ログに Token が残っていないこと${noMetasync ? "" : "・wf-metasync の実行"}）。NG があれば、リリースへ進みません`,
    );
    if (!noMetasync)
      out("                 ※ wf-metasync は、Salesforce（main の組織）の変更を、main に同期します。変更があれば、main にコミットされます");
  }
  const est = n * (cleanup ? 1 : 2) * 3 + (!cleanup && !noMetasync ? 3 : 0);
  out(`    目安の時間 : 約 ${est} 分（Actions の混み具合で、前後します）`);
  out("    残るもの   : リポジトリに、PR・コミットの履歴（作業用ブランチは、最後に削除します）。Slack に、通知（段階ごとに数通）");
  if (plan) {
    out("[INFO] --plan のため、ここで終了します（何も変更していません）。");
    return 0;
  }

  // 3. 確認
  if (box.env("SF_VERIFY_CONFIRMED") !== "1") {
    out("");
    for (const l of [
      "!!  実際のリポジトリと組織に、リリースします",
      "    Hello World を、リリースして、削除します",
      "    管理者以外は、実行しないでください",
    ])
      out(l);
    out("");
    if (needProd) out("  本番（または、種類を判定できない）組織に、Hello World を、リリースして、削除します。");
    const a = await ask("", `${needProd ? "本番の組織を含みます。" : ""}${repo} の検証を始めますか？`);
    if (a === "need") throw new Stop(20, "");
    if (a !== "yes") throw new Stop(1, "中断しました。");
  }

  const st = stamp(box);
  const jobRelease = `verify-hello-${st}`;
  const jobDelete = `verify-hello-delete-${st}`;

  // 3b・4. 環境の確認とリリース
  if (!cleanup) {
    out("=== 環境の確認 ===");
    const stopIfNg = () => {
      if (r.ng === 0) return;
      out("");
      out("[ERROR] 環境の確認で、NG があります。これ以上は、進みません（リリースも、wf-metasync も、行っていません）。");
      out("[WARNING]   上の [NG] を直してから、もう一度、実行してください。");
      throw new Stop(1, "");
    };
    const tb = await g.variable("SF_TOOLS_BRANCH");
    out(`[INFO]     SF_TOOLS_BRANCH = ${tb || "（未設定）"}`);
    check(r, "環境: SF_TOOLS_BRANCH が、main または development である", tb === "main" || tb === "development");
    check(r, "環境: ローカルのログに、Token・認証 URL が残っていない", logsClean(r));
    stopIfNg();
    if (!noMetasync) await metasyncCheck(r);
    else out("[INFO]   wf-metasync の実行は、省略しました（--no-metasync）。");
    stopIfNg();
    out(`=== リリース（${tiers.join(" ")}） ===`);
    let stopped = !check(
      r,
      `リリース用のブランチ ${jobRelease} を作成した（Hello World のファイルとリリース対象）`,
      await makeReleaseBranch(r, jobRelease),
    );
    for (const t of stopped ? [] : tiers) {
      const id = await prFlow(r, `リリース（${t}）`, jobRelease, "verify: Hello World をリリース", t, "release");
      if (id === null) {
        stopped = true;
        break;
      }
      await evidence(r, t, id, "リリース"); // 確認の失敗は記録して続ける（削除まで行って、組織を元に戻すため）
    }
    if (stopped) {
      guidance(r, repo);
      return 1;
    }
  }

  // 5. 削除（--cleanup は、どの段階に残っているか分からないため、すべての段階を対象にする）
  out(`=== 削除（${tiers.join(" ")}） ===`);
  if (cleanup) r.left.push(...tiers);
  let stopped = !check(
    r,
    `削除用のブランチ ${jobDelete} を作成した（Hello World のファイルの削除と削除対象）`,
    await makeDeleteBranch(r, jobDelete),
  );
  for (const t of stopped ? [] : tiers) {
    const id = await prFlow(r, `削除（${t}）`, jobDelete, "verify: Hello World を削除", t, "delete");
    if (id === null) {
      stopped = true;
      break;
    }
    await evidence(r, t, id, "削除");
    r.left = r.left.filter((x) => x !== t);
  }
  if (stopped) {
    guidance(r, repo);
    return 1;
  }

  // 5b・6. 後始末と結果
  await deleteJobBranches(r, cleanup ? [jobDelete] : [jobRelease, jobDelete], repo);
  out("");
  out("=== 結果 ===");
  out(`[INFO]   確認: ${r.ok} 件成功 / ${r.ng} 件失敗`);
  if (r.flaky > 0) out(`[WARNING]   再実行で成功したワークフローが ${r.flaky} 件あります（一時的な失敗の可能性）。`);
  if (r.ng === 0) {
    out(`[SUCCESS] 検証: すべて成功しました。${repo} は、段階ごとの組織に対して、リリースと削除が動いています。`);
    return 0;
  }
  out("[ERROR] 検証: 失敗した確認があります（上の [NG] を確認してください）。");
  return 1;
}

export async function runProjectVerify(args: readonly string[], box: Toolbox, deps: ProjectVerifyDeps, ask: Ask): Promise<number> {
  try {
    return await verify(args, box, deps, ask);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
    return e.code;
  }
}
