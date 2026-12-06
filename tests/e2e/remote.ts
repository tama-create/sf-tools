// tests/e2e/remote.ts - e2e が GitHub・Salesforce に触れる部品（テスト用のリポジトリ・外部クライアントアプリ・Apex の一覧と削除）。
// tests/e2e/lib.sh の e2e_list_target_* / e2e_delete_* の移し先（段階 6 の C。doc/stage6-plan.md）。
// 外のコマンドは、呼び出し側が渡す Runner（src/core/toolbox.ts）だけを通す。削除は、guards.ts の名前の形式を必ず通り、
// 実行前のガード（guardOk）を通っていないと動かない。**この安全ガードを緩めないこと**（CLAUDE.md 3.1）。
//
// 一覧の取得に失敗したのを「対象なし」と取り違えると、削除されないまま「成功」と報告してしまうため、
// 取得の成否を必ず確認し、失敗が続いたら null を返す（呼び出し側が中断する）。
import type { Runner } from "../../src/core/toolbox.ts";
import { type Env, isTargetApex, isTargetEca, isTargetRepo, tierAlias } from "./guards.ts";

export type RemoteCtx = {
  run: Runner;
  env: Env;
  /** 実行前のガード（guards.ts の guardEnv）を通ったか。通っていなければ、削除・一覧は動かない */
  guardOk: boolean;
  /** 待機（一覧の再試行の間） */
  sleep: (ms: number) => Promise<void>;
  /** 一時フォルダを作る（名前は e2e-eca-del.XXXXXX の形。強制終了で残っても、掃除の対象になる）。返すのは、その場所 */
  makeTempDir: () => string;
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
const only = (names: Iterable<string>, ok: (n: string) => boolean): string[] => [...names].map((n) => n.replace(/\r$/, "")).filter(ok);

/** GitHub のテスト用リポジトリの一覧（名前のみ）。取得に失敗したら null */
export async function listTargetRepos(ctx: RemoteCtx): Promise<string[] | null> {
  requireGuard(ctx);
  const owner = ctx.env.E2E_OWNER ?? "";
  const out = await listWithRetry(ctx, "gh", ["repo", "list", owner, "--limit", "200", "--json", "name", "--jq", ".[].name"]);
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

/** 削除用のデプロイ（destructiveChanges）を、一時フォルダで行い、フォルダを必ず消す。成否は sf の終了コード */
async function destructiveDeploy(ctx: RemoteCtx, destructiveXml: string): Promise<boolean> {
  const work = ctx.makeTempDir();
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
    return r !== null && r.code === 0;
  } finally {
    ctx.removeDir(work);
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
