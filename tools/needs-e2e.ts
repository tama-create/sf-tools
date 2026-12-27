/**
 * tools/needs-e2e.ts - 安定版の公開の前に、e2e が必要かを判定する（git の差分だけを見る。読み取りのみ）
 *
 * e2e（GitHub Actions の e2e.yml。実環境の通し検証）は、時間と、テスト用の組織の無料枠を使うため、mm・rr では動かさず、
 * 安定版（latest）を公開する前だけ動かす（手順の正本は CLAUDE.md 1.3.3。比べる相手は、公開した版の gitHead）。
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
 * 【文章だけの変更は数えない】（差分モード。内容の変更だけが対象で、追加・削除は必ず数える。迷うものは、数える側に倒す）
 *   - `*.md`: 文書。ただし CLAUDE.md・AGENTS.md は、sft が中の行を読むので数える
 *   - package.json: description・keywords・homepage・bugs・author だけの変更
 *   - `*.ts`・`*.js`・`*.yml`: 1 行まるごとのコメントだけの変更
 *   - `*.ts`・`*.js`: 画面に出す文だけの変更。画面に出す関数（DISPLAY_CALLS）の引数に、じかに書いた文字列のうち、
 *     日本語で「。」か「、」を含むものを文とみなす。照合・代入・例外に使う文字列や、チェックの名前などの短い文字列、
 *     `${...}` の中は、動きに関わるので数える。tests/e2e/ が探している言葉（2 文字以上の日本語）が、直したことで消えるときも数える
 *
 * 【使い方】
 *   node tools/needs-e2e.ts [BASE [HEAD]]          # BASE...HEAD の差分（既定: origin/main と origin/development）
 *   node tools/needs-e2e.ts --last-change [HEAD]   # HEAD（既定 origin/development）までで、対象のパスを最後に変えたコミット
 *
 * 【出力と戻り値】
 *   差分モード: 対象のパスで変わったファイルを、1 行に 1 つ表示する（文章だけの変更で数えなかったものは、標準エラーに出す）
 *     0 = 変更あり（e2e が必要） / 1 = 変更なし（e2e は不要） / 2 = 引数・git のエラー
 *   --last-change: そのコミットの SHA を 1 行表示する（文章だけの変更かは、見分けない）
 *     0 = 表示した / 1 = 対象のパスを変えたコミットがない / 2 = 引数・git のエラー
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
    "package.json",
    "tsconfig.build.json",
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

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;
const LITERAL = /"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;

/** 画面に出すだけの関数の名前（最後の部分）。ここにない関数の引数は、動きに関わるとみなす */
const DISPLAY_CALLS: readonly string[] = ["out", "err", "banner"];

/** 画面に出す文とみなす文字列か（日本語で、「。」か「、」を含む。短い名前は、動きに関わるので含めない） */
function isSentence(literal: string): boolean {
    return JAPANESE.test(literal) && /[。、]/.test(literal);
}

/** 1 行まるごとのコメントか（閉じたあとに、コードが続く行は含めない） */
function isCommentLine(file: string, line: string): boolean {
    const t = line.trim();
    if (file.endsWith(".yml")) return t.startsWith("#");
    if (t.startsWith("//")) return true;
    return /^(\/\*|\*\/|\*(\s|$))/.test(t) && !/\*\/\s*\S/.test(t);
}

/** ソースの長さと行を変えずに、コメントの行と文字列の中身を空白にする（括弧を数えるため） */
function blank(file: string, source: string): string {
    const space = (t: string): string => t.replace(/[^\n]/g, " ");
    return source
        .split("\n")
        .map((l) => (isCommentLine(file, l) ? space(l) : l))
        .join("\n")
        .replace(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, space);
}

/** 文字列が、ソースの中のどこでも、画面に出す関数の引数に、じかに書かれているか */
function isDisplayed(file: string, source: string, literal: string): boolean {
    const code = blank(file, source);
    let at = source.indexOf(literal);
    if (at < 0) return false;
    for (; at >= 0; at = source.indexOf(literal, at + 1)) {
        let depth = 0;
        let i = at - 1;
        for (; i >= 0; i--) {
            const c = code[i] ?? "";
            if (")]}".includes(c)) depth++;
            else if ("([{".includes(c)) {
                if (depth > 0) depth--;
                else if (c === "[") continue;
                else break;
            }
        }
        const callee = /(\w+)$/.exec(code.slice(0, Math.max(i, 0)))?.[1] ?? "";
        if (code[i] !== "(" || !DISPLAY_CALLS.includes(callee)) return false;
        // 引数の中で、比べたり、文字列の関数を呼んだりしていれば、文とみなさない
        const after = code.slice(at + literal.length).trimStart();
        const before = code.slice(0, at).trimEnd();
        if (/^([!=]=|\.)/.test(after) || /[=<>]$/.test(before)) return false;
    }
    return true;
}

/** 複数行のテンプレート文字列の中の行か（コメントに見えても、コメントではない） */
function isInTemplate(file: string, source: string, line: string): boolean {
    const code = source
        .split("\n")
        .map((l) => (isCommentLine(file, l) ? l.replace(/`/g, " ") : l))
        .join("\n");
    return (code.match(/`(?:[^`\\]|\\.)*`/g) ?? []).some((t) => t.split("\n").includes(line.replace(/`/g, " ")));
}

/** 行の中の「文」を置き換えた骨組み。`${...}` の中は残す（式が変われば、骨組みも変わる） */
function skeleton(line: string): string {
    return line.replace(LITERAL, (m) => (isSentence(m) ? `<文${(m.match(/\$\{[^}]*\}/g) ?? []).join("")}>` : m));
}

/** e2e の部品が探している言葉（文字列・正規表現の中の、2 文字以上続く日本語） */
export function e2eWords(source: string): string[] {
    const found = source
        .split("\n")
        .filter((l) => !isCommentLine("x.ts", l))
        .join("\n")
        .match(/[\u3040-\u30ff\u4e00-\u9fff]{2,}/g);
    return [...new Set(found ?? [])];
}

/** `git diff -U0` の出力が、コメントか、画面に出す文だけの変更か。1 つでも違えば false。from・to は、変更の前と後のファイルの中身 */
export function isTextOnlyDiff(
    file: string,
    diff: string,
    words: readonly string[],
    from: string,
    to: string,
): boolean {
    const hunks = diff.split(/^@@ .*$/m).slice(1);
    if (hunks.length === 0) return false;
    return hunks.every((hunk) => {
        const lines = hunk.split("\n").filter((l) => /^[-+]/.test(l));
        const side = (mark: string): string[] =>
            lines
                .filter((l) => l.startsWith(mark))
                .map((l) => l.slice(1))
                .filter((l) => !isCommentLine(file, l) || isInTemplate(file, mark === "-" ? from : to, l));
        const before = side("-");
        const after = side("+");
        if (before.length !== after.length) return false;
        if (before.length === 0) return true;
        if (file.endsWith(".yml")) return false;
        const [b, a] = [before.join("\n"), after.join("\n")];
        const shown = (ls: string[], source: string): boolean =>
            ls.every((l) => (l.match(LITERAL) ?? []).filter(isSentence).every((m) => isDisplayed(file, source, m)));
        return (
            shown(before, from) &&
            shown(after, to) &&
            before.every((l, i) => skeleton(l) === skeleton(after[i] ?? "")) &&
            !words.some((w) => b.includes(w) && !a.includes(w))
        );
    });
}

/** package.json の変更が、説明の項目だけか */
export function isTextOnlyPackageJson(before: string, after: string): boolean {
    const core = (text: string): string => {
        const o = JSON.parse(text) as Record<string, unknown>;
        for (const k of ["description", "keywords", "homepage", "bugs", "author"]) delete o[k];
        return JSON.stringify(o);
    };
    return core(before) === core(after);
}

/** 内容が変わったファイル 1 つが、文章だけの変更か（読めないときは、false = 数える） */
function isTextOnly(file: string, base: string, head: string, git: Git, words: () => string[]): boolean {
    try {
        if (file.startsWith("tests/e2e/") || file === ".github/workflows/e2e.yml") return false;
        if (file.endsWith(".md")) return !/(^|\/)(CLAUDE|AGENTS)\.md$/.test(file);
        const from = git(["merge-base", base, head]).trim();
        const [old, now] = [git(["show", `${from}:${file}`]), git(["show", `${head}:${file}`])];
        if (file === "package.json") return isTextOnlyPackageJson(old, now);
        if (!/\.(ts|js|yml)$/.test(file)) return false;
        const diff = git(["diff", "-U0", "--no-color", `${base}...${head}`, "--", file]);
        return isTextOnlyDiff(file, diff, words(), old, now);
    } catch {
        return false;
    }
}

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
    let changed: string;
    try {
        changed = git(["diff", "--name-status", "--no-renames", `${base}...${head}`, "--", ...spec]).trim();
    } catch {
        return { code: 2, out: [], err: `git diff に失敗しました（${base}...${head}）` };
    }
    if (changed === "") return { code: 1, out: [], err: "" };
    let cache: string[] | null = null;
    const words = (): string[] => {
        cache ??= e2eWords(git(["grep", "-h", "-e", "", head, "--", "tests/e2e"]));
        return cache;
    };
    const out: string[] = [];
    const skipped: string[] = [];
    for (const line of changed.split("\n")) {
        const [status = "", file = ""] = line.split("\t");
        (status === "M" && isTextOnly(file, base, head, git, words) ? skipped : out).push(file);
    }
    const err = skipped.map((f) => `文章だけの変更のため、数えません: ${f}`).join("\n");
    return { code: out.length === 0 ? 1 : 0, out, err };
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
        execFileSync("git", a, {
            cwd: root,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            maxBuffer: 64 * 1024 * 1024,
        });
    const r = needsE2e(args, git);
    for (const l of r.out) console.log(l);
    if (r.err !== "") console.error(r.err);
    process.exit(r.code);
}
