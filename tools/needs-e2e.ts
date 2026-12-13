/**
 * tools/needs-e2e.ts - rr の前に、e2e が必要かを判定する（git の差分だけを見る。読み取りのみ）
 * tests/e2e/needs-e2e.sh の移し先（段階 6・doc/stage6-plan.md）。
 * e2e（GitHub Actions の e2e.yml。実環境の通し検証）は、1 回で、テスト用の組織の無料枠（月 2,000 分）を約 40 分ぶん使うため、
 * mm（development への push）では動かさず、rr の最初の手順として、1 回だけ動かす（CLAUDE.md 1.2・1.3.2）。
 * 「e2e の対象のパス」の定義は、このファイルが正本（CLAUDE.md・dev-guide.md・dev-reference.md は、ここを指す）。
 *
 * 【対象のパス】
 *   配布物（src/ bin/sft.js lib/ templates/ config/）と、e2e 自体（tests/e2e/・.github/workflows/e2e.yml）。
 *   ただし、リリース・削除の流れから呼ばれない次のものは除く（変えても、e2e の結果が変わらないため）:
 *     lib/metasync.js  config/metasync-detect.txt  config/metasync-fingerprint.txt  config/metasync-extra.txt
 *     src/commands/metasync.ts  src/core/daily/metasync.ts（と、分けた metasync-*.ts 6 本）  src/io/metasync-deps.ts
 *     src/commands/update-cli.ts  src/core/shared/update-cli.ts  src/io/update-cli-deps.ts
 *   文書（doc/ site/ *.md）・単体テスト（tests/ の tests/e2e/ 以外）・.github/workflows/test-ts.yml だけの変更は、対象外
 *
 * 【使い方】
 *   node tools/needs-e2e.ts [BASE [HEAD]]          # BASE...HEAD の差分（既定: origin/main と origin/development）
 *   node tools/needs-e2e.ts --last-change [HEAD]   # HEAD（既定 origin/development）までで、対象のパスを最後に変えたコミット
 *
 * 【出力と戻り値】
 *   差分モード: 対象のパスで変わったファイルを、1 行に 1 つ表示する
 *     0 = 変更あり（e2e が必要） / 1 = 変更なし（e2e は不要） / 2 = 引数・git のエラー
 *   --last-change: そのコミットの SHA を 1 行表示する
 *     0 = 表示した / 1 = 対象のパスを変えたコミットがない / 2 = 引数・git のエラー
 *   e2e が成功済みかは、その SHA 以降の実行が success かで判定する（dev-reference.md 9.3）
 *
 * 【オプション】
 *   -h, --help : このヘルプを表示する
 *
 * @packageDocumentation
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 対象のパス（正本） */
export const E2E_TARGET_PATHS: readonly string[] = [
    "bin",
    "lib",
    "templates",
    "config",
    "src",
    "tests/e2e",
    ".github/workflows/e2e.yml",
];

/** 除外（リリース・削除の流れに関係しないもの） */
export const E2E_EXCLUDE_PATHS: readonly string[] = [
    "lib/metasync.js",
    "config/metasync-detect.txt",
    "config/metasync-fingerprint.txt",
    "config/metasync-extra.txt",
    "src/commands/metasync.ts",
    "src/core/daily/metasync.ts",
    "src/core/daily/metasync-context.ts",
    "src/core/daily/metasync-detect.ts",
    "src/core/daily/metasync-plan.ts",
    "src/core/daily/metasync-retrieve.ts",
    "src/core/daily/metasync-source.ts",
    "src/core/daily/metasync-sync.ts",
    "src/io/metasync-deps.ts",
    "src/commands/update-cli.ts",
    "src/core/shared/update-cli.ts",
    "src/io/update-cli-deps.ts",
];

/** git の絞り込み指定（pathspec）: 対象のパス + 除外（:!パス） */
export function pathspec(): string[] {
    return [...E2E_TARGET_PATHS, ...E2E_EXCLUDE_PATHS.map((p) => `:!${p}`)];
}

export type Git = (args: string[]) => string;

/** 引数を読んで、判定する。戻り値は、終了コードと、標準出力に出す行 */
export function needsE2e(args: readonly string[], git: Git): { code: number; out: string[]; err: string } {
    const spec = pathspec();
    if (args[0] === "--last-change") {
        if (args.length > 2) return { code: 2, out: [], err: "引数が多すぎます（--last-change [HEAD]）" };
        const headRef = args[1] ?? "origin/development";
        let sha: string;
        try {
            sha = git(["log", "-1", "--format=%H", headRef, "--", ...spec]).trim();
        } catch {
            return { code: 2, out: [], err: `git log に失敗しました（${headRef}）` };
        }
        return sha === "" ? { code: 1, out: [], err: "" } : { code: 0, out: [sha], err: "" };
    }
    if ((args[0] ?? "").startsWith("-"))
        return { code: 2, out: [], err: `不明なオプションです: ${args[0]}（-h で使い方を表示します）` };
    if (args.length > 2) return { code: 2, out: [], err: "引数が多すぎます（[BASE [HEAD]]）" };
    const base = args[0] ?? "origin/main";
    const head = args[1] ?? "origin/development";
    let files: string;
    try {
        files = git(["diff", "--name-only", `${base}...${head}`, "--", ...spec]).trim();
    } catch {
        return { code: 2, out: [], err: `git diff に失敗しました（${base}...${head}）` };
    }
    return files === "" ? { code: 1, out: [], err: "" } : { code: 0, out: files.split("\n"), err: "" };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    if (args[0] === "--help" || args[0] === "-h") {
        console.log(
            "使い方: node tools/needs-e2e.ts [BASE [HEAD]] ／ --last-change [HEAD]（戻り値 0 = 必要・1 = 不要・2 = エラー）",
        );
        process.exit(0);
    }
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const git: Git = (a) =>
        execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const r = needsE2e(args, git);
    for (const l of r.out) console.log(l);
    if (r.err !== "") console.error(r.err);
    process.exit(r.code);
}
