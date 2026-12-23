// 名前の書き方の検査（決まりは doc/doc-style.md 6 章）
//   1. 人が読む文（README・説明書・雛形・拡張機能・画面の文）では、製品の名前を SF-TOOLS と書く。小文字の sf-tools は、コード片・URL・パス・フォルダの名前だけ
//   2. 使わない書き方（頭だけ大文字・空白で区切る など）がない
//   3. 公開の入口に、公式の製品ではないという断り書きがある
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string) => readFileSync(`${root}${p}`, "utf8");
const under = (dir: string, ext: string) =>
    (readdirSync(`${root}${dir}`, { recursive: true }) as string[])
        .map((f) => `${dir}/${f.replaceAll("\\", "/")}`)
        .filter((f) => f.endsWith(ext) && !f.includes("node_modules"));

/** 前後が、パス・パッケージの名前の一部でない sf-tools。直後が「フォルダ」「の案内」（道具が見分ける目印の行）なら、製品の名前ではない */
const LOWER = /(?<![/\w@.~-])sf-tools(?![/\w-]| ?(?:の)?フォルダ| の案内)/;
const WRONG = /Sf-Tools|Sf-tools|\bS[Ff] [Tt]ools\b|\bSF TOOLS\b|\bSFTools\b|\bSFTOOLS\b|\bSFT\b(?!_)/;

const markdownText = (t: string) =>
    t
        .replace(/```[\s\S]*?```/g, "")
        .replace(/`[^`\n]*`/g, "")
        .replace(/\]\([^)]*\)/g, "]")
        .replace(/https?:\/\/[^\s)>）]+/g, "");
const htmlText = (t: string) =>
    t
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<(pre|code|script|style)\b[\s\S]*?<\/\1>/g, "")
        .replace(/<[^>]*?(?:content|alt|title|aria-label)="([^"]*)"[^>]*>/g, "$1\n")
        .replace(/<[^>]+>/g, "");

const documents = [
    ...["README.md", "vscode/README.md", "SECURITY.md", ...under("templates", ".md")].map((p) => ({
        path: p,
        text: markdownText(read(p)),
    })),
    ...under("site", ".html").map((p) => ({ path: p, text: htmlText(read(p)) })),
];

const bad = (path: string, text: string, pattern: RegExp) =>
    text.split("\n").flatMap((l) => (pattern.test(l) ? [`${path}: ${l.trim().slice(0, 120)}`] : []));

test("文書の中の製品の名前は、SF-TOOLS（小文字は、コード片・URL・パスだけ）", () => {
    assert.ok(documents.length > 15);
    assert.deepEqual(
        documents.flatMap((d) => [...bad(d.path, d.text, LOWER), ...bad(d.path, d.text, WRONG)]),
        [],
    );
    // 題名・見出しに使う、サイトの上の帯
    assert.match(read("site/assets/site.js"), /SF-TOOLS（sft）/);
});

test("画面の文（日本語の文字列）の中の製品の名前は、SF-TOOLS", () => {
    const lines = [...under("src", ".ts"), ...under("vscode/src", ".ts")].flatMap((p) =>
        read(p)
            .split("\n")
            // コメントの行と、npm の --prefix（フォルダの指定）は、対象外
            .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l) && !l.includes("--prefix"))
            .flatMap((l) => l.match(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [])
            .filter((s) => /[ぁ-んァ-ヶ一-龠]/.test(s))
            .map((s) => `${p}: ${s}`),
    );
    assert.ok(lines.length > 500);
    assert.deepEqual(
        lines.filter((l) => LOWER.test(l.slice(l.indexOf(": "))) || WRONG.test(l)),
        [],
    );
});

test("拡張機能の表示の名前・見出し・コマンドは、SF-TOOLS", () => {
    const p = JSON.parse(read("vscode/package.json")) as {
        displayName: string;
        contributes: {
            viewsContainers: { activitybar: { title: string }[] };
            commands: { title: string }[];
        };
    };
    assert.equal(p.displayName, "SF-TOOLS（sft）");
    // VS Code は、見出しの頭の文字を自動で大文字にする（sf-tools と書くと「Sf-Tools」と出る）ので、すべて大文字で書く
    assert.equal(p.contributes.viewsContainers.activitybar[0]?.title, "SF-TOOLS");
    for (const c of p.contributes.commands) assert.match(c.title, /^SF-TOOLS: /);
});

test("公開の入口に、公式の製品ではないという断り書きがある", () => {
    for (const p of ["README.md", "site/index.html", "vscode/README.md"])
        assert.match(read(p).replace(/<[^>]+>|\*\*/g, ""), /Salesforce 社の公式製品ではありません/, p);
});
