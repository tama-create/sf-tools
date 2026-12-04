// sft job: 作業用のブランチを GitHub に作り、ジョブフォルダにクローンして、ランチャーを開く（bin/sf-job.sh の移し先）。
// 作業フォルダ（admin・force-* の外）で実行する。オーナーの権限の確認はしない（開発者が毎日使うため。読み書きの権限は GitHub が確かめる）。
// AI 操作（SF_TOOLS_AI=1）では、gh のログインもランチャーも動かさず、クローンまでで終わる（doc/ai-operation-design.md 11.3）。
// 質問の名前: job.existing（同名のブランチがあるとき）・job.create（最後の確認）。答えがなければ 20（ブランチの作成・クローンの前）。
// 未了: 対話（オーナー・プロジェクトの番号選び・入力、ジョブ名の入力、gh auth login）。今は --project・--owner（クローンから 1 つに
//   決まれば省ける）と --name が必要。ランチャーを開く本体は、sft（引数なし）の移植まで、シェル版の sf-start.sh を呼ぶ
import type { Ask } from "./ai-answers.ts";
import { normalizeProjectName } from "./identity.ts";
import { discoverClones } from "./origin.ts";
import type { Toolbox } from "./toolbox.ts";

export type JobDeps = {
  /** 今いるフォルダの名前（admin・force-* なら止める） */
  folderName: string;
  /** 今いるフォルダの絶対パス（表示用） */
  cwd: string;
  /** クローン先でランチャーを開く（閉じるまで戻らない）。戻り値は終了コード。起動できなければ null */
  startLauncher: (repoDir: string) => Promise<number | null>;
};

const OWNER_RE = /^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const JOB_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,49}$/;
const RESERVED_JOB_NAMES = ["main", "staging", "develop", "admin"];

class Stop extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function parseArgs(args: readonly string[]): { owner: string; project: string; name: string } {
  const got = { owner: "", project: "", name: "" };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const v = args[i + 1] ?? "";
    const key = a === "--owner" ? "owner" : a === "--project" ? "project" : a === "--name" ? "name" : null;
    if (key === null) throw new Stop(1, `不明なオプションです: ${a}\n使い方: sft job [--project XXXX] [--owner OWNER] [--name ジョブ名]`);
    if (v === "") throw new Stop(1, `${a} に値を指定してください。`);
    got[key] = v;
    i++;
  }
  return got;
}

/** ジョブ名を使えるか（使えなければ理由） */
export function jobNameProblem(name: string): string | null {
  if (!JOB_RE.test(name)) return "無効なジョブ名です。英数字・ハイフン・アンダースコアのみ使用可能です（例: JOB-20260323）";
  if (RESERVED_JOB_NAMES.includes(name)) return `この名前は、環境ブランチ・管理者用のブランチの名前のため、使えません: ${name}`;
  return null;
}

async function gh(box: Toolbox, args: string[]) {
  return box.run("gh", args).catch(() => null);
}

/** オーナーと XXXX を決める（引数 → 作業フォルダの直下のジョブフォルダにある force-* のクローンの origin） */
async function resolveIdentity(box: Toolbox, owner: string, project: string): Promise<{ owner: string; project: string }> {
  if (owner !== "" && !OWNER_RE.test(owner)) throw new Stop(1, `--owner の形が正しくありません: ${owner}`);
  let name = "";
  if (project !== "") {
    const n = normalizeProjectName(project);
    if (n === null) throw new Stop(1, `--project の形が正しくありません: ${project}`);
    name = n;
  }
  if (owner !== "" && name !== "") return { owner, project: name };
  const clones = (await discoverClones(box, "."))
    .filter((c) => owner === "" || c.owner === owner)
    .filter((c) => name === "" || c.repo === `force-${name}`);
  const kinds = [...new Set(clones.map((c) => `${c.owner} ${c.repo}`))];
  if (kinds.length === 1) {
    const [o, r] = (kinds[0] as string).split(" ") as [string, string];
    return { owner: o, project: r.slice("force-".length) };
  }
  throw new Stop(
    1,
    kinds.length === 0
      ? "プロジェクトを特定できません。--project XXXX --owner OWNER を付けて実行してください。"
      : `候補が複数あります（${kinds.join("・")}）。--project XXXX --owner OWNER を付けて実行してください。`,
  );
}

async function confirm(ask: Ask, name: string, question: string): Promise<boolean> {
  const a = await ask(name, question);
  if (a === "need") throw new Stop(20, "");
  if (a === "quit" || a === "interrupted") throw new Stop(1, "中断しました。");
  return a === "yes";
}

async function job(args: readonly string[], box: Toolbox, deps: JobDeps, ask: Ask): Promise<number> {
  const { out, err } = box.output;
  const arg = parseArgs(args);
  const ai = box.env("SF_TOOLS_AI") === "1";
  if (deps.folderName === "admin" || deps.folderName.startsWith("force-")) {
    throw new Stop(
      1,
      `sft job は ${deps.folderName} フォルダからは実行できません。作業フォルダ（ジョブフォルダを置く場所）に移動して実行してください。`,
    );
  }
  const id = await resolveIdentity(box, arg.owner, arg.project);
  const repoName = `force-${id.project}`;
  const full = `${id.owner}/${repoName}`;
  err("[INFO] GitHub CLI の認証状態を確認中...");
  const auth = await gh(box, ["auth", "status"]);
  if (auth === null || auth.code !== 0) {
    throw new Stop(
      1,
      ai ? "GitHub CLI が未認証です。" : "GitHub CLI が未認証です。gh auth login を実行してから、もう一度実行してください。",
    );
  }
  err(`[INFO] GitHub オーナー: ${id.owner}・リポジトリ名: ${repoName}`);
  const view = await gh(box, ["repo", "view", full, "--json", "name"]);
  if (view === null || view.code !== 0) {
    err(
      "[WARNING] プロジェクト名（force-XXXX の XXXX）とオーナーが、正しいか確認してください。指定して実行する場合: sft job --project XXXX --owner OWNER",
    );
    throw new Stop(1, `リポジトリが見つかりません: ${full}`);
  }
  if (arg.name === "") throw new Stop(1, "--name でジョブ名を指定してください（ジョブ名の入力は、まだ移していません）。");
  const jobName = arg.name;
  const problem = jobNameProblem(jobName);
  if (problem !== null) throw new Stop(1, `${problem}`);
  const repoDir = `${jobName}/${repoName}`;
  if (box.files.exists(repoDir)) throw new Stop(1, `同名のフォルダがすでに存在します: ${deps.cwd}/${jobName}`);

  let useExisting = false;
  const branch = await gh(box, ["api", `repos/${full}/branches/${jobName}`]);
  if (branch !== null && branch.code === 0) {
    err(`[WARNING] GitHub 上に、すでに同名のブランチがあります: ${jobName}`);
    const last = await gh(box, [
      "api",
      `repos/${full}/branches/${jobName}`,
      "--jq",
      '.commit.commit.author.name + " / " + .commit.commit.author.date',
    ]);
    if (last !== null && last.code === 0 && last.stdout.trim() !== "") err(`[INFO]   最後のコミット: ${last.stdout.trim()}`);
    err(
      "[INFO]   自分が作った、clone に失敗したジョブなら、このブランチを使って、続けられます。ほかの人のジョブなら、N で、別のジョブ名にしてください。",
    );
    if (!(await confirm(ask, "job.existing", "このブランチを使って、続けますか？"))) throw new Stop(1, "中断しました。");
    useExisting = true;
  }
  out("  --------------------------------------------------");
  out(`  ジョブ名   : ${jobName}`);
  out(`  ブランチ   : ${jobName}（${full} ${useExisting ? "の、すでにあるブランチを使う" : "から作成"}）`);
  out(`  クローン先 : ${deps.cwd}/${repoDir}`);
  out("  --------------------------------------------------");
  if (!(await confirm(ask, "job.create", "▶ よろしいですか？"))) throw new Stop(1, "中断しました。");

  if (!useExisting) {
    const base = await gh(box, ["api", `repos/${full}/branches/main`, "--jq", ".commit.sha"]);
    const sha = base?.stdout.trim() ?? "";
    if (base === null || base.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) throw new Stop(1, "分岐元ブランチ（main）が見つかりません。");
    err(`[INFO] ジョブブランチを作成中: ${jobName}（分岐元: main）`);
    const made = await gh(box, [
      "api",
      `repos/${full}/git/refs`,
      "--method",
      "POST",
      "--field",
      `ref=refs/heads/${jobName}`,
      "--field",
      `sha=${sha}`,
    ]);
    if (made === null || made.code !== 0) throw new Stop(1, `ジョブブランチの作成に失敗しました: ${jobName}`);
    err(`[SUCCESS] ジョブブランチを作成しました: ${jobName}`);
  }
  box.files.makeDir(jobName);
  err(`[INFO] リポジトリをクローン中（ブランチ: ${jobName}）...`);
  // core.longpaths: Windows のパスの長さの上限（260 文字）対策。クローン先の設定に残り、以降の git にも効く
  const clone = await box
    .run("git", ["clone", "-c", "core.longpaths=true", "--branch", jobName, `https://github.com/${full}.git`, repoDir])
    .catch(() => null);
  if (clone === null || clone.code !== 0) throw new Stop(1, "クローンに失敗しました。");
  err(`[SUCCESS] クローン完了: ${deps.cwd}/${repoDir}`);
  if (ai) {
    err(`[SUCCESS] ジョブの準備ができました: ${deps.cwd}/${repoDir}`);
    err("[INFO] ランチャー（sf-start.sh）は、人がそのフォルダで実行します（AI 操作では動かしません）。");
    return 0;
  }
  const code = await deps.startLauncher(repoDir);
  if (code !== 0) throw new Stop(1, "sf-start.sh の実行に失敗しました。");
  return 0;
}

export async function runJob(args: readonly string[], box: Toolbox, deps: JobDeps, ask: Ask): Promise<number> {
  try {
    return await job(args, box, deps, ask);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
    return e.code;
  }
}
