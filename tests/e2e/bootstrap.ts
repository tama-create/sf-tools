// tests/e2e/bootstrap.ts - e2e テストの鍵一式（~/.sf-tools-e2e/fixture.env）を作る（最初の 1 回だけ）
// tests/e2e/bootstrap.sh の移し先（段階 6 の C。doc/stage6-plan.md）。部品は session.ts（認証 URL の取得）・context.ts（鍵一式の読み込み・ガード）。
// e2e テストが使う Token などを、対話で入力して、リポジトリの外のファイルに保存する。
// Token の作成そのものは自動化できないため、ここで 1 回だけ、手動で用意したものを入力する。
//
// 【事前に用意するもの】
//   1. Classic PAT（repo・workflow）            → sft の project create と同じもの
//   2. Slack の Bot Token と、通知先の共有チャンネルの ID（Bot をそのチャンネルに招待済み）
//   3. テスト用の Salesforce 組織（本番または Developer Edition。Sandbox ではない）の管理者ユーザー
//      ・1 層（main のみ）の検証には、1 つ。
//      ・2 層（main + staging）には 2 つ、3 層（main + staging + develop）には 3 つ。**層の数だけ、別々の組織が要る**
//        （段階ごとに、その組織にだけリリースされることを確認するため。同じ組織を、複数の段階には使えない）。
//        2 つ目以降は、この最初の登録のあとで、--add-orgs で追加する
//
// 【使い方】 node tests/e2e/bootstrap.ts [--add-orgs | --refresh-orgs | --refresh-pat]
//
// 【処理の流れ】
//   1. 保存先の確認（既にあれば、上書きの確認）
//   2. オーナー・gh ユーザー・作業フォルダの root・各 Token・チャンネル ID の入力
//   3. sf の終了コードの確認（npm 版が前提。終了コードが 0 でなければ中断する）
//   4. ブラウザで Salesforce にログイン（1 回だけ）→ 認証 URL を取得して保存
//   5. 保存したファイルの読み込みとガードの確認
//
// 【オプション】
//   --add-orgs     : 既にある鍵一式に、staging・develop 用のテスト用組織（認証 URL）だけを追加する
//                    （2 層・3 層の通し検証に必要。Token などは、入力し直さない。ブラウザでのログインが、組織の数だけ必要）
//   --refresh-orgs : 登録済みの組織（main・staging・develop）の認証 URL が、いまも有効かを確認し、**無効なものだけ**を、
//                    ブラウザでのログインで取り直す（Token などの、ほかの値は、そのまま）。
//                    リフレッシュトークンは、同じユーザーでログインを繰り返すと、古いものから無効になる
//                    （e2e が RefreshTokenAuthError で失敗したときに使う）。有効なものには、何もしない
//   --refresh-pat  : 鍵一式の Classic PAT（E2E_PAT_TOKEN）だけを、取り替える（失効したときに使う。新しい Token を、画面に出さずに入力する。
//                    入力した Token は、GitHub に問い合わせて、E2E_GH_USER のものか・Classic（repo・workflow の権限）かを確かめてから、保存する）
//   -h, --help     : このヘルプを表示する
//
// 【保存先】 ~/.sf-tools-e2e/fixture.env（権限は本人のみ。E2E_FIXTURE 環境変数で変更できる）
//
// 守るもの:
//   ・組織は、段階ごとに別のものであること（同じ組織を 2 つの段階に使うと、「その組織にだけリリースされる」確認が成り立たない）。
//     重複があれば、鍵一式を更新せずに中断する。保存は、すべての確認が済んでから、まとめて行う
//   ・認証 URL（リフレッシュトークンを含む）は、画面・ログに出さない。値の確認は、組織 ID（00D…）で行う
import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { realToolbox } from "../../src/io/toolbox.ts";
import { fixturePath, loadFixtureEnv, passGuard, realCleanupCtx } from "./context.ts";
import { isOrgId } from "./guards.ts";
import { getSfdxAuthUrl, type SessionCtx } from "./session.ts";

export type BootstrapCtx = SessionCtx & {
    /** y/N の確認。y なら true・それ以外は false。q（中断）は例外 */
    askYn: (question: string) => Promise<boolean>;
    /** 1 行の入力。q（中断）・入力の終わりは例外 */
    readText: (prompt: string) => Promise<string>;
    /** 表示しない入力。q（中断）・入力の終わり・端末でないときは例外 */
    readSecret: (prompt: string) => Promise<string>;
    /** 鍵一式を書く（フォルダがなければ作る。本人だけが読める権限。Windows は効かない） */
    writeSecureFile: (path: string, text: string) => void;
};

type TierDef = { tier: "main" | "staging" | "develop"; variable: string };
const TIER_DEFS: readonly TierDef[] = [
    { tier: "main", variable: "E2E_SFDX_AUTH_URL" },
    { tier: "staging", variable: "E2E_SFDX_AUTH_URL_STG" },
    { tier: "develop", variable: "E2E_SFDX_AUTH_URL_DEV" },
];

const LOGIN_WEB_TIMEOUT_MS = 180_000; // ブラウザでの操作の上限（sf 自身の待ちは 2 分）

/** ログイン済みの組織の ID。取得できない・形式が違えば null */
export async function orgIdOf(ctx: SessionCtx, alias: string): Promise<string | null> {
    const r = await ctx
        .run("sf", ["org", "display", "--target-org", alias, "--json"], { timeoutMs: 120_000 })
        .catch(() => null);
    if (r === null || r.code !== 0) return null;
    try {
        const id = ((JSON.parse(r.stdout) as { result?: { id?: unknown } }).result?.id ?? "") as unknown;
        return typeof id === "string" && isOrgId(id) ? id : null;
    } catch {
        return null;
    }
}

const aliasUnset = async (ctx: SessionCtx, alias: string): Promise<void> => {
    await ctx.run("sf", ["alias", "unset", alias], { timeoutMs: 60_000 }).catch(() => null); // 未設定でも続行（後始末のため、エラーは無視）
};

/**
 * ブラウザでログインして、認証 URL と組織 ID を取得する（仮のエイリアスは、終わりに外す）。失敗したら例外。
 * label は、案内の文に入れる表示名（例: 「staging 用の」）
 */
export async function loginViaBrowser(
    ctx: SessionCtx,
    alias: string,
    label: string,
): Promise<{ url: string; orgId: string }> {
    ctx.log(
        "INFO",
        `ブラウザが開きます。${label}テスト用 Salesforce 組織に、管理者でログインしてください（2 分以内）。`,
    );
    await aliasUnset(ctx, alias);
    try {
        const r = await ctx
            .run("sf", ["org", "login", "web", "--instance-url", "https://login.salesforce.com", "--alias", alias], {
                timeoutMs: LOGIN_WEB_TIMEOUT_MS,
            })
            .catch(() => null);
        if (r === null || r.code !== 0) throw new Error("Salesforce へのログインに失敗しました。");
        const url = await getSfdxAuthUrl(ctx, alias); // 値は、画面・ログに出さない
        const orgId = await orgIdOf(ctx, alias);
        if (url === null)
            throw new Error("認証 URL を取得できませんでした（ログインに失敗したか、Sandbox の組織です）。");
        if (orgId === null) throw new Error("組織の ID を取得できませんでした。");
        ctx.log("SUCCESS", `認証 URL を取得しました（${label}組織 ID: ${orgId}）。`);
        return { url, orgId };
    } finally {
        await aliasUnset(ctx, alias);
    }
}

/** 保存してある認証 URL でログインして、組織の ID を返す（エイリアスは、外す。認証そのものは残る）。できなければ null */
export async function idOfUrl(ctx: SessionCtx, url: string, alias: string): Promise<string | null> {
    const file = ctx.makeTempFile();
    try {
        ctx.writeFile(file, url);
        const r = await ctx
            .run("sf", ["org", "login", "sfdx-url", "--sfdx-url-file", file, "--alias", alias], { timeoutMs: 120_000 })
            .catch(() => null);
        if (r === null || r.code !== 0) return null;
        const id = await orgIdOf(ctx, alias);
        await aliasUnset(ctx, alias);
        return id;
    } finally {
        ctx.removeFile(file); // 認証 URL の一時ファイルは、必ず消す（秘密情報を残さない）
    }
}

/** 鍵一式の 1 行（NAME='値'）。値に、単一引用符・改行があれば例外（読み取り側が、引用符の中の置き換えをしないため） */
export function fixtureLine(name: string, value: string): string {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`変数名が不正です: ${name}`);
    if (/['\r\n]/.test(value)) throw new Error(`${name} の値に、使えない文字（単一引用符・改行）が含まれています。`);
    return `${name}='${value}'`;
}

/** 鍵一式のファイルに、1 行を追加する（同じ変数名の行があれば、置き換える） */
export function putFixture(ctx: BootstrapCtx, file: string, name: string, value: string): void {
    const line = fixtureLine(name, value);
    const current = ctx.readFile(file) ?? "";
    const kept = current
        .split("\n")
        .map((l) => l.replace(/\r$/, ""))
        .filter((l) => l !== "" && !new RegExp(`^(?:export\\s+)?${name}=`).test(l));
    ctx.writeSecureFile(file, `${[...kept, line].join("\n")}\n`);
}

/**
 * staging・develop の組織を追加する（既存の鍵一式に）。3 つの組織が、別々の組織であることを確認する。
 * 比較の対象: main の組織・すでに登録済みの staging・develop の組織（保存してある認証 URL でログインして、ID を取得する）・今回、追加する組織。
 * 重複があれば、鍵一式を更新せずに、例外。戻り値: 追加したもの（staging・develop）の数
 */
export async function addOrgs(
    ctx: BootstrapCtx,
    file: string,
    env: Record<string, string | undefined>,
): Promise<number> {
    ctx.log("INFO", "既存の鍵一式に、staging・develop 用のテスト用組織を追加します。");
    ctx.log(
        "INFO",
        "  3 つの組織（main・staging・develop）は、別々の組織にしてください（同じ組織を、複数の段階に使わない）。",
    );
    const idMain = await idOfUrl(ctx, env.E2E_SFDX_AUTH_URL ?? "", "sf-tools-e2e-bootstrap-main");
    if (idMain === null) throw new Error("main の組織へのログイン、または、組織の ID の取得に失敗しました。");
    ctx.log("INFO", `  main の組織 ID: ${idMain}`);
    let idStg: string | null = null;
    let idDev: string | null = null;
    if ((env.E2E_SFDX_AUTH_URL_STG ?? "") !== "") {
        idStg = await idOfUrl(ctx, env.E2E_SFDX_AUTH_URL_STG as string, "sf-tools-e2e-bootstrap-stg0");
        if (idStg === null)
            throw new Error("登録済みの staging の組織へのログイン、または、組織の ID の取得に失敗しました。");
        ctx.log("INFO", `  登録済みの staging の組織 ID: ${idStg}`);
        if (idStg === idMain)
            throw new Error("登録済みの staging が、main と同じ組織です。鍵一式を、確認してください。");
    }
    if ((env.E2E_SFDX_AUTH_URL_DEV ?? "") !== "") {
        idDev = await idOfUrl(ctx, env.E2E_SFDX_AUTH_URL_DEV as string, "sf-tools-e2e-bootstrap-dev0");
        if (idDev === null)
            throw new Error("登録済みの develop の組織へのログイン、または、組織の ID の取得に失敗しました。");
        ctx.log("INFO", `  登録済みの develop の組織 ID: ${idDev}`);
        if (idDev === idMain || idDev === idStg)
            throw new Error("登録済みの develop が、ほかの段階と同じ組織です。鍵一式を、確認してください。");
    }

    // 保存は、すべての確認が済んでから、まとめて行う（途中で中断したときに、一部だけが保存されないように）
    let newStg: string | null = null;
    let newDev: string | null = null;
    if (await ctx.askYn("staging 用の組織を追加しますか？（2 層・3 層の通し検証に必要。登録済みなら、置き換えます）")) {
        const b = await loginViaBrowser(ctx, "sf-tools-e2e-bootstrap-stg", "staging 用の");
        if (b.orgId === idMain || (idDev !== null && b.orgId === idDev))
            throw new Error("ほかの段階（main・develop）と同じ組織です。別の組織でログインしてください。");
        idStg = b.orgId;
        newStg = b.url;
    }
    if (await ctx.askYn("develop 用の組織を追加しますか？（3 層の通し検証に必要。登録済みなら、置き換えます）")) {
        const b = await loginViaBrowser(ctx, "sf-tools-e2e-bootstrap-dev", "develop 用の");
        if (b.orgId === idMain || (idStg !== null && b.orgId === idStg))
            throw new Error("ほかの段階（main・staging）と同じ組織です。別の組織でログインしてください。");
        idDev = b.orgId;
        newDev = b.url;
    }
    if (newStg !== null) putFixture(ctx, file, "E2E_SFDX_AUTH_URL_STG", newStg);
    if (newDev !== null) putFixture(ctx, file, "E2E_SFDX_AUTH_URL_DEV", newDev);
    if (newStg === null && newDev === null) ctx.log("WARNING", "何も追加しませんでした。");
    return (newStg === null ? 0 : 1) + (newDev === null ? 0 : 1);
}

/**
 * 登録済みの組織（main・staging・develop）の認証 URL が、いまも有効かを確認し、無効なものだけを、取り直す。
 * 有効かどうかは、保存してある認証 URL で、実際にログインして確認する。無効なものは、確認のうえ、ブラウザでログインし直す。
 * 取り直した組織が、ほかの段階と同じ組織なら、例外（鍵一式を更新しない）。保存は、すべての確認が済んでから、まとめて行う。
 * 戻り値: true = すべて有効（または、取り直した） / false = 取り直さなかった（無効なまま）組織がある
 */
export async function refreshOrgs(
    ctx: BootstrapCtx,
    file: string,
    env: Record<string, string | undefined>,
): Promise<boolean> {
    const known: { tier: string; id: string }[] = [];
    const invalid: TierDef[] = [];
    const renewed: { def: TierDef; url: string }[] = [];
    let skipped = false;
    ctx.log("INFO", "登録済みのテスト用組織の認証 URL が、いまも有効かを確認します。");
    for (const def of TIER_DEFS) {
        const url = env[def.variable] ?? "";
        if (url === "") {
            ctx.log("INFO", `  ${def.tier}: 未登録です（追加するときは、bootstrap.ts --add-orgs）。`);
            continue;
        }
        const id = await idOfUrl(ctx, url, `sf-tools-e2e-bootstrap-chk-${def.tier}`);
        if (id === null) {
            invalid.push(def);
            ctx.log(
                "WARNING",
                `  ${def.tier}: 無効です（リフレッシュトークンが、失効した可能性があります。ログインし直しが必要です）。`,
            );
            continue;
        }
        const dup = known.find((k) => k.id === id);
        if (dup !== undefined)
            throw new Error(`登録済みの ${def.tier} が、${dup.tier} と同じ組織です。鍵一式を、確認してください。`);
        known.push({ tier: def.tier, id });
        ctx.log("SUCCESS", `  ${def.tier}: 有効です（組織 ID: ${id}）。`);
    }
    if (invalid.length === 0) {
        ctx.log("SUCCESS", "登録済みの認証 URL は、すべて有効です。変更はありません。");
        return true;
    }
    for (const def of invalid) {
        if (
            !(await ctx.askYn(
                `${def.tier} の組織に、ブラウザでログインし直して、認証 URL を取り直しますか？（元と同じテスト用組織・同じユーザーでログインしてください）`,
            ))
        ) {
            ctx.log("WARNING", `  ${def.tier}: 取り直しませんでした（無効なままです）。`);
            skipped = true;
            continue;
        }
        const b = await loginViaBrowser(ctx, `sf-tools-e2e-bootstrap-${def.tier}`, `${def.tier} 用の`);
        const dup = known.find((k) => k.id === b.orgId);
        if (dup !== undefined)
            throw new Error(
                `ログインした組織が、${dup.tier} と同じ組織です。別の組織でログインしてください（鍵一式は、更新していません）。`,
            );
        known.push({ tier: def.tier, id: b.orgId });
        renewed.push({ def, url: b.url });
    }
    // 保存は、すべての確認が済んでから、まとめて行う
    for (const r of renewed) {
        putFixture(ctx, file, r.def.variable, r.url);
        ctx.log("SUCCESS", `  ${r.def.tier}: 認証 URL を、取り直して、保存しました。`);
    }
    return !skipped;
}

/**
 * 鍵一式の Classic PAT（E2E_PAT_TOKEN）だけを、取り替える。新しい Token は、画面に出さずに入力し、GitHub に問い合わせて、
 * ① 使える（ログインできる）② E2E_GH_USER のものである ③ Classic（権限の一覧が返る）で、repo・workflow を含む、を確かめてから保存する。
 * 確かめられなければ、保存せずに例外（Token の値は、メッセージに出さない）。戻り値: 保存した Token の持ち主
 */
export async function refreshPat(
    ctx: BootstrapCtx,
    file: string,
    env: Record<string, string | undefined>,
): Promise<string> {
    const user = env.E2E_GH_USER ?? "";
    ctx.log(
        "INFO",
        `鍵一式の Classic PAT を取り替えます（${user} のアカウントで、repo・workflow の権限を付けて作ったもの）。`,
    );
    ctx.log(
        "INFO",
        "  作成ページ: https://github.com/settings/tokens/new?description=sf-tools-e2e&scopes=repo,workflow&default_expires_at=none",
    );
    const token = await ctx.readSecret("  新しい Classic PAT（* で表示されます・q で中断）：");
    const gh = async (args: string[]): Promise<string | null> => {
        const r = await ctx.run("gh", args, { timeoutMs: 60_000, env: { GH_TOKEN: token } }).catch(() => null);
        return r !== null && r.code === 0 ? r.stdout.replace(/\r/g, "") : null;
    };
    const login = (await gh(["api", "user", "--jq", ".login"]))?.trim() ?? "";
    if (login === "")
        throw new Error("この Token は使えません（失効している・途中で切れているなど）。保存しませんでした。");
    if (login !== user)
        throw new Error(`この Token は ${login} のものです（E2E_GH_USER は ${user}）。保存しませんでした。`);
    const head = (await gh(["api", "user", "--include"])) ?? "";
    const scopes = (head.split("\n").find((l) => /^x-oauth-scopes:/i.test(l)) ?? "")
        .replace(/^[^:]*:\s*/, "")
        .replace(/\s/g, "");
    if (scopes === "")
        throw new Error("この Token は Classic ではありません（権限の一覧が返りません）。保存しませんでした。");
    const have = scopes.split(",");
    for (const need of ["repo", "workflow"])
        if (!have.includes(need)) throw new Error(`この Token には ${need} の権限がありません。保存しませんでした。`);
    putFixture(ctx, file, "E2E_PAT_TOKEN", token);
    ctx.log("SUCCESS", `Classic PAT を取り替えて、保存しました（${login}）。`);
    return login;
}

/** 最初の登録: 入力 → ブラウザでログイン → 保存。ファイルがすでにあれば、上書きの確認（N なら例外） */
export async function createFixture(ctx: BootstrapCtx, file: string): Promise<void> {
    if (ctx.exists(file)) {
        ctx.log("WARNING", `既に存在します: ${file}`);
        if (!(await ctx.askYn("上書きしますか？"))) throw new Error("中断しました。");
    }
    const owner = await ctx.readText("  テスト用リポジトリのオーナー（組織名。例: tamashimon-org）（q で中断）：");
    const loginR = await ctx.run("gh", ["api", "user", "--jq", ".login"], { timeoutMs: 60_000 }).catch(() => null);
    let ghUser = loginR !== null && loginR.code === 0 ? loginR.stdout.trim() : "";
    if (ghUser === "" || !(await ctx.askYn(`gh のログインユーザー「${ghUser}」で e2e を実行しますか？`)))
        ghUser = await ctx.readText("  e2e を実行する gh ユーザー名（q で中断）：");
    const homeRoot = await ctx.readText(
        "  作業フォルダの root（この下に {オーナー}/{プロジェクト} を作ります。例: /c/home）（q で中断）：",
    );
    if (!homeRoot.endsWith("/home"))
        throw new Error(`作業フォルダの root は、/home で終わる必要があります: ${homeRoot}`);
    const pat = await ctx.readSecret("  Classic PAT（repo・workflow）（* で表示されます・q で中断）：");
    const slack = await ctx.readSecret("  Slack の Bot Token（* で表示されます・q で中断）：");
    let channel = "";
    for (;;) {
        channel = await ctx.readText("  通知先の共有チャンネルの ID（C または G で始まる。q で中断）：");
        if (/^[CG][A-Z0-9]{8,}$/.test(channel)) break;
        ctx.log("WARNING", `「${channel}」はチャンネル ID の形式ではありません。入力し直してください。`);
    }
    const b = await loginViaBrowser(ctx, "sf-tools-e2e-bootstrap", "");
    // 値の確認（使えない文字）は、書き込みの前に、まとめて済ませる
    const lines = [
        "# e2e テストの鍵一式（bootstrap.ts が作成）。リポジトリに入れないこと。",
        fixtureLine("E2E_OWNER", owner),
        fixtureLine("E2E_GH_USER", ghUser),
        fixtureLine("E2E_HOME_ROOT", homeRoot),
        fixtureLine("E2E_PAT_TOKEN", pat),
        fixtureLine("E2E_SLACK_BOT_TOKEN", slack),
        fixtureLine("E2E_SLACK_CHANNEL_ID", channel),
        fixtureLine("E2E_SFDX_AUTH_URL", b.url),
    ];
    ctx.writeSecureFile(file, `${lines.join("\n")}\n`);
    ctx.log("SUCCESS", `保存しました: ${file}`);
}

// ------------------------------------------------------------------------------
// CLI
// ------------------------------------------------------------------------------

const USAGE = "使い方: node tests/e2e/bootstrap.ts [--add-orgs | --refresh-orgs | --refresh-pat]";

/** 入力を、q（中断）を例外にして返す */
const abortIfQuit = (v: string | null): string => {
    if (v === null || v === "\u0003" || /^[qQ]$/.test(v.trim())) throw new Error("中断しました。");
    return v.trim();
};

export async function main(argv: readonly string[]): Promise<number> {
    const err = (s: string): void => console.error(s);
    let addOrgsFlag = false;
    let refreshFlag = false;
    let patFlag = false;
    for (const a of argv) {
        if (a === "-h" || a === "--help") {
            console.log(USAGE);
            return 0;
        }
        if (a === "--add-orgs") addOrgsFlag = true;
        else if (a === "--refresh-orgs") refreshFlag = true;
        else if (a === "--refresh-pat") patFlag = true;
        else {
            err(`[ERROR] 不明なオプションです: ${a}`);
            return 1;
        }
    }
    if ([addOrgsFlag, refreshFlag, patFlag].filter(Boolean).length > 1) {
        err("[ERROR] --add-orgs・--refresh-orgs・--refresh-pat は、同時に指定できません。");
        return 1;
    }

    const box = realToolbox();
    const file = fixturePath(process.env);
    const base = realCleanupCtx(box, { ...process.env }, false);
    const ctx: BootstrapCtx = {
        ...base,
        askYn: async (q) => {
            const k = abortIfQuit(await box.input.readKey(`${q} [y/N/q] `));
            return /^[yY]$/.test(k);
        },
        readText: async (p) => abortIfQuit(await box.input.readLine(p)),
        readSecret: async (p) => {
            const v = await box.input.readSecret(p);
            if (v === "no-tty")
                throw new Error("Token は、端末で入力してください（表示を止められないため、受け付けません）。");
            return abortIfQuit(v);
        },
        writeSecureFile: (path, text) => {
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
            writeFileSync(path, text, { encoding: "utf8", mode: 0o600 });
            try {
                chmodSync(path, 0o600); // 既存のファイルの権限も、本人のみに（Windows は効かない）
            } catch {
                // 権限を変えられない環境は、そのまま
            }
        },
    };

    const loadAndCheck = (): { env: Record<string, string | undefined>; error: string | null } => {
        let mode: string | null = null;
        if (process.platform !== "win32") {
            try {
                mode = (statSync(file).mode & 0o777).toString(8);
            } catch {
                mode = null;
            }
        }
        return loadFixtureEnv(box, process.env, file, mode);
    };

    try {
        const sf = await box.run("sf", ["--version"], { timeoutMs: 60_000 }).catch(() => null);
        if (sf === null || sf.code !== 0)
            throw new Error(
                "sf の終了コードが 0 ではないため、処理を中断しました（npm 版の Salesforce CLI が前提です）。",
            );

        if (addOrgsFlag || refreshFlag || patFlag) {
            if (!ctx.exists(file))
                throw new Error(`鍵一式のファイルが見つかりません（先に、bootstrap.ts を実行してください）: ${file}`);
            const loaded = loadAndCheck();
            if (loaded.error !== null) throw new Error(loaded.error);
            let ok = true;
            if (patFlag) await refreshPat(ctx, file, loaded.env);
            else if (addOrgsFlag) await addOrgs(ctx, file, loaded.env);
            else ok = await refreshOrgs(ctx, file, loaded.env);
            const again = loadAndCheck(); // 保存した内容の形式を、確認する
            if (again.error !== null) throw new Error(again.error);
            if (!ok) {
                err(
                    "[WARNING] 無効なまま残っている組織があります。e2e を実行する前に、もう一度、bootstrap.ts --refresh-orgs を実行してください。",
                );
                return 1;
            }
            err(addOrgsFlag || patFlag ? `[SUCCESS] 保存しました: ${file}` : `[SUCCESS] 鍵一式を確認しました: ${file}`);
            return 0;
        }

        await createFixture(ctx, file);
        const loaded = loadAndCheck();
        if (loaded.error !== null) throw new Error(loaded.error);
        const guard = await passGuard(box, loaded.env);
        if (!guard.ok) throw new Error(guard.reason);
        err("[SUCCESS] 鍵一式の読み込みとガードの確認が完了しました。e2e を実行できます。");
        return 0;
    } catch (e) {
        err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
        return 1;
    }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).then(
        (c) => process.exit(c),
        (e) => {
            console.error(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            process.exit(2);
        },
    );
}
