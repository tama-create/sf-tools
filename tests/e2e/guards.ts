// tests/e2e/guards.ts - e2e（実環境の通し検証）の、削除の安全ガードと、名前・秘密の判定。
// 純粋な関数だけ（外のコマンドを動かさない）。削除・作成を行う部品（GitHub・Salesforce に触れるもの）は、ここを通って判定する。
//
// 【削除の安全ガード】
//   1. 対象は、タイムスタンプ付きの決まった名前だけ（他のリポジトリ・アプリは対象外）
//        リポジトリ              : force-e2e-YYYYMMDD-HHMMSS
//        外部クライアントアプリ   : SF_TOOLS_force_e2e_YYYYMMDD_HHMMSS
//        作業フォルダ（プロジェクト）: e2e-YYYYMMDD-HHMMSS
//        一時ファイル・フォルダ（強制終了で残ったもの）: e2e-run.XXXXXX / e2e-eca-del.XXXXXX / e2e-sfdx-url.XXXXXX
//   2. オーナーは、鍵一式のファイルで明示した E2E_OWNER だけ。gh のログインユーザーも E2E_GH_USER と一致が必須
//   3. GitHub Actions 上では、専用のワークフロー（tama-create/sf-tools の .github/workflows/e2e.yml が、development または main のブランチ上で、
//      手動（workflow_dispatch）か定期（schedule）で動くもの。E2E_ALLOW_ACTIONS=1 が必要）以外からは動かない
//   上の 1・2 は、Actions 上でも同じ。**この安全ガードを緩めないこと**（CLAUDE.md 2.4）
import { maskSecrets } from "../../src/core/shared/mask.ts";

const TIME = "[0-9]{8}-[0-9]{6}";
const TIME_UNDERSCORE = "[0-9]{8}_[0-9]{6}";

/** テスト用リポジトリの名前か（force-e2e-YYYYMMDD-HHMMSS） */
export const isTargetRepo = (name: string): boolean => new RegExp(`^force-e2e-${TIME}$`).test(name);
/** テスト用の外部クライアントアプリの名前か（SF_TOOLS_force_e2e_YYYYMMDD_HHMMSS） */
export const isTargetEca = (name: string): boolean => new RegExp(`^SF_TOOLS_force_e2e_${TIME_UNDERSCORE}$`).test(name);
/** テスト用の作業フォルダ（プロジェクト）の名前か（e2e-YYYYMMDD-HHMMSS） */
export const isTargetProject = (name: string): boolean => new RegExp(`^e2e-${TIME}$`).test(name);
/** テスト用リポジトリの JWT の鍵のフォルダの名前か（force-e2e-YYYYMMDD-HHMMSS） */
export const isTargetJwtDir = (name: string): boolean => new RegExp(`^force-e2e-${TIME}$`).test(name);
/** 一時ファイル・フォルダ（mktemp が作る 6 文字の英数字つき）の名前か */
export const isTargetTmp = (name: string): boolean => /^e2e-(run|eca-del|sfdx-url)\.[A-Za-z0-9]{6}$/.test(name);
/** テスト用の Apex クラスの名前か（SfToolsE2eHello・SfToolsE2eHelloTest） */
export const isTargetApex = (name: string): boolean => /^SfToolsE2eHello(Test)?$/.test(name);
/** pull の確認で組織に作る Visualforce ページの名前か（SftE2ePull + 時刻 6 桁） */
export const isTargetPage = (name: string): boolean => /^SftE2ePull[0-9]{6}$/.test(name);

/** 新しいテスト用のプロジェクト名（これが作業フォルダ名になり、リポジトリは force-<名前> になる）。時刻は、ローカルの日時 */
export function newProjectName(now: Date): string {
    const p = (n: number, w = 2) => String(n).padStart(w, "0");
    return `e2e-${p(now.getFullYear(), 4)}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

/**
 * 認証 URL の形式か（force://<クライアント ID>:<シークレット（空でもよい）>:<リフレッシュトークン>@<ホスト>）。
 * 新しい sf は、認証 URL の代わりに「[REDACTED] Use 'sf org auth show-sfdx-auth-url' to view」という文章を返すため、
 * その文章を認証 URL として保存・使用しないように、形式で確認する
 */
export const isValidSfdxUrl = (url: string): boolean => /^force:\/\/[^:@\s]+:[^:@\s]*:[^@\s]+@[^@\s]+$/.test(url);

export type Env = Readonly<Record<string, string | undefined>>;

/** GitHub Actions 上で、e2e を動かしてよいか（専用のワークフローの、手動・定期の実行だけ） */
export function actionsAllowed(env: Env): boolean {
    if (env.E2E_ALLOW_ACTIONS !== "1") return false;
    if (
        !/^tama-create\/sf-tools\/\.github\/workflows\/e2e\.yml@refs\/heads\/(development|main)$/.test(
            env.GITHUB_WORKFLOW_REF ?? "",
        )
    )
        return false;
    return env.GITHUB_EVENT_NAME === "workflow_dispatch" || env.GITHUB_EVENT_NAME === "schedule";
}

/** 鍵一式のうち、必須の名前（main の組織の認証 URL を含む） */
export const FIXTURE_REQUIRED = [
    "E2E_OWNER",
    "E2E_GH_USER",
    "E2E_HOME_ROOT",
    "E2E_PAT_TOKEN",
    "E2E_SLACK_BOT_TOKEN",
    "E2E_SLACK_CHANNEL_ID",
    "E2E_SFDX_AUTH_URL",
] as const;

/** 鍵一式（環境変数の形）を確かめる。誤りがあれば、その文。なければ null（staging・develop の認証 URL は、任意。あれば形式を確かめる） */
export function checkFixture(env: Env, file: string): string | null {
    for (const v of FIXTURE_REQUIRED) if ((env[v] ?? "") === "") return `${v} が未設定です（${file}）。`;
    if (!isValidSfdxUrl(env.E2E_SFDX_AUTH_URL as string))
        return `E2E_SFDX_AUTH_URL が認証 URL の形式ではありません（${file}）。`;
    for (const v of ["E2E_SFDX_AUTH_URL_STG", "E2E_SFDX_AUTH_URL_DEV"] as const) {
        const url = env[v] ?? "";
        if (url !== "" && !isValidSfdxUrl(url)) return `${v} が認証 URL の形式ではありません（${file}）。`;
    }
    return null;
}

/**
 * 実行前のガード。誤りがあれば、止める理由の文。通れば null。
 * ghLogin は、`gh api user --jq .login` の結果（取得できなければ null）。呼び出し側が、通ったあとに GITHUB_ACTIONS・CI を環境から外す
 * （クライアント PC と同じ動きを確かめる e2e では、Actions 用の分岐に入らないようにするため）
 */
export function guardEnv(env: Env, ghLogin: string | null): string | null {
    if (env.GITHUB_ACTIONS === "true" && !actionsAllowed(env))
        return "GitHub Actions 上では、専用のワークフロー（e2e.yml）以外から、e2e を実行できません。";
    if (!/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(env.E2E_OWNER ?? ""))
        return `E2E_OWNER が不正です: ${env.E2E_OWNER ?? ""}`;
    if (ghLogin === null) return "gh のログインユーザーを取得できません。";
    if (ghLogin !== (env.E2E_GH_USER ?? ""))
        return `gh のログインユーザー（${ghLogin}）が E2E_GH_USER（${env.E2E_GH_USER ?? ""}）と一致しません。`;
    return null;
}

/**
 * 1 行の文字列から、秘密情報を伏せる（表示・ログに出す前に、必ず通す）。
 * 鍵一式の値（完全一致）→ 認証 URL の形式（リフレッシュトークン）→ Token らしい文字列（src/core/shared/mask.ts）
 */
export function maskLine(line: string, env: Env): string {
    let out = line;
    for (const v of [
        "E2E_PAT_TOKEN",
        "E2E_SLACK_BOT_TOKEN",
        "E2E_SFDX_AUTH_URL",
        "E2E_SFDX_AUTH_URL_STG",
        "E2E_SFDX_AUTH_URL_DEV",
    ]) {
        const value = env[v] ?? "";
        if (value !== "") out = out.split(value).join("***");
    }
    out = out.replace(/(force:\/\/[^:@ ]*:[^:@ ]*:)[^@ ]*@/g, "$1***masked***@");
    return maskSecrets(out);
}

// ------------------------------------------------------------------------------
// 鍵一式のファイルの読み取り・段階（main / staging / develop）ごとのテスト用組織
// ------------------------------------------------------------------------------

/** 削除・一覧用にログインするときの一時エイリアス（main）。staging は -stg・develop は -dev を付ける */
export const E2E_ADMIN_ALIAS = "sf-tools-e2e-admin";

export type Tier = "main" | "staging" | "develop";
const TIERS: readonly string[] = ["main", "staging", "develop"];
export const isTier = (name: string): name is Tier => TIERS.includes(name);

/**
 * 鍵一式のファイル（KEY=VALUE の行。# 以降はコメント。値は '…' か "…" で囲んでもよい）を、読む。
 * シェルの source と違い、コマンドは実行しない（読み取りだけ）。行の形が違うものは、読み飛ばす
 */
export function parseFixture(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "").trim();
        if (line === "" || line.startsWith("#")) continue;
        const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
        if (m === null) continue;
        let value = (m[2] as string).trim();
        const quoted = /^(["'])(.*?)\1/.exec(value);
        // 囲んだ値は、閉じる引用符までを値にする（あとのコメントは捨てる）。囲んでいない値は、空白＋# からをコメントとして捨てる
        value = quoted !== null ? (quoted[2] as string) : value.replace(/\s+#.*$/, "");
        out[m[1] as string] = value;
    }
    return out;
}

/** 段階の認証 URL（なければ空）。不明な段階は null */
export function tierUrl(env: Env, tier: string): string | null {
    switch (tier) {
        case "main":
            return env.E2E_SFDX_AUTH_URL ?? "";
        case "staging":
            return env.E2E_SFDX_AUTH_URL_STG ?? "";
        case "develop":
            return env.E2E_SFDX_AUTH_URL_DEV ?? "";
        default:
            return null;
    }
}

/** 段階の、管理用ログインのエイリアス。不明な段階は null */
export function tierAlias(tier: string): string | null {
    switch (tier) {
        case "main":
            return E2E_ADMIN_ALIAS;
        case "staging":
            return `${E2E_ADMIN_ALIAS}-stg`;
        case "develop":
            return `${E2E_ADMIN_ALIAS}-dev`;
        default:
            return null;
    }
}

/** その段階のテスト用組織が、鍵一式にあるか */
export const tierAvailable = (env: Env, tier: string): boolean => (tierUrl(env, tier) ?? "") !== "";

/** 通し検証で使う段階の一覧（develop → staging → main の順）。層数は 1（main）・2（+ staging）・3（+ develop）。それ以外は null */
export function layoutTiers(layers: number): Tier[] | null {
    switch (layers) {
        case 1:
            return ["main"];
        case 2:
            return ["staging", "main"];
        case 3:
            return ["develop", "staging", "main"];
        default:
            return null;
    }
}

/** 組織の ID の形式か（00D + 12〜15 文字）。取得できたものがこの形でなければ、取得できなかったものとして扱う */
export const isOrgId = (id: string): boolean => /^00D[A-Za-z0-9]{12,15}$/.test(id);

/**
 * 鍵一式の場所の指定を、いま動いている OS の道具が読める形にする。鍵一式は、Git Bash の形（/c/home）で書かれていることがあり、
 * Windows の Node は、そのままでは読めない。Windows だけ、/c/... を C:/... にする。それ以外・すでに C:/ の形のものは、そのまま
 */
export function nativePath(p: string, platform: string = process.platform): string {
    if (platform !== "win32") return p;
    const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
    return m === null ? p : `${(m[1] as string).toUpperCase()}:${m[2] ?? "/"}`;
}
