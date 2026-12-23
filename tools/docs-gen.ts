/**
 * tools/docs-gen.ts - コードの表（Command・EXIT）から、文書の「事実」の部分を作る
 * （設計: doc/design/docs-generation-design.md）。文書の文章は書かない。事実の写し間違いをなくすための道具。
 *
 * 【仕組み】
 *   1. 生成専用のファイル: doc/reference/commands.md（全部を生成する。直接編集しない）
 *   2. 差し込みの枠: 文書の中の、枠の印の間（`gen:名前` の開始と終了のコメント）を、生成した内容で置き換える。
 *      枠の外は書き換えない。枠の名前は GENERATORS に定義する（.md は Markdown、.html は HTML で出す）
 *
 * 【使い方】
 *   node tools/docs-gen.ts --check    # 生成物・枠の中が最新か調べる（違えば一覧を出して終了コード 1）
 *   node tools/docs-gen.ts --update   # 生成物を書き直し、枠の中を書き直す
 *   node tools/docs-gen.ts --list     # 生成物と枠の一覧
 *
 * 【補足】
 *   - 入力は、コードの実物（src/commands/index.ts の commands と、exit-codes.ts）。冒頭コメントは解析しない
 *   - REQUIRED_BLOCKS の枠が文書から消えていると、--check・--update は失敗する
 *   - 枠の対象は、git が追跡している .md と .html（node_modules と、出力先の typedoc/out は除く）
 *   - 対象（audience）・使い手（users）とメニュー（menu）は、画面に出す名前に直して表にする
 *
 * @packageDocumentation
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { commands } from "../src/commands/index.ts";
import type { Audience, Command, User } from "../src/core/shared/command.ts";
import { EXIT, EXIT_SUMMARY } from "../src/core/shared/exit-codes.ts";

/** 生成専用のファイル */
export const COMMANDS_MD = "doc/reference/commands.md";

export type Format = "md" | "html";

const AUDIENCE_LABEL: Readonly<Record<Audience, string>> = { developer: "開発者", admin: "管理者", auto: "自動" };
const USER_LABEL: Readonly<Record<User, string>> = { human: "人", ai: "AI", actions: "GitHub Actions" };

const mdCell = (s: string): string => s.replaceAll("|", "\\|").replaceAll("\n", " ");
const htmlText = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** 表（見出しの行と、行の並び）を、書式に合わせて作る */
function table(
    format: Format,
    head: readonly string[],
    rows: readonly (readonly string[])[],
    code: readonly boolean[],
): string {
    const cell = (s: string, i: number): string => {
        if (format === "md") return code[i] === true && s !== "" ? `\`${mdCell(s)}\`` : mdCell(s);
        return code[i] === true && s !== "" ? `<code>${htmlText(s)}</code>` : htmlText(s);
    };
    if (format === "md") {
        return [
            `| ${head.join(" | ")} |`,
            `|${head.map(() => "---").join("|")}|`,
            ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
        ].join("\n");
    }
    return [
        "<table>",
        `  <thead><tr>${head.map((h) => `<th>${htmlText(h)}</th>`).join("")}</tr></thead>`,
        "  <tbody>",
        ...rows.map((r) => `    <tr>${r.map((c, i) => `<td>${cell(c, i)}</td>`).join("")}</tr>`),
        "  </tbody>",
        "</table>",
    ].join("\n");
}

/** 共通の終了コードの表（数の小さい順） */
export function exitCodesTable(format: Format): string {
    const rows = (Object.keys(EXIT) as (keyof typeof EXIT)[])
        .map((k) => ({ code: EXIT[k], summary: EXIT_SUMMARY[k] }))
        .sort((a, b) => a.code - b.code)
        .map((e) => [String(e.code), e.summary]);
    return table(format, ["コード", "意味"], rows, [true, false]);
}

const menuText = (c: Command): string => (c.menu ? `${c.menu.label}（${c.menu.description}）` : "");

/** コマンド一覧の表 */
export function commandListTable(format: Format, list: readonly Command[]): string {
    const rows = list.map((c) => [
        `sft ${c.name}`,
        c.summary,
        AUDIENCE_LABEL[c.audience],
        c.users.map((u) => USER_LABEL[u]).join("・"),
        menuText(c),
    ]);
    return table(format, ["コマンド", "用途", "対象", "使い手", "ランチャーのメニュー"], rows, [
        true,
        false,
        false,
        false,
        false,
    ]);
}

/** 1 つのコマンドの、オプションの表（なければ空） */
export function optionsTable(format: Format, c: Command): string {
    if (c.options.length === 0) return "";
    return table(
        format,
        ["オプション", "内容"],
        c.options.map((o) => [o.flag, o.summary]),
        [true, false],
    );
}

/** 1 つのコマンドの、共通のほかの終了コードの表（なければ空） */
export function commandExitCodesTable(format: Format, c: Command): string {
    if (c.exitCodes.length === 0) return "";
    return table(
        format,
        ["コード", "意味"],
        c.exitCodes.map((e) => [String(e.code), e.summary]),
        [true, false],
    );
}

/** 枠の名前ごとの、生成の関数。名前に `:` と引数を続けられる（例: command-options:check） */
export const GENERATORS: Readonly<Record<string, (format: Format, arg: string, list: readonly Command[]) => string>> = {
    "exit-codes": (format) => exitCodesTable(format),
    "command-list": (format, _arg, list) => commandListTable(format, list),
    "command-options": (format, arg, list) => {
        const c = list.find((x) => x.name === arg);
        if (!c) throw new Error(`枠 command-options:${arg}: そのコマンドがありません`);
        return optionsTable(format, c) || (format === "md" ? "（オプションなし）" : "<p>（オプションなし）</p>");
    },
    "command-exit-codes": (format, arg, list) => {
        const c = list.find((x) => x.name === arg);
        if (!c) throw new Error(`枠 command-exit-codes:${arg}: そのコマンドがありません`);
        return commandExitCodesTable(format, c) || (format === "md" ? "（共通のみ）" : "<p>（共通のみ）</p>");
    },
};

const BLOCK_RE =
    /^([ \t]*<!-- gen:([a-z0-9-]+)(?::([^ >]+))? -->)\n([\s\S]*?)^([ \t]*<!-- \/gen:\2(?::\3)? -->)[ \t]*$/gm;

/** Markdown のコードブロック（3 つのバッククォートで囲んだ部分）。枠の例を書いても、置き換えないために分ける */
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm;

/** コードブロックを除いた部分だけに、関数を当てる */
function outsideFences(text: string, fn: (part: string) => string): string {
    let last = 0;
    let out = "";
    for (const m of text.matchAll(FENCE_RE)) {
        out += fn(text.slice(last, m.index)) + m[0];
        last = (m.index ?? 0) + m[0].length;
    }
    return out + fn(text.slice(last));
}

/** 文書の中の枠を、生成した内容で置き換えた、新しい本文。枠がなければ同じ本文（コードブロックの中は対象外） */
export function applyBlocks(text: string, format: Format, list: readonly Command[]): string {
    return outsideFences(text, (part) => {
        let matched = 0;
        const next = part.replace(
            BLOCK_RE,
            (_all, open: string, name: string, arg: string | undefined, old: string, close: string) => {
                const gen = Object.hasOwn(GENERATORS, name) ? GENERATORS[name] : undefined;
                if (!gen) throw new Error(`知らない枠の名前: ${name}`);
                // 閉じ忘れ: 枠の中に、別の枠の開始が入っていたら、間の文章を消してしまうので、止める
                if (/^[ \t]*<!-- gen:/m.test(old))
                    throw new Error(`枠 ${name} の終了の印がありません（次の枠までの文章を消さないため、止めました）`);
                matched++;
                return `${open}\n${gen(format, arg ?? "", list)}\n${close}`;
            },
        );
        const opens = (part.match(/^[ \t]*<!-- gen:/gm) ?? []).length;
        const closes = (part.match(/^[ \t]*<!-- \/gen:/gm) ?? []).length;
        if (opens !== matched || closes !== matched)
            throw new Error(`枠の開始（${opens}）と終了（${closes}）の印が、対応していません`);
        return next;
    });
}

/** 枠の一覧（名前と引数） */
export function blocksIn(text: string): string[] {
    return [...text.replace(FENCE_RE, "").matchAll(BLOCK_RE)].map((m) =>
        m[3] === undefined ? (m[2] as string) : `${m[2]}:${m[3]}`,
    );
}

/** doc/reference/commands.md の全文 */
export function renderCommandsMd(list: readonly Command[]): string {
    const out: string[] = [
        "# sft コマンドリファレンス（自動生成）",
        "",
        "> **自動生成です。直接編集しないでください。** 元は、`src/commands/` の `Command` の定義と、`src/core/shared/exit-codes.ts` です。",
        "> 直すときは、コードを直して `node tools/docs-gen.ts --update` を実行します（設計: `doc/design/docs-generation-design.md`）。",
        "",
        "## 1. 終了コード（共通）",
        "",
        exitCodesTable("md"),
        "",
        "コマンドごとに、このほかの意味のあるコードを持つものは、3 章に書きます。",
        "",
        "## 2. コマンド一覧",
        "",
        commandListTable("md", list),
        "",
        "## 3. コマンドごと",
    ];
    list.forEach((c, i) => {
        out.push("", `### 3.${i + 1} \`sft ${c.name}\``, "", c.summary);
        const opts = optionsTable("md", c);
        if (opts) out.push("", "**オプション**", "", opts);
        const codes = commandExitCodesTable("md", c);
        if (codes) out.push("", "**終了コード（共通のほか）**", "", codes);
        if (c.questions.length > 0) out.push("", `**AI 操作の質問**: ${c.questions.map((q) => `\`${q}\``).join("・")}`);
    });
    return `${out.join("\n")}\n`;
}

/** なくなってはいけない枠（手で書いた表に戻すと、事実がずれても気づけないため） */
export const REQUIRED_BLOCKS: readonly (readonly [string, string])[] = [
    ["site/reference/commands-auto.html", "command-exit-codes:metasync"],
    ["site/reference/commands-dev.html", "exit-codes"],
];

/** REQUIRED_BLOCKS のうち、文書から消えているもの */
export function missingBlocks(read: (path: string) => string): string[] {
    return REQUIRED_BLOCKS.filter(([f, name]) => !blocksIn(read(f)).includes(name)).map(([f, name]) => `${f}: ${name}`);
}

/** 枠を持つ、git が追跡している文書 */
function documents(root: string): string[] {
    const files = execFileSync("git", ["-C", root, "ls-files", "-z", "*.md", "*.html"], { encoding: "utf8" }).split(
        "\0",
    );
    return files.filter((f) => f !== "" && f !== COMMANDS_MD && !f.startsWith("typedoc/") && existsSync(join(root, f)));
}

type Target = { path: string; next: string; current: string };

function targets(root: string): Target[] {
    const out: Target[] = [];
    const generated = join(root, COMMANDS_MD);
    out.push({
        path: COMMANDS_MD,
        next: renderCommandsMd(commands),
        current: existsSync(generated) ? readFileSync(generated, "utf8") : "",
    });
    for (const f of documents(root)) {
        const current = readFileSync(join(root, f), "utf8");
        const next = applyBlocks(current, f.endsWith(".html") ? "html" : "md", commands);
        out.push({ path: f, next, current });
    }
    return out;
}

export function main(
    argv: readonly string[],
    root: string = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
): number {
    const [cmd] = argv;
    if (cmd === "--list") {
        console.log(`${COMMANDS_MD}（全部を生成）`);
        for (const f of documents(root)) {
            const found = blocksIn(readFileSync(join(root, f), "utf8"));
            if (found.length > 0) console.log(`${f}: ${found.join(", ")}`);
        }
        return 0;
    }
    if (cmd === "--check" || cmd === "--update") {
        const stale = targets(root).filter((t) => t.next !== t.current);
        const missing = missingBlocks((f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : ""));
        if (missing.length > 0) {
            console.log(`必要な枠がありません（枠の印を戻してください）:\n${missing.map((m) => `  ${m}`).join("\n")}`);
            return 1;
        }
        if (cmd === "--check") {
            if (stale.length === 0) return 0;
            console.log(
                `生成した部分が古くなっています（node tools/docs-gen.ts --update）:\n${stale.map((t) => `  ${t.path}`).join("\n")}`,
            );
            return 1;
        }
        for (const t of stale) {
            writeFileSync(join(root, t.path), t.next, "utf8");
            console.log(`書き直しました: ${t.path}`);
        }
        if (stale.length === 0) console.log("すべて最新です");
        return 0;
    }
    console.error("使い方: node tools/docs-gen.ts --check | --update | --list");
    return cmd === "-h" || cmd === "--help" ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    process.exit(main(process.argv.slice(2)));
