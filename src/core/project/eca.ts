/**
 * 外部クライアントアプリ（ECA）を自動で作り、JWT の認証情報を GitHub に登録する。sft project の reconnect・add-tier・create（create-connect.ts の Phase 10）が使う。
 * 流れ（registerJwtSecretEca）:
 *   1. ログイン先の URL を選ぶ（login-url.ts。SF_INIT_LOGIN_URL_<接尾辞> があれば聞かない）
 *   2. 一時エイリアス sf-tools-<接尾辞> を外してから、sf org login web（ブラウザ。失敗・時間切れは止める）
 *   3. ユーザー名 → 組織の種類（本番と、種類を判定できない組織は main にしかつながない。アプリを作る前に確かめる）→ プロファイル名
 *   4. メタデータ（5 ファイルと sfdx-project.json）を一時フォルダに作り、sf project deploy start でアプリを作る
 *      deploy の前に、アプリ名（作る・上書きする）・組織・ユーザー・段階・リポジトリを表示して確認する（いいえは 1 で止める。
 *      組織に、別のリポジトリ用のアプリ（SF_TOOLS_ で始まる、別の名前）があれば、警告も出す。止めない。一覧を読めないときは出さない。
 *      AI 操作は、この前の入口で拒否される）
 *   5. sf project retrieve start でコンシューマー鍵を取る（値は画面・ログに出さない）。一時フォルダを消し、一時エイリアスを外す
 *      （3〜5 の失敗でも、一時エイリアスと一時フォルダは、外して・消してから止める）
 *   6. JWT の接続テスト（一時的なホームの中。反映待ちのため SF_INIT_JWT_RETRIES 回（既定 20）・SF_INIT_JWT_INTERVAL 秒（既定 30）ごと）。
 *      最後まで失敗したら、テストを飛ばして登録だけするかを聞く（いいえは止める。アプリは組織に残る）
 *   7. SF_CONSUMER_KEY_<接尾辞>（Secret。標準入力で渡す）・SF_USERNAME_<接尾辞>・SF_INSTANCE_URL_<接尾辞>（Variable）を、この順に登録し、
 *      組織の情報（SF_ORG_ID・NAME・KIND・CHECKED。読めたときだけ）を保存する
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { type OrgInfo, orgKind, parseOrgInfo } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { chooseLoginUrl, type LoginUrlPrompts } from "./login-url.ts";
import { orgKindLabel } from "./project-status.ts";
import { orgGuardProblem } from "./update-secret.ts";

/** ECA の作成が使う部品（ログイン先の質問・一時フォルダなど） */
export type EcaDeps = {
    prompts: LoginUrlPrompts;
    makeTempDir: () => string;
    removeDir: (path: string) => void;
    platform: string;
    /** 今の日時（YYYY-MM-DD HH:MM） */
    nowText: () => string;
};

/** ECA を作る対象 1 つ（リポジトリ・Secret の接尾辞・段階・表示名・接続テストのエイリアス・鍵と証明書） */
export type EcaTarget = {
    /** owner/repo */
    repo: string;
    suffix: "PROD" | "STG" | "DEV";
    tier: "main" | "staging" | "develop";
    label: string;
    /** JWT の接続テストで使うエイリアス（一時的なホームの中だけ） */
    alias: string;
    keyFile: string;
    certFile: string;
};

/** ECA の作成を、決めた終了コードで止めるための例外 */
export class EcaStop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

/** sft project create が作るアプリの名前（SF_TOOLS_ + リポジトリ名の英数字以外を _ に） */
export const ecaName = (repoName: string): string => `SF_TOOLS_${repoName.replace(/[^A-Za-z0-9]/g, "_")}`;

const xmlEscape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** ECA のメタデータ（作業フォルダからの相対パスと本文）。certPem は PEM（BEGIN・END の行は除いて入れる） */
export function ecaMetadata(
    app: string,
    email: string,
    profile: string,
    certPem: string,
): { path: string; text: string }[] {
    const cert = certPem
        .replace(/\r/g, "")
        .split("\n")
        .filter((l) => !l.includes("-----"))
        .join("\n")
        .replace(/\n+$/, "");
    const b = "force-app/main/default";
    const x = (...l: string[]) => `${['<?xml version="1.0" encoding="UTF-8"?>', ...l].join("\n")}\n`;
    return [
        {
            path: "sfdx-project.json",
            text: '{"packageDirectories":[{"path":"force-app","default":true}],"namespace":"","sourceApiVersion":"64.0"}\n',
        },
        {
            path: `${b}/externalClientApps/${app}.eca-meta.xml`,
            text: x(
                '<ExternalClientApplication xmlns="http://soap.sforce.com/2006/04/metadata">',
                `    <contactEmail>${xmlEscape(email)}</contactEmail>`,
                "    <distributionState>Local</distributionState>",
                "    <isProtected>false</isProtected>",
                `    <label>${app}</label>`,
                "</ExternalClientApplication>",
            ),
        },
        {
            path: `${b}/extlClntAppGlobalOauthSets/${app}_glbloauth.ecaGlblOauth-meta.xml`,
            text: x(
                '<ExtlClntAppGlobalOauthSettings xmlns="http://soap.sforce.com/2006/04/metadata">',
                "    <callbackUrl>https://login.salesforce.com/services/oauth2/callback</callbackUrl>",
                `    <certificate>${cert}</certificate>`,
                `    <externalClientApplication>${app}</externalClientApplication>`,
                "    <isClientCredentialsFlowEnabled>false</isClientCredentialsFlowEnabled>",
                "    <isCodeCredFlowEnabled>false</isCodeCredFlowEnabled>",
                "    <isCodeCredPostOnly>false</isCodeCredPostOnly>",
                "    <isConsumerSecretOptional>true</isConsumerSecretOptional>",
                "    <isDeviceFlowEnabled>false</isDeviceFlowEnabled>",
                "    <isIntrospectAllTokens>false</isIntrospectAllTokens>",
                "    <isNamedUserJwtEnabled>false</isNamedUserJwtEnabled>",
                "    <isPkceRequired>true</isPkceRequired>",
                "    <isRefreshTokenRotationEnabled>true</isRefreshTokenRotationEnabled>",
                "    <isSecretRequiredForRefreshToken>false</isSecretRequiredForRefreshToken>",
                "    <isSecretRequiredForTokenExchange>true</isSecretRequiredForTokenExchange>",
                "    <isTokenExchangeEnabled>false</isTokenExchangeEnabled>",
                `    <label>${app}_glbloauth</label>`,
                "    <shouldRotateConsumerKey>false</shouldRotateConsumerKey>",
                "    <shouldRotateConsumerSecret>false</shouldRotateConsumerSecret>",
                "</ExtlClntAppGlobalOauthSettings>",
            ),
        },
        {
            path: `${b}/extlClntAppOauthSettings/${app}_oauth.ecaOauth-meta.xml`,
            text: x(
                '<ExtlClntAppOauthSettings xmlns="http://soap.sforce.com/2006/04/metadata">',
                "    <commaSeparatedOauthScopes>Full, RefreshToken</commaSeparatedOauthScopes>",
                `    <externalClientApplication>${app}</externalClientApplication>`,
                "    <isFirstPartyAppEnabled>false</isFirstPartyAppEnabled>",
                `    <label>${app}_oauth</label>`,
                "</ExtlClntAppOauthSettings>",
            ),
        },
        {
            path: `${b}/extlClntAppOauthPolicies/${app}_oauthPlcy.ecaOauthPlcy-meta.xml`,
            text: x(
                '<ExtlClntAppOauthConfigurablePolicies xmlns="http://soap.sforce.com/2006/04/metadata">',
                `    <commaSeparatedProfile>${xmlEscape(profile)}</commaSeparatedProfile>`,
                `    <externalClientApplication>${app}</externalClientApplication>`,
                "    <ipRelaxationPolicyType>Enforce</ipRelaxationPolicyType>",
                "    <isClientCredentialsFlowEnabled>false</isClientCredentialsFlowEnabled>",
                "    <isGuestCodeCredFlowEnabled>false</isGuestCodeCredFlowEnabled>",
                "    <isTokenExchangeFlowEnabled>false</isTokenExchangeFlowEnabled>",
                `    <label>${app}_oauthPlcy</label>`,
                "    <permittedUsersPolicyType>AdminApprovedPreAuthorized</permittedUsersPolicyType>",
                "    <refreshTokenPolicyType>SpecificInactivity</refreshTokenPolicyType>",
                "    <refreshTokenValidityPeriod>30</refreshTokenValidityPeriod>",
                "    <refreshTokenValidityUnit>Days</refreshTokenValidityUnit>",
                "    <requiredSessionLevel>STANDARD</requiredSessionLevel>",
                "</ExtlClntAppOauthConfigurablePolicies>",
            ),
        },
        {
            path: `${b}/extlClntAppPolicies/${app}_plcy.ecaPlcy-meta.xml`,
            text: x(
                '<ExtlClntAppConfigurablePolicies xmlns="http://soap.sforce.com/2006/04/metadata">',
                `    <externalClientApplication>${app}</externalClientApplication>`,
                "    <isEnabled>true</isEnabled>",
                "    <isOauthPluginEnabled>true</isOauthPluginEnabled>",
                `    <label>${app}_plcy</label>`,
                "    <startPage>None</startPage>",
                "</ExtlClntAppConfigurablePolicies>",
            ),
        },
    ];
}

function jsonPath(text: string, path: (string | number)[]): string {
    try {
        let v: unknown = JSON.parse(text);
        for (const k of path) v = (v as Record<string | number, unknown> | null)?.[k];
        return typeof v === "string" ? v : "";
    } catch {
        return "";
    }
}

const envInt = (box: Toolbox, name: string, def: number, min: number) => {
    const v = box.env(name) ?? "";
    return /^[0-9]+$/.test(v) && Number(v) >= min ? Number(v) : def;
};

/** 組織にある、外部クライアントアプリの名前の一覧。確かめられなければ null */
async function ecaNames(box: Toolbox, org: string): Promise<string[] | null> {
    const r = await box
        .run("sf", [
            "org",
            "list",
            "metadata",
            "--metadata-type",
            "ExternalClientApplication",
            "--target-org",
            org,
            "--json",
        ])
        .catch(() => null);
    if (r === null || r.code !== 0) return null;
    try {
        const result = (JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) as { result?: unknown }).result;
        const list = result === undefined || result === null ? [] : Array.isArray(result) ? result : [result];
        return list.map((x) => String((x as { fullName?: unknown }).fullName ?? ""));
    } catch {
        return null;
    }
}

/** アプリを作り、JWT の認証情報を登録する。戻り値: 読めた組織の情報（読めなければ null）。止めるときは EcaStop */
export async function registerJwtSecretEca(
    box: Toolbox,
    deps: EcaDeps,
    ask: Ask,
    o: EcaTarget,
): Promise<OrgInfo | null> {
    const err = (l: string) => box.output.err(l);
    const tmpAlias = `sf-tools-${o.suffix}`;
    const app = ecaName(o.repo.split("/")[1] ?? o.repo);
    const retries = envInt(box, "SF_INIT_JWT_RETRIES", 20, 1);
    const interval = envInt(box, "SF_INIT_JWT_INTERVAL", 30, 0);
    err(`=== ${o.label}（SF_*_${o.suffix}）の設定（外部クライアントアプリを自動作成） ===`);

    // 1・2. ログイン先とブラウザでのログイン
    const chosen = await chooseLoginUrl(box, deps.prompts, {
        label: o.label,
        tier: o.tier,
        envName: `SF_INIT_LOGIN_URL_${o.suffix}`,
    });
    if ("quit" in chosen) throw new EcaStop(1, "中断しました。");
    if ("error" in chosen) throw new EcaStop(1, chosen.error);
    const url = chosen.url;
    err(`[INFO]   接続 URL: ${url}`);
    err(`[INFO]   ブラウザが開きます。${o.label}に、接続ユーザー（管理者権限）でログインしてください。`);
    err(
        "[WARNING]   ※ ブラウザでのログインは、約 2 分で時間切れになります。ブラウザが開いたら、すぐに、ログインしてください。",
    );
    const unalias = () => box.run("sf", ["alias", "unset", tmpAlias]).catch(() => null);
    await unalias(); // 前回の古い認証が残っていて「ログイン済み」と取り違えないため
    const login = await box
        .run("sf", ["org", "login", "web", "--instance-url", url, "--alias", tmpAlias])
        .catch(() => null);
    if (login === null || login.code !== 0) throw new EcaStop(1, `${o.label}へのログインに失敗しました。`);

    // 3〜5. ここからの失敗は、一時エイリアスを外し・一時フォルダを消してから止める
    let work = "";
    let consumerKey = "";
    let info: OrgInfo | null = null;
    let username = "";
    try {
        const disp = await box.run("sf", ["org", "display", "--target-org", tmpAlias, "--json"]).catch(() => null);
        if (disp === null || disp.code !== 0) throw new EcaStop(1, `${o.label}の接続情報を取得できませんでした。`);
        username = jsonPath(disp.stdout, ["result", "username"]);
        if (username === "") throw new EcaStop(1, `${o.label}の接続ユーザー名を取得できませんでした。`);
        err("[INFO]   ログインに成功しました。");
        err(`[INFO]   接続ユーザー: ${username}`);
        // 組織の種類（アプリを作る前に。本番に誤って作らないため）
        const q = await box
            .run("sf", [
                "data",
                "query",
                "--query",
                "SELECT Id, Name, IsSandbox, OrganizationType, TrialExpirationDate FROM Organization LIMIT 1",
                "--target-org",
                tmpAlias,
                "--json",
            ])
            .catch(() => null);
        info = q !== null && q.code === 0 ? parseOrgInfo(q.stdout) : null;
        if (info === null) err("[WARNING]   組織の種類を、組織から読み取れませんでした（権限・通信など）。");
        const kind = orgKind(info);
        err(
            `[INFO]   ログインした組織: ${info?.name || "（名前を取得できません）"}（${orgKindLabel(kind)}${info ? ` / 組織 ID ${info.id}` : ""}）`,
        );
        const problem = orgGuardProblem(o.tier, o.label, kind);
        if (problem !== null) {
            err(`[ERROR]   ${problem}`);
            throw new EcaStop(
                1,
                `${o.label}（${o.tier}）に、Salesforce の本番組織、または、種類を判定できない組織は、つなげません（本番組織は main のみです）。`,
            );
        }
        if (kind === "unknown")
            err("[WARNING]   組織の種類を判定できませんでした（main のため、このまま続行します）。");
        const prof = await box
            .run("sf", [
                "data",
                "query",
                "--query",
                `SELECT Profile.Name FROM User WHERE Username='${username}'`,
                "--target-org",
                tmpAlias,
                "--json",
            ])
            .catch(() => null);
        const profile =
            prof !== null && prof.code === 0 ? jsonPath(prof.stdout, ["result", "records", 0, "Profile", "Name"]) : "";
        if (profile === "") throw new EcaStop(1, "接続ユーザーのプロファイル名を取得できませんでした。");
        err(`[INFO]   プロファイル: ${profile}`);

        // 4. アプリを作る
        work = deps.makeTempDir();
        let cert = "";
        try {
            cert = box.files.readText(o.certFile);
        } catch {
            throw new EcaStop(1, "外部クライアントアプリのメタデータを生成できませんでした。");
        }
        for (const f of ecaMetadata(app, username, profile, cert)) {
            const dir = f.path.includes("/") ? `${work}/${f.path.slice(0, f.path.lastIndexOf("/"))}` : work;
            box.files.makeDir(dir);
            box.files.writeText(`${work}/${f.path}`, f.text);
        }
        // 反映の前に、どの組織に何をするかを示して確認する（同じ名前のアプリがあれば、上書きになる）
        const names = await ecaNames(box, tmpAlias);
        const action =
            names === null
                ? "作成します（すでにあるかを確かめられません。あれば上書きします）"
                : names.includes(app)
                  ? "上書きします"
                  : "作成します";
        err(`[WARNING]   次の組織に、外部クライアントアプリ（${app}）を${action}。`);
        err(`[WARNING]     組織: ${info?.name || "（名前不明）"}${info ? `（組織 ID ${info.id}）` : ""}`);
        err(`[WARNING]     接続ユーザー: ${username} / 段階: ${o.tier} / 対象のリポジトリ: ${o.repo}`);
        // 同じ組織に 2 つのリポジトリをつなぐと、取り込みの中身が重なり、別々に出したものを気づかず上書きする。止めずに、確認の直前で知らせる
        const others = (names ?? []).filter((n) => n.startsWith("SF_TOOLS_") && n !== app);
        if (others.length > 0) {
            err(`[WARNING]   この組織には、別のリポジトリをつないだ跡があります: ${others.join("・")}`);
            err(
                "[WARNING]     リポジトリは、組織 1 つにつき 1 つをおすすめします（別々に出すと、気づかず上書きすることがあります）。",
            );
            err("[WARNING]     もう使っていないリポジトリのものなら、このまま進めて構いません。");
        }
        if ((await ask("", "  ▶ このまま反映してよろしいですか？")) !== "yes") throw new EcaStop(1, "中断しました。");
        err("[INFO]   接続用のアプリを、組織に登録しています（数分かかることがあります）...");
        const dep = await box
            .run("sf", ["project", "deploy", "start", "--source-dir", "force-app", "--target-org", tmpAlias], {
                cwd: work,
            })
            .catch(() => null);
        if (dep === null || dep.code !== 0)
            throw new EcaStop(1, "外部クライアントアプリの作成（deploy）に失敗しました。");

        // 5. コンシューマー鍵（値は出さない）
        const ret = await box
            .run(
                "sf",
                [
                    "project",
                    "retrieve",
                    "start",
                    "--metadata",
                    `ExtlClntAppGlobalOauthSettings:${app}_glbloauth`,
                    "--target-org",
                    tmpAlias,
                ],
                {
                    cwd: work,
                },
            )
            .catch(() => null);
        if (ret === null || ret.code !== 0) throw new EcaStop(1, "コンシューマー鍵の取得（retrieve）に失敗しました。");
        const keyXml = `${work}/force-app/main/default/extlClntAppGlobalOauthSets/${app}_glbloauth.ecaGlblOauth-meta.xml`;
        try {
            consumerKey = /<consumerKey>(.*)<\/consumerKey>/.exec(box.files.readText(keyXml))?.[1] ?? "";
        } catch {
            consumerKey = "";
        }
    } finally {
        if (work !== "") deps.removeDir(work);
        await unalias(); // sf org logout は、同じユーザー名の全エイリアスの認証を消すため使わない
    }
    if (consumerKey === "") throw new EcaStop(1, "コンシューマー鍵を取得できませんでした。");
    err("[INFO]   コンシューマー鍵を取得しました。");

    // 6. JWT の接続テスト（一時的なホームの中: エイリアスが増えず、同じユーザーの既存の認証も置き換わらない）
    err(`[INFO]   JWT 接続テストを実行中...（反映待ちのため、成功するまで最大 ${retries} 回リトライします）`);
    const mask = (s: string) => s.split(consumerKey).join("***masked***");
    let ok = false;
    let last = "";
    for (let i = 1; i <= retries; i++) {
        const home = deps.makeTempDir();
        try {
            const env: Record<string, string> = { HOME: home, USERPROFILE: home };
            if (deps.platform !== "win32") env.SF_USE_GENERIC_UNIX_KEYCHAIN = "true";
            const r = await box
                .run(
                    "sf",
                    [
                        "org",
                        "login",
                        "jwt",
                        "--client-id",
                        consumerKey,
                        "--jwt-key-file",
                        o.keyFile,
                        "--username",
                        username,
                        "--instance-url",
                        url,
                        "--alias",
                        o.alias,
                    ],
                    { env },
                )
                .catch(() => null);
            last = r?.output ?? "sf を起動できません";
            ok = r !== null && r.code === 0;
        } finally {
            deps.removeDir(home);
        }
        if (ok || i >= retries) break;
        err(
            `[INFO]   Salesforce の反映を待っています（${i} / ${retries} 回目・最大 約 ${Math.floor(((retries - 1) * interval + 59) / 60)} 分）。${interval} 秒後に、もう一度、確認します...`,
        );
        await box.clock.sleep(interval * 1000);
    }
    if (ok) err("[SUCCESS]   JWT 接続テスト成功。");
    else {
        err(`[ERROR]   [jwt error] ${mask(last).trim()}`);
        err(
            "[WARNING]   JWT 接続テストに成功しませんでした（反映待ち・ユーザーのプロファイル・組織の種類などを確認してください）。",
        );
        const a = await ask(
            "",
            "接続テストをスキップして GitHub Secrets への登録のみ行いますか？（GitHub Actions で後でテストできます）",
        );
        if (a === "need") throw new EcaStop(20, "");
        if (a !== "yes") throw new EcaStop(1, "JWT 接続テストに失敗しました。");
        err("[WARNING]   接続テストをスキップします。GitHub Actions で動作を確認してください。");
    }

    // 7. 登録（コンシューマー鍵は標準入力で渡す）
    const gh = (args: string[], input?: string) =>
        box.run("gh", args, input !== undefined ? { input } : {}).then(
            (r) => r.code === 0,
            () => false,
        );
    if (!(await gh(["secret", "set", `SF_CONSUMER_KEY_${o.suffix}`, "-R", o.repo], consumerKey)))
        throw new EcaStop(1, `SF_CONSUMER_KEY_${o.suffix} の登録に失敗しました。`);
    if (!(await gh(["variable", "set", `SF_USERNAME_${o.suffix}`, "--body", username, "-R", o.repo])))
        throw new EcaStop(1, `SF_USERNAME_${o.suffix} の登録に失敗しました。`);
    if (!(await gh(["variable", "set", `SF_INSTANCE_URL_${o.suffix}`, "--body", url, "-R", o.repo])))
        throw new EcaStop(1, `SF_INSTANCE_URL_${o.suffix} の登録に失敗しました。`);
    err(
        `[SUCCESS]   SF_CONSUMER_KEY_${o.suffix}（Secret）/ SF_USERNAME_${o.suffix}（Variable）/ SF_INSTANCE_URL_${o.suffix}（Variable）を登録しました。`,
    );
    if (info !== null) {
        const values: [string, string][] = [
            [`SF_ORG_ID_${o.suffix}`, info.id],
            [`SF_ORG_NAME_${o.suffix}`, info.name],
            [`SF_ORG_KIND_${o.suffix}`, orgKind(info)],
            [`SF_ORG_CHECKED_${o.suffix}`, deps.nowText()],
        ];
        for (const [name, value] of values)
            if (!(await gh(["variable", "set", name, "--body", value, "-R", o.repo])))
                err(`[WARNING]   ${name} を保存できませんでした。`);
    }
    return info;
}
