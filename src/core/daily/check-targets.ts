/**
 * ターゲットファイル（deploy-target.txt / remove-target.txt）の構文チェック。シェル版の bin/sf-check.sh の移し先
 * （doc/design/rebuild-design.md 11.2 の段階 2。仕様の正本は、移し元の冒頭コメント）。release・push・フック・ランチャーが呼ぶ。
 * 外との出入りは、渡された道具の箱だけ（7.2）。作業ディレクトリは、プロジェクトのルート
 *
 * 【処理】
 *   1. 各ターゲットファイルを 1 行ずつ検証する（CR と前後の空白を除き、空行と # の行は読み飛ばす。セクションは [files] / [members]。
 *      最初のマーカーより前は [files]）
 *        [files]  : リポジトリの外を指すパス（絶対パス・.. を含むパス）・存在しないパス・認めないフォルダはエラー。
 *                   フォルダは、lwc/<名前>・aura/<名前>・objects/<名前> だけ書ける（リリース・削除の対象が広がりすぎるため）
 *        \[members\]: 「種別名:メンバー名」の形でない（: がない・先頭か末尾が :）ときはエラー
 *   2. エラーでない行について、種類の可否を確認する（metadata-capability.txt。deploy は release 列・remove は delete 列。
 *      ng はエラー・limited は警告）。SF_CHECK_IGNORE_CAPABILITY=1 で省略できる
 *   3. テストクラス不足を確認する（警告のみ）
 * 【シェル版との違い】\@isTest を含む .cls の探索（Step B）は、.git と node_modules の中を見ない（速さのため。リリースの対象になる場所ではない）
 *
 * @packageDocumentation
 */

import type { Toolbox } from "../shared/toolbox.ts";
import { type CapabilityRow, checkCapability, typeOfPath } from "./metadata-types.ts";

const stripDot = (p: string): string => (p.startsWith("./") ? p.slice(2) : p);

type Section = "files" | "members";

function isOutsideRepo(p: string): boolean {
    return (
        /^\//.test(p) ||
        /^[A-Za-z]:[\\/]/.test(p) ||
        p === ".." ||
        p.startsWith("../") ||
        p.includes("/../") ||
        p.endsWith("/..")
    );
}

/** 1 行の指摘を、画面の 2 行にする */
function report(
    box: Toolbox,
    level: "error" | "warning",
    file: string,
    line: number | null,
    content: string,
    message: string,
): void {
    box.output.out(`  ${file}:${line === null ? "" : `${line}:`} ${level}: ${message}`);
    box.output.out(`    → ${content}`);
}

type Checker = {
    box: Toolbox;
    capability: ReadonlyMap<string, CapabilityRow> | null;
    ignoreCapability: boolean;
    errors: number;
};

function capabilityCheck(c: Checker, label: string, lineno: number, content: string, type: string | null): void {
    if (c.capability === null) return;
    const r = checkCapability(c.capability, label, type, c.ignoreCapability);
    if (r.level === "ok") return;
    const note = r.note === "" ? "" : `（${r.note}）`;
    if (r.level === "error") {
        report(
            c.box,
            "error",
            label,
            lineno,
            content,
            `「${r.type}」は、API で${r.what}できないことを確認済みです${note}。組織の権限で、できる場合は、SF_CHECK_IGNORE_CAPABILITY=1 で、この確認を省略できます`,
        );
        c.errors++;
    } else {
        report(
            c.box,
            "warning",
            label,
            lineno,
            content,
            `「${r.type}」は、条件によって、${r.what}できないことがあります${note}`,
        );
    }
}

function checkTargetFile(c: Checker, file: string, label: string): void {
    const { box } = c;
    if (!box.files.exists(file)) {
        box.output.err(`[INFO] ${label}: ファイルが存在しません。スキップします。(${file})`);
        return;
    }
    box.output.err(`[INFO] ${label} を検証します: ${file}`);
    const start = c.errors;
    const fail = (lineno: number, content: string, message: string): void => {
        report(box, "error", label, lineno, content, message);
        c.errors++;
    };
    let section: Section = "files";
    let entries = 0;
    const lines = box.files.readText(file).split("\n");
    for (let i = 0; i < lines.length; i++) {
        const lineno = i + 1;
        const clean = (lines[i] as string).replace(/\r/g, "").trim();
        if (clean === "" || clean.startsWith("#")) continue;
        if (clean === "[files]") {
            section = "files";
            continue;
        }
        if (clean === "[members]") {
            section = "members";
            continue;
        }
        entries++;
        if (section === "members") {
            if (!clean.includes(":") || clean.startsWith(":") || clean.endsWith(":"))
                fail(lineno, clean, "書式エラー（種別名:メンバー名）");
            else capabilityCheck(c, label, lineno, clean, clean.slice(0, clean.indexOf(":")));
        } else if (isOutsideRepo(clean)) {
            fail(lineno, clean, "リポジトリの外を指すパスは使えません（絶対パス・.. を含むパス）");
        } else if (box.files.isDir(clean)) {
            // フォルダは、1 つのコンポーネント・オブジェクトを丸ごと指すものだけ認める（広いフォルダは、対象が意図より広がるため）
            if (/(^|\/)(lwc|aura|objects)\/[^/]+\/?$/.test(clean))
                capabilityCheck(c, label, lineno, clean, typeOfPath(clean));
            else
                fail(
                    lineno,
                    clean,
                    "フォルダは、LWC・Aura のコンポーネントとオブジェクト（lwc/<名前>・aura/<名前>・objects/<名前>）だけ書けます。ほかのフォルダは、リリース・削除の対象が広がりすぎます",
                );
        } else if (!box.files.exists(clean)) {
            fail(lineno, clean, "パスが存在しません");
        } else {
            capabilityCheck(c, label, lineno, clean, typeOfPath(clean));
        }
    }
    if (entries === 0) box.output.err(`[INFO] ${label}: 何も書かれていません。`);
    else if (c.errors === start) box.output.err(`[SUCCESS] ${label}: 問題なし。`);
}

/** テストクラス不足の確認（警告のみ）。deploy-target.txt の [files] の .cls のうち、@isTest のないものに、対応するテストクラスがあるか */
function checkMissingTests(box: Toolbox, deployList: string): void {
    if (!box.files.exists(deployList)) return;
    const deployed: string[] = [];
    let section: Section = "files";
    for (const raw of box.files.readText(deployList).split("\n")) {
        const clean = raw.replace(/\r/g, "").trim();
        if (clean === "" || clean.startsWith("#")) continue;
        if (clean === "[files]") section = "files";
        else if (clean === "[members]") section = "members";
        else if (section === "files" && clean.endsWith(".cls")) deployed.push(clean);
    }
    if (deployed.length === 0) return;
    box.output.err("[INFO] テストクラス不足チェックを実行します...");
    const deploySet = new Set(deployed.map(stripDot));
    let tests: { path: string; text: string }[] | null = null; // @isTest を含む .cls（大文字・小文字を区別する）。最初に 1 回だけ読む
    let warnings = 0;
    for (const path of deployed) {
        if (!box.files.exists(path)) continue;
        if (box.files.readText(path).toLowerCase().includes("@istest")) continue; // テストクラス自身
        const name = (path.split("/").pop() as string).replace(/\.cls$/, "");
        const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) || "/" : ".";
        // Step A: 命名規則（同じフォルダの <名前>Test.cls / <名前>_Test.cls）
        let found = [`${dir}/${name}Test.cls`, `${dir}/${name}_Test.cls`].find((p) => box.files.exists(p)) ?? "";
        // Step B: 見つからなければ、@isTest を含む .cls のうち、クラス名を単語として含む最初のもの
        if (found === "") {
            tests ??= box.files
                .walkFiles(".")
                .filter((p) => p.endsWith(".cls"))
                .map((p) => ({ path: p, text: box.files.readText(p) }))
                .filter((t) => t.text.includes("@isTest"));
            const word = new RegExp(`(^|[^A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`);
            found = tests.find((t) => word.test(t.text))?.path ?? "";
        }
        if (found === "") continue;
        found = stripDot(found);
        if (!deploySet.has(found)) {
            report(
                box,
                "warning",
                deployList,
                null,
                found,
                `${name} のテストクラスが deploy-target.txt に含まれていません（本番/Sandbox に存在する場合は無視可）`,
            );
            warnings++;
        }
    }
    if (warnings > 0) box.output.err(`[WARNING] テストクラス不足の可能性: ${warnings}件`);
    else box.output.err("[SUCCESS] テストクラスチェック: 問題なし。");
}

/**
 * ターゲットファイルを検証する。戻り値は、エラーの数（0 = エラーなし。警告のみ・検証を飛ばした場合を含む）。
 * removeList が空文字なら、deploy-target.txt だけを検証する。
 * capability は、可否の表（なければ null = 可否の確認をしない）。SF_CHECK_IGNORE_CAPABILITY=1 なら、可否の確認を省略する
 */
export function checkTargets(
    box: Toolbox,
    deployList: string,
    removeList: string,
    capability: ReadonlyMap<string, CapabilityRow> | null,
): number {
    box.output.err("[HEADER] デプロイターゲットファイルを検証します (sft check)");
    const c: Checker = { box, capability, ignoreCapability: box.env("SF_CHECK_IGNORE_CAPABILITY") === "1", errors: 0 };
    checkTargetFile(c, deployList, "deploy-target.txt");
    if (removeList !== "") checkTargetFile(c, removeList, "remove-target.txt");
    checkMissingTests(box, deployList);
    if (c.errors > 0) {
        box.output.out(`\nerror: ${c.errors} 件のエラーが検出されました。ターゲットファイルを修正してください。\n`);
        return c.errors;
    }
    box.output.err("[SUCCESS] 構文チェック完了。問題はありませんでした。");
    return 0;
}
