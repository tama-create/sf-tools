// tests/e2e/remote.ts - e2e が GitHub・Salesforce に触れる部品（テスト用のリポジトリ・外部クライアントアプリ・Apex の一覧と削除）。
// 外のコマンドは、呼び出し側が渡す Runner（src/core/shared/toolbox.ts）だけを通す。削除は、guards.ts の名前の形式を必ず通り、
// 実行前のガード（guardOk）を通っていないと動かない。**この安全ガードを緩めないこと**（CLAUDE.md 2.4）。
//
// 一覧の取得に失敗したのを「対象なし」と取り違えると、削除されないまま「成功」と報告してしまうため、
// 取得の成否を必ず確認し、失敗が続いたら null を返す（呼び出し側が中断する）。

import { HELLO_SET, VERIFY_APEX_HELLO, VERIFY_APEX_HELLO_TEST } from "../../src/core/project/verify-gh.ts";
import type { Runner } from "../../src/core/shared/toolbox.ts";
import { type Env, isTargetApex, isTargetEca, isTargetPage, isTargetRepo, maskLine, tierAlias } from "./guards.ts";

export type RemoteCtx = {
    run: Runner;
    env: Env;
    /** 実行前のガード（guards.ts の guardEnv）を通ったか。通っていなければ、削除・一覧は動かない */
    guardOk: boolean;
    /** 待機（一覧の再試行の間） */
    sleep: (ms: number) => Promise<void>;
    /** 一時フォルダを作る（名前は <kind>.XXXXXX の形。強制終了で残っても、掃除の対象になる）。返すのは、その場所 */
    makeTempDir: (kind: "e2e-eca-del" | "e2e-run") => string;
    /** 警告の出し方（なければ出さない。apexCount の失敗の理由に使う） */
    log?: (level: string, text: string) => void;
    /** 一時フォルダの中へ、ファイルを書く（親のフォルダも作る） */
    writeFile: (path: string, text: string) => void;
    removeDir: (path: string) => void;
    /** 一覧の取得の試行回数（既定 3）・待ち時間 ms（既定 5000） */
    retry?: number;
    retryWaitMs?: number;
};

export function requireGuard(ctx: RemoteCtx): void {
    if (!ctx.guardOk) throw new Error("e2e のガードを通っていないため実行できません。");
}

/** いま操作する段階（E2E_TIER。未設定なら main）の、管理用エイリアス */
export function currentAlias(env: Env): string {
    const alias = tierAlias(env.E2E_TIER ?? "main");
    if (alias === null) throw new Error(`E2E_TIER が不正です: ${env.E2E_TIER}`);
    return alias;
}

/** 一覧の取得を、成功するまで再試行する。成功したら標準出力、失敗が続いたら null */
async function listWithRetry(ctx: RemoteCtx, command: string, args: string[]): Promise<string | null> {
    const tries = ctx.retry ?? 3;
    for (let i = 1; i <= tries; i++) {
        const r = await ctx.run(command, args).catch(() => null);
        if (r !== null && r.code === 0) return r.stdout;
        if (i < tries) await ctx.sleep(ctx.retryWaitMs ?? 5000);
    }
    return null;
}

/** 行（CR を除く）のうち、判定に合うものだけ */
const only = (names: Iterable<string>, ok: (n: string) => boolean): string[] =>
    [...names].map((n) => n.replace(/\r$/, "")).filter(ok);

/** GitHub のテスト用リポジトリの一覧（名前のみ）。取得に失敗したら null */
export async function listTargetRepos(ctx: RemoteCtx): Promise<string[] | null> {
    requireGuard(ctx);
    const owner = ctx.env.E2E_OWNER ?? "";
    const out = await listWithRetry(ctx, "gh", [
        "repo",
        "list",
        owner,
        "--limit",
        "200",
        "--json",
        "name",
        "--jq",
        ".[].name",
    ]);
    return out === null ? null : only(out.split("\n"), isTargetRepo);
}

/** テスト用リポジトリを消す。名前が対象の形でなければ、消さずに例外 */
export async function deleteRepo(ctx: RemoteCtx, name: string): Promise<void> {
    requireGuard(ctx);
    if (!isTargetRepo(name)) throw new Error(`削除対象外のリポジトリ名です: ${name}`);
    const owner = ctx.env.E2E_OWNER ?? "";
    const r = await ctx.run("gh", ["repo", "delete", `${owner}/${name}`, "--yes"]).catch(() => null);
    if (r === null || r.code !== 0) throw new Error(`リポジトリの削除に失敗しました: ${owner}/${name}`);
}

/** sf の --json の出力から、キーの値（"fullName": "…" など）を、出てくる順に集める */
export function jsonValues(text: string, key: string): string[] {
    const re = new RegExp(`"${key}": *"([^"]*)"`, "g");
    return [...text.matchAll(re)].map((m) => m[1] as string);
}

/** Salesforce のテスト用外部クライアントアプリの一覧（名前のみ）。取得に失敗したら null */
export async function listTargetEcas(ctx: RemoteCtx): Promise<string[] | null> {
    requireGuard(ctx);
    const out = await listWithRetry(ctx, "sf", [
        "org",
        "list",
        "metadata",
        "--metadata-type",
        "ExternalClientApplication",
        "--target-org",
        currentAlias(ctx.env),
        "--json",
    ]);
    return out === null ? null : only(jsonValues(out, "fullName"), isTargetEca);
}

/** Salesforce に残った pull の確認用のページの一覧（名前のみ）。取得に失敗したら null */
export async function listTargetPages(ctx: RemoteCtx): Promise<string[] | null> {
    requireGuard(ctx);
    const out = await listWithRetry(ctx, "sf", [
        "data",
        "query",
        "--query",
        "SELECT Name FROM ApexPage WHERE Name LIKE 'SftE2ePull%'",
        "--target-org",
        currentAlias(ctx.env),
        "--json",
    ]);
    return out === null ? null : only(jsonValues(out, "Name"), isTargetPage);
}

/** Salesforce のテスト用 Apex クラス（Hello World とそのテスト）の一覧（名前のみ）。取得に失敗したら null */
export async function listTargetApex(ctx: RemoteCtx, hello: string, helloTest: string): Promise<string[] | null> {
    requireGuard(ctx);
    const out = await listWithRetry(ctx, "sf", [
        "data",
        "query",
        "--query",
        `SELECT Name FROM ApexClass WHERE Name IN ('${hello}','${helloTest}')`,
        "--target-org",
        currentAlias(ctx.env),
        "--json",
    ]);
    return out === null ? null : only(jsonValues(out, "Name"), isTargetApex);
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const API_VERSION = "64.0";

/** 外部クライアントアプリ 1 つ（5 つの構成要素）の、削除用のマニフェスト（destructiveChanges.xml） */
export function ecaDestructiveXml(name: string): string {
    const parts: [string, string][] = [
        [name, "ExternalClientApplication"],
        [`${name}_glbloauth`, "ExtlClntAppGlobalOauthSettings"],
        [`${name}_oauth`, "ExtlClntAppOauthSettings"],
        [`${name}_oauthPlcy`, "ExtlClntAppOauthConfigurablePolicies"],
        [`${name}_plcy`, "ExtlClntAppConfigurablePolicies"],
    ];
    const types = parts.map(([member, type]) => `  <types><members>${member}</members><name>${type}</name></types>`);
    return [
        XML_HEAD,
        '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
        ...types,
        `  <version>${API_VERSION}</version>`,
        "</Package>",
        "",
    ].join("\n");
}

/** Apex クラスの、削除用のマニフェスト（destructiveChanges.xml） */
export function apexDestructiveXml(names: readonly string[]): string {
    const members = names.map((n) => `    <members>${n}</members>`);
    return [
        XML_HEAD,
        '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
        "  <types>",
        ...members,
        "    <name>ApexClass</name>",
        "  </types>",
        `  <version>${API_VERSION}</version>`,
        "</Package>",
        "",
    ].join("\n");
}

const EMPTY_PACKAGE = `${XML_HEAD}\n<Package xmlns="http://soap.sforce.com/2006/04/metadata"><version>${API_VERSION}</version></Package>\n`;
const SFDX_PROJECT = `${JSON.stringify({ packageDirectories: [{ path: "force-app", default: true }], namespace: "", sourceApiVersion: API_VERSION })}\n`;

/** sf が失敗したときに、原因が分かるように、出力の末尾を、伏せ字を通して出す */
function showSfFailure(ctx: RemoteCtx, r: { code: number; stdout: string; stderr: string } | null): void {
    if (r !== null && r.code === 0) return;
    const lines = `${r?.stdout ?? ""}\n${r?.stderr ?? ""}`.split("\n").filter((l) => l.trim() !== "");
    for (const l of lines.slice(-10)) ctx.log?.("WARNING", `    ${maskLine(l.replace(/\r$/, ""), ctx.env)}`);
}

/** 削除用のデプロイ（destructiveChanges）を、一時フォルダで行い、フォルダを必ず消す。成否は sf の終了コード */
async function destructiveDeploy(ctx: RemoteCtx, destructiveXml: string): Promise<boolean> {
    const work = ctx.makeTempDir("e2e-eca-del");
    try {
        ctx.writeFile(`${work}/sfdx-project.json`, SFDX_PROJECT);
        ctx.writeFile(`${work}/force-app/main/default/.gitkeep`, "");
        ctx.writeFile(`${work}/package.xml`, EMPTY_PACKAGE);
        ctx.writeFile(`${work}/destructiveChanges.xml`, destructiveXml);
        const r = await ctx
            .run(
                "sf",
                [
                    "project",
                    "deploy",
                    "start",
                    "--manifest",
                    "package.xml",
                    "--post-destructive-changes",
                    "destructiveChanges.xml",
                    "--target-org",
                    currentAlias(ctx.env),
                    "--wait",
                    "10",
                ],
                { cwd: work },
            )
            .catch(() => null);
        showSfFailure(ctx, r);
        return r !== null && r.code === 0;
    } finally {
        // 一時フォルダを消せなくても（Windows で、sf の子プロセスが、少しの間、フォルダを掴んでいることがある）、デプロイの成否は失わない。
        // 残ったフォルダは、名前（e2e-eca-del.XXXXXX）が掃除の対象なので、次回の前掃除で消える。中に、秘密の値はない
        try {
            ctx.removeDir(work);
        } catch (e) {
            ctx.log?.(
                "WARNING",
                `  一時フォルダを消せませんでした（次回の前掃除で消えます）: ${e instanceof Error ? e.message : String(e)}`,
            );
        }
    }
}

/** 外部クライアントアプリ 1 つを消す。名前が対象の形でなければ、消さずに例外。成否を返す（呼び出し側は、さらに一覧の再取得で、消えたことを確認する） */
export async function deleteEca(ctx: RemoteCtx, name: string): Promise<boolean> {
    requireGuard(ctx);
    if (!isTargetEca(name)) throw new Error(`削除対象外のアプリ名です: ${name}`);
    return destructiveDeploy(ctx, ecaDestructiveXml(name));
}

/** テスト用 Apex クラスを消す（1 つ以上）。1 つでも対象外の名前なら、何も消さずに例外 */
export async function deleteApex(ctx: RemoteCtx, names: readonly string[]): Promise<boolean> {
    requireGuard(ctx);
    if (names.length === 0) throw new Error("削除する Apex クラスが指定されていません。");
    for (const n of names) if (!isTargetApex(n)) throw new Error(`削除対象外の Apex クラス名です: ${n}`);
    return destructiveDeploy(ctx, apexDestructiveXml(names));
}

/** Apex クラスの、メタデータ API 形式のマニフェスト（package.xml）。Hello World の配備用 */
function apexPackageXml(names: readonly string[]): string {
    const members = names.map((n) => `    <members>${n}</members>`);
    return [
        XML_HEAD,
        '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
        "  <types>",
        ...members,
        "    <name>ApexClass</name>",
        "  </types>",
        `  <version>${API_VERSION}</version>`,
        "</Package>",
        "",
    ].join("\n");
}

/**
 * Hello World の Apex クラス（とそのテスト）を、SF-TOOLS の経路（sft push・wf-release）を通さずに、組織へ直接デプロイする。
 * 「組織側だけに差分がある」状態を作る（wf-metasync の反映の確認用。scenario の metasync-diff）。
 * デプロイできるのは、許可された 2 つの名前だけ（isTargetApex）。管理用ログイン済みであること。削除は deleteApex。成否は sf の終了コード
 */
export async function deployHello(
    ctx: RemoteCtx,
    hello = VERIFY_APEX_HELLO,
    helloTest = VERIFY_APEX_HELLO_TEST,
): Promise<boolean> {
    requireGuard(ctx);
    if (!isTargetApex(hello) || !isTargetApex(helloTest)) throw new Error("デプロイ対象外の Apex クラス名です。");
    const work = ctx.makeTempDir("e2e-run");
    try {
        ctx.writeFile(`${work}/package.xml`, apexPackageXml([hello, helloTest]));
        for (const name of [hello, helloTest]) {
            const cls = HELLO_SET.content(`classes/${name}.cls`);
            const meta = HELLO_SET.content(`classes/${name}.cls-meta.xml`);
            if (cls === null || meta === null) throw new Error(`Hello World の本文を作れません: ${name}`);
            ctx.writeFile(`${work}/classes/${name}.cls`, cls);
            ctx.writeFile(`${work}/classes/${name}.cls-meta.xml`, meta);
        }
        // Apex のデプロイは、テストが要る（指定したテストだけを実行）
        const r = await ctx
            .run(
                "sf",
                [
                    "project",
                    "deploy",
                    "start",
                    "--metadata-dir",
                    ".",
                    "--target-org",
                    currentAlias(ctx.env),
                    "--test-level",
                    "RunSpecifiedTests",
                    "--tests",
                    helloTest,
                    "--wait",
                    "15",
                    "--concise",
                ],
                { cwd: work },
            )
            .catch(() => null);
        return r !== null && r.code === 0;
    } finally {
        // Windows では、sf の子プロセスが、少しの間、フォルダを掴んでいて、消せない（EPERM）ことがある。デプロイの成否を、後始末の失敗で失わない
        try {
            ctx.removeDir(work);
        } catch (e) {
            ctx.log?.(
                "WARNING",
                `  一時フォルダを消せませんでした（次回の前掃除で消えます）: ${e instanceof Error ? e.message : String(e)}`,
            );
        }
    }
}

/**
 * Salesforce にある、テスト用 Apex クラスの件数。取得に失敗したら null。
 * 失敗したときは、sf のエラーの要点（先頭の 6 行。Token・認証 URL は伏せる）を警告として出す（ctx.log があれば）
 */
export async function apexCount(ctx: RemoteCtx, name: string): Promise<number | null> {
    requireGuard(ctx);
    if (!isTargetApex(name)) throw new Error(`対象外の Apex クラス名です: ${name}`);
    const r = await ctx
        .run("sf", [
            "data",
            "query",
            "--query",
            `SELECT COUNT() FROM ApexClass WHERE Name = '${name}'`,
            "--target-org",
            currentAlias(ctx.env),
            "--json",
        ])
        .catch(() => null);
    if (r === null || r.code !== 0) {
        ctx.log?.("WARNING", `  Apex クラス ${name} の件数の取得に失敗しました。sf の出力:`);
        const lines = `${r?.stdout ?? ""}\n${r?.stderr ?? ""}`.split("\n").filter((l) => l.trim() !== "");
        for (const l of lines.slice(0, 6)) ctx.log?.("WARNING", `    ${maskLine(l.replace(/\r$/, ""), ctx.env)}`);
        return null;
    }
    const m = /"totalSize": *([0-9]+)/.exec(r.stdout);
    return m === null ? null : Number(m[1]);
}

/** pull の確認用の Visualforce ページを、組織へ直接作る（テストが要らない種類）。名前が対象の形でなければ、作らずに例外 */
export async function deployPage(ctx: RemoteCtx, name: string, body = "e2e"): Promise<boolean> {
    requireGuard(ctx);
    if (!isTargetPage(name)) throw new Error(`デプロイ対象外のページ名です: ${name}`);
    const work = ctx.makeTempDir("e2e-run");
    try {
        ctx.writeFile(
            `${work}/package.xml`,
            `${XML_HEAD}\n<Package xmlns="http://soap.sforce.com/2006/04/metadata"><types><members>${name}</members><name>ApexPage</name></types><version>${API_VERSION}</version></Package>\n`,
        );
        ctx.writeFile(`${work}/pages/${name}.page`, `<apex:page>${body}</apex:page>\n`);
        ctx.writeFile(
            `${work}/pages/${name}.page-meta.xml`,
            `${XML_HEAD}\n<ApexPage xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>${API_VERSION}</apiVersion><label>${name}</label></ApexPage>\n`,
        );
        const r = await ctx
            .run(
                "sf",
                [
                    "project",
                    "deploy",
                    "start",
                    "--metadata-dir",
                    ".",
                    "--target-org",
                    currentAlias(ctx.env),
                    "--wait",
                    "10",
                    "--concise",
                ],
                { cwd: work },
            )
            .catch(() => null);
        showSfFailure(ctx, r);
        return r !== null && r.code === 0;
    } finally {
        try {
            ctx.removeDir(work);
        } catch (e) {
            ctx.log?.(
                "WARNING",
                `  一時フォルダを消せませんでした（次回の前掃除で消えます）: ${e instanceof Error ? e.message : String(e)}`,
            );
        }
    }
}

/** pull の確認用の Visualforce ページを消す。名前が対象の形でなければ、消さずに例外 */
export async function deletePage(ctx: RemoteCtx, name: string): Promise<boolean> {
    requireGuard(ctx);
    if (!isTargetPage(name)) throw new Error(`削除対象外のページ名です: ${name}`);
    return destructiveDeploy(
        ctx,
        `${XML_HEAD}\n<Package xmlns="http://soap.sforce.com/2006/04/metadata"><types><members>${name}</members><name>ApexPage</name></types><version>${API_VERSION}</version></Package>\n`,
    );
}
