// 入口（bin/sft.js）から呼ぶ、起動の最初の手順（doc/rebuild-design.md 4.2）:
//   版を固定したプロジェクトの中なら、そろっているかを確かめて、中の版へ渡す。固定がなければ、自分で動く。
//
// 全体の sft と中の版の受け渡しの約束（凍結する: 4.7）
//   - 中の版の入口 sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js を、同じプロセスで読み込む
//   - 読み込まれた入口は、process.argv の引数で動き、終了コードを process.exitCode に入れてから、読み込みを終える
//   - 渡す側は、環境変数 SFT_DELEGATED に渡す先の入口を入れる。受けた側は、もう一度は探さない。
//     受けた側は、この環境変数をすぐ消す（子のプロセスが、版の確認を飛ばさないように）
import { pathToFileURL } from "node:url";
import { main } from "./cli.ts";
import { decidePlan, PACKAGE_NAME, type Plan } from "./core/delegate.ts";
import { EXIT } from "./core/exit-codes.ts";
import type { Toolbox } from "./core/toolbox.ts";
import { findPinnedProject } from "./io/pinned-project.ts";
import { realToolbox } from "./io/toolbox.ts";
import { askYesNo } from "./ui/confirm.ts";

export const DELEGATED = "SFT_DELEGATED";
const INSTALL_LIMIT_MS = 10 * 60_000;

export type LaunchContext = {
  argv: readonly string[];
  /** 今動いている入口の、実際の場所 */
  selfEntry: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  box?: Toolbox;
  /** 中の版を読み込んで、終了コードを返す */
  load?: (entry: string) => Promise<number>;
};

async function loadEntry(entry: string): Promise<number> {
  // Windows の C:\ のパスは、そのままでは import() に渡せないので、file URL にする
  await import(pathToFileURL(entry).href);
  return Number(process.exitCode ?? EXIT.ok);
}

function planAt(cwd: string): Plan {
  try {
    return decidePlan(findPinnedProject(cwd));
  } catch (error) {
    return { kind: "broken", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** 固定した版を入れる。そろったら null、止まるときは終了コード */
async function install(plan: Extract<Plan, { kind: "install" }>, context: LaunchContext, box: Toolbox): Promise<number | null> {
  const { output } = box;
  const fact = `固定した版の ${PACKAGE_NAME} が入っていません（固定: ${plan.locked} / 入っている版: ${plan.installed ?? "なし"}）`;
  const question = `npm ci --prefix "${plan.folder}" で、固定した版を入れますか？`;
  if (context.env.GITHUB_ACTIONS === "true") {
    output.err(`[ERROR] ${fact}`);
    return EXIT.failure;
  }
  output.err(`[WARNING] ${fact}`);
  if (context.argv.includes("--ai") || context.env.SF_TOOLS_AI === "1") {
    // 名前のない質問は、AI からは答えられない（人に頼む合図）
    output.err(`[確認待ち] (名前なし): ${question}`);
    return EXIT.needAnswer;
  }
  const answer = await askYesNo(box.input, question);
  if (answer === "interrupted") return EXIT.interrupted;
  if (answer !== "yes") return EXIT.failure;
  const result = await box.run("npm", ["ci", "--prefix", plan.folder, "--ignore-scripts", "--no-audit", "--no-fund"], {
    timeoutMs: INSTALL_LIMIT_MS,
    onChunk: (chunk) => {
      for (const line of chunk.split("\n").filter((l) => l.trim() !== "")) output.err(line.replace(/\r$/, ""));
    },
  });
  if (result.code !== 0) {
    output.err("[ERROR] npm ci が失敗しました");
    return EXIT.failure;
  }
  return null;
}

export async function launch(context: LaunchContext): Promise<number> {
  const box = context.box ?? realToolbox();
  const received = context.env[DELEGATED];
  delete context.env[DELEGATED];
  if (received === context.selfEntry) return main(context.argv, box);

  let plan = planAt(context.cwd);
  if (plan.kind === "install") {
    const stopped = await install(plan, context, box);
    if (stopped !== null) return stopped;
    plan = planAt(context.cwd);
    if (plan.kind === "install") {
      box.output.err("[ERROR] 入れたあとも、固定した版がそろいません");
      return EXIT.failure;
    }
  }
  if (plan.kind === "broken") {
    box.output.err(`[ERROR] ${plan.reason}`);
    return EXIT.failure;
  }
  if (plan.kind === "self" || plan.entry === context.selfEntry) return main(context.argv, box);

  if (context.env.SFT_DEBUG === "1") box.output.err(`[受け渡し] ${context.selfEntry} → ${plan.entry}`);
  context.env[DELEGATED] = plan.entry;
  return (context.load ?? loadEntry)(plan.entry);
}
