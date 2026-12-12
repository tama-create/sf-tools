// 公開物の検査（doc/design/rebuild-design.md 4.1・8 章・15 章の 11）:
//   1. npm pack に入るファイルが、決めた一覧（pack-files.txt）と完全に一致する。許したフォルダの中に紛れ込んだファイルも見つける。
//      公開するファイルを足す・消すときは、pack-files.txt も直す。
//   2. package.json の files に書いたフォルダの中で、Git が追跡しているファイルが、すべて npm pack に入る。
//      npm は、.gitignore という名前のファイルを、黙って公開物から外す（templates/.gitignore など）。1 は npm pack の出力から
//      一覧を作ると抜けに気づかないため、Git の側から確かめる。dist/ のような組み立ての結果は、Git が追跡しないので対象外。
//   3. README.md のリンクが、すべて絶対の URL（https:// など）か、ページの中の #。README は npm の画面に出るが、
//      リポジトリのほかのファイルへの相対リンクは、npm の画面では開けない（SECURITY.md のように、公開物に入らないものもある）。
//   4. ソース（src/io・src/commands）が、../../ で指す先（lib・config・templates）が、すべて npm pack に入る。入っていないと、公開した版で
//      「lib/metasync.js が見つかりません」のように、実行したときにだけ失敗する（1.4.0-dev.2 で実際に起きた）。
// 1・2・4 は、先に npm run build が要る。npm の起動は、npm_execpath（npm run・npm test の中で入る）を Node で直接動かす（Windows の .cmd を避ける）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));

// npm pack --dry-run の中のファイルの一覧（並べ替え済み。区切りは /）
async function packFiles(): Promise<string[]> {
    const npm = process.env.npm_execpath;
    assert.ok(npm, "npm test か npm run check から動かす");
    const { stdout } = await exec(process.execPath, [npm, "pack", "--dry-run", "--json", "--ignore-scripts"], {
        cwd: root,
    });
    // 出力の形は、npm 11 までが配列、npm 12 からがパッケージ名をキーにしたオブジェクト。どちらも、最初の値を読む
    const [pack] = Object.values(JSON.parse(stdout) as Record<string, { files: { path: string }[] }>);
    assert.ok(pack, "npm pack の出力を読めません");
    return pack.files.map((f) => f.path).sort();
}

test("npm pack の中身が、決めた一覧と完全に一致する", async () => {
    const actual = await packFiles();
    const expected = readFileSync(new URL("./pack-files.txt", import.meta.url), "utf8")
        .split("\n")
        .filter(Boolean)
        .sort();
    assert.deepEqual(actual, expected);
});

test("files に書いたフォルダの中の、Git が追跡しているファイルが、すべて npm pack に入る（.gitignore の抜けを見つける）", async () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
        files?: string[];
    };
    // フォルダの指定（末尾が /）だけを見る。ファイルの指定は、1 の一覧の一致で確かめている
    const dirs = (pkg.files ?? []).filter((f) => f.endsWith("/"));
    const packed = new Set(await packFiles());
    const missing: string[] = [];
    for (const dir of dirs) {
        // -z: 日本語などのファイル名を、引用符でくくらずに受け取る
        const { stdout } = await exec("git", ["ls-files", "-z", "--", dir], { cwd: root });
        for (const file of stdout.split("\0").filter(Boolean)) {
            if (!packed.has(file)) missing.push(file);
        }
    }
    assert.deepEqual(missing, [], "npm pack に入らないファイルがある（.gitignore は、別の名前で持ち、置くときに戻す）");
});

test("README.md のリンクが、すべて絶対の URL か、ページの中の #", () => {
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    // Markdown のリンク・画像 [..](先) と、HTML の href / src を拾う
    const targets = [
        ...[...readme.matchAll(/\]\(\s*<?([^)\s>]+)/g)].map((m) => m[1]),
        ...[...readme.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]),
    ];
    const relative = targets.filter((t) => t !== undefined && !/^(?:https?:\/\/|mailto:|#)/.test(t));
    assert.deepEqual(
        relative,
        [],
        "README.md に相対リンクがある（npm の画面では開けない。https://github.com/... の絶対 URL にする）",
    );
});

test("ソース（src/io・src/commands）が ../../ で指すファイル・フォルダが、すべて npm pack に入る", async () => {
    const packed = await packFiles();
    const wanted = new Set<string>();
    // src/ の全体（core は node: を使わない決まりのため、実際に出てくるのは io・commands・ui・入口）
    for (const f of readdirSync(new URL("../../src/", import.meta.url), { recursive: true }) as string[]) {
        if (!f.endsWith(".ts")) continue;
        const up = "../".repeat(f.split(/[\\/]/).length); // src/<f> から、リポジトリの直下まで（src/io/a.ts なら ../../。src/cli.ts なら ../）
        const text = readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");
        for (const m of text.matchAll(new RegExp(`["']${up.replace(/\./g, "\\.")}([^"'.][^"']*)["']`, "g")))
            wanted.add(m[1] as string);
    }
    assert.ok(wanted.size >= 1, "../../ で指す先が 1 つも見つからない（検査が空振りしている）");
    const missing = [...wanted].filter((w) => !packed.some((p) => p === w || p.startsWith(`${w.replace(/\/$/, "")}/`)));
    assert.deepEqual(missing, [], "ソースが指す先が、公開物に入っていない（package.json の files に足す）");
});
