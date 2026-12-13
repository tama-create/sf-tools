/**
 * sft ci check-branch: wf-validate の「対象ファイル確認」ジョブの中身。templates/.github/workflows/wf-validate.yml の
 * 段階の切り替え（有効な段階だけ動かす）と、デプロイ対象ファイルの確認（doc/design/architecture.md 4.6）。
 * 入力は環境変数 HEAD_REF（PR の元のブランチ）・BASE_REF（マージ先）。結果は GITHUB_OUTPUT に skip=true|false で書く。
 * wf-release の「リリース対象確認」も、同じ手順を使う（BASE_REF = PR のマージ先。main・staging・develop のどれか）。REPOSITORY・PR_NUMBER
 * （と GH_TOKEN）があれば、対象が空で skip=true のとき、PR が変えるファイルに版・ワークフロー（sf-tools/package.json・
 * package-lock.json・.github/workflows/）があるかを調べ、あれば mark_only=true も書く（wf-release の「印だけ付ける」ジョブが使う。architecture.md 4.3）。
 * 終了コード: 0 = 判定できた（skip の値を見る）／ 1 = main を取得できない・HEAD_REF が空（段階が分からないまま進めない）。版・ワークフローの変更の確認で gh が失敗したときは、印を付けず、警告して続ける
 *
 * @packageDocumentation
 */

import { isToolingPath } from "../daily/promote.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** GitHub の「PR のファイルの一覧」の上限（これ以上の PR は、一覧が切れているかもしれない） */
const GITHUB_FILES_LIMIT = 3000;

/** PR が版・ワークフローのファイルを変えるか（yes・no・判断できない）と、その最初のパス */
export type ToolingChange = { state: "yes" | "no" | "unknown"; path: string };

/**
 * PR が変えるファイルに、版・ワークフローのもの（isToolingPath。architecture.md 4.3）があるか。入力は環境変数 REPOSITORY・PR_NUMBER
 * （どちらかが空なら、判定せず "no" = これまでの動き）。gh が失敗したら "unknown"（呼ぶ側が、素通りも・印も出さない側に倒す）
 */
export async function toolingChange(box: Toolbox): Promise<ToolingChange> {
    const repo = box.env("REPOSITORY") ?? "";
    const number = box.env("PR_NUMBER") ?? "";
    if (repo === "" || number === "") return { state: "no", path: "" };
    const r = await box
        // 移動（rename）の前のパスも見る。この API は、3000 ファイルまでしか返さない（それ以上は、確かめられないので unknown）
        .run("gh", [
            "api",
            "--paginate",
            `repos/${repo}/pulls/${number}/files?per_page=100`,
            "--jq",
            ".[] | .filename, (.previous_filename // empty)",
        ])
        .catch(() => null);
    if (r === null || r.code !== 0) return { state: "unknown", path: "" };
    const paths = r.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "");
    const path = paths.find((l) => isToolingPath(l));
    if (path === undefined && paths.length >= GITHUB_FILES_LIMIT) return { state: "unknown", path: "" };
    return path === undefined ? { state: "no", path: "" } : { state: "yes", path };
}

/** 有効な段階の読み取り結果（分かったか・段階の一覧・警告） */
export type TierSwitch = { known: boolean; tiers: string[]; warnings: string[] };

/**
 * origin/main の branches.txt から、有効な段階を読む。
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

/** sft ci check-branch の本体。対象ファイルの確認の要否を GITHUB_OUTPUT に書く。終了コードを返す */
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
    // 段階の判定（doc/design/tier-scaling-design.md 2.2）: マージ先から、検証に使う段階を決める。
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
        // 版・ワークフローだけを変える PR は、組織へは何も出さないが、次の段階が R1 で止まらないよう、リリースの印だけは付ける
        // （wf-release の「印だけ付ける」ジョブが見る。REPOSITORY・PR_NUMBER があるときだけ。変更の一覧を読めなければ、印は付けない）
        const tooling = await toolingChange(box);
        if (tooling.state === "yes") {
            if (outFile) box.files.appendText(outFile, "mark_only=true\n");
            say(`${tooling.path} を変える PR のため、組織へは出さず、リリースの印だけを付けます。`);
        } else if (tooling.state === "unknown") {
            say(
                "::warning::変更の一覧を読めないため、リリースの印は付けません（版・ワークフローの PR なら、この実行を Re-run jobs してください）。",
            );
        }
    } else {
        setSkip(false);
    }
    return 0;
}
