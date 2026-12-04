// sft ci check-branch: wf-validate の「対象ファイル確認」ジョブの中身。templates/.github/workflows/wf-validate.yml の
// 該当ステップ（tier-switch v1 と、デプロイ対象ファイルの確認）の移し先（doc/rebuild-design.md 4.6・11.2 の段階 2）。
// 入力は環境変数 HEAD_REF（PR の元のブランチ）・BASE_REF（マージ先）。結果は GITHUB_OUTPUT に skip=true|false で書く。
// 終了コード: 0 = 判定できた（skip の値を見る）／ 1 = main を取得できない（段階が分からないまま進めない）
import type { Toolbox } from "./toolbox.ts";

export type TierSwitch = { known: boolean; tiers: string[]; warnings: string[] };

/**
 * origin/main の branches.txt から、有効な段階を読む（tier-switch v1 の load_tiers）。
 * 行の前後の空白と CR を除き、# の行・空行を除く。main を取得できなければ null（呼ぶ側が、ジョブを失敗にする）。
 * branches.txt がなければ、known=false（tierEnabled は、今までの動きのため、常に有効を返す）
 */
export async function loadTiers(box: Toolbox): Promise<TierSwitch | null> {
  const shallow = await box.run("git", ["rev-parse", "--is-shallow-repository"]).catch(() => null);
  // 浅いリポジトリなら --depth=1 で軽く、全履歴なら --depth を付けない（全履歴を浅くすると、あとのマージ・祖先の確認が失敗するため）
  const depth = shallow?.stdout.trim() === "true" ? ["--depth=1"] : [];
  const fetched = await box.run("git", ["fetch", "origin", "main", ...depth, "-q"]).catch(() => null);
  if (fetched === null || fetched.code !== 0) return null;
  const shown = await box.run("git", ["show", "FETCH_HEAD:sf-tools/config/branches.txt"]).catch(() => null);
  if (shown === null || shown.code !== 0) {
    return {
      known: false,
      tiers: [],
      warnings: [
        "::warning title=段階の切り替え::main に sf-tools/config/branches.txt がありません。段階の切り替えを使わず、今までの動きにします。",
      ],
    };
  }
  const tiers = shown.stdout
    .split("\n")
    .map((l) => l.replace(/\r/g, "").trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
  const warnings = tiers
    .filter((t) => t !== "main" && t !== "staging" && t !== "develop")
    .map((t) => `::warning title=段階の切り替え::branches.txt の「${t}」は、段階の名前ではないため、無視します。`);
  return { known: true, tiers, warnings };
}

/** 段階が有効か。main は常に有効。develop は、staging も有効なときだけ有効。branches.txt がなければ、常に有効（今までの動き） */
export function tierEnabled(tier: string, sw: TierSwitch): boolean {
  if (tier === "main") return true;
  if (!sw.known) return true;
  if (tier !== "staging" && tier !== "develop") return false;
  if (!sw.tiers.includes(tier)) return false;
  if (tier === "develop" && !sw.tiers.includes("staging")) return false;
  return true;
}

/** コメント行・空行・セクション行（[files] / [members]）を除いた、実質的な内容があるか */
export function hasContent(box: Toolbox, path: string): boolean {
  if (!box.files.exists(path)) return false;
  return box.files
    .readText(path)
    .split("\n")
    .some((line) => !/^\s*(#|$|\[files\]|\[members\])/.test(line));
}

export async function runCheckBranch(box: Toolbox): Promise<number> {
  const head = box.env("HEAD_REF") ?? "";
  const base = box.env("BASE_REF") ?? "";
  const outFile = box.env("GITHUB_OUTPUT");
  const say = (line: string) => box.output.out(line);
  const setSkip = (skip: boolean) => {
    const line = `skip=${skip}\n`;
    if (outFile) box.files.appendText(outFile, line);
    else say(line.trim());
  };
  if (head === "") {
    box.output.err("[ERROR] HEAD_REF（PR の元のブランチ）が空です。");
    return 1;
  }
  // 段階の判定（doc/tier-scaling-design.md 3.4）: マージ先から、検証に使う段階を決める。
  //   main → 判定しない（main を取得する通信の失敗で、main への PR の必須チェックを止めないため）
  //   staging → staging の段階 / それ以外 → develop の段階。段階として無効なら skip=true
  if (base !== "main") {
    const tier = base === "staging" ? "staging" : "develop";
    const sw = await loadTiers(box);
    if (sw === null) {
      say("::error title=段階を判定できません::main を取得できません。段階を判定できないため、止めます。");
      return 1;
    }
    for (const w of sw.warnings) say(w);
    if (!tierEnabled(tier, sw)) {
      setSkip(true);
      say(
        `::notice title=検証しません::この PR の検証に使う ${tier} は、branches.txt にない（develop は staging もないときを含む）ため、段階として無効です。この PR は検証しません。`,
      );
      return 0;
    }
  }
  const deploy = `sf-tools/release/${head}/deploy-target.txt`;
  const remove = `sf-tools/release/${head}/remove-target.txt`;
  if (!hasContent(box, deploy) && !hasContent(box, remove)) {
    setSkip(true);
    say(`デプロイ対象なし（${deploy} / ${remove} に内容なし）のためスキップします。`);
  } else {
    setSkip(false);
  }
  return 0;
}
