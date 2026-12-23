/**
 * sft project update-secret: GitHub Actions の JWT 認証に使う Secrets・Variables を、対話で更新する（管理者向け）。
 *   1. 管理者向けの警告と確認（本物の Actions の上では省く。sf の確認も省く。オーナーの確認は省かない）・origin からリポジトリ・gh の認証ユーザーがオーナー（または組織の管理者）か・sf の確認
 *   2. メニュー: 1) 秘密鍵（接続テストはしない） 2) コンシューマーキー 3) ユーザー名 4) すべて（SF_INSTANCE_URL_* も更新するのは 4 だけ）
 *   3. 2〜4 は、一時的なホームの中で JWT の接続テストをし（ユーザーの sf の認証・エイリアスは変わらない）、組織の種類を確かめてから登録する。
 *      本番組織と、種類を判定できない組織は、main（PROD）にしか、つながない（STG・DEV は、登録の前に止める）。
 *      読めた組織の情報（SF_ORG_ID_* ほか）は、この確かめのときに保存する（目的の Secret / Variable の登録より前）
 *   秘密鍵のファイル自体か、~/.sf-jwt の下のフォルダがリンクなら、登録しない。手で入れるパスは、絶対パス（~/ も可）で .. なし
 *   値は、ログにも画面にも出さない（コンシューマーキーは伏せ字。秘密鍵とコンシューマーキーは、gh の標準入力で渡す）
 *
 * @packageDocumentation
 */

import { adminWarning } from "../shared/admin-warning.ts";
import type { Ask } from "../shared/ai-answers.ts";
import { tierList } from "../shared/branches.ts";
import { isRealGithubActions, type OrgKind, orgKind, parseOrgInfo } from "../shared/org.ts";
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { linkedKeyPath } from "./create-state.ts";
import { chooseLoginUrl } from "./login-url.ts";
import { base64 } from "./verify-gh.ts";

export { LOGIN_URL, TEST_URL } from "./login-url.ts";

/** update-secret が人に聞く部品（空でない 1 行など。q で中断は "quit"） */
export type SecretPrompts = {
    /** 空でない 1 行（q で中断は "quit"） */
    text: (prompt: string) => Promise<string | "quit">;
    /** 秘密の値（* で表示）。q で中断は "quit" */
    secret: (prompt: string) => Promise<string | "quit">;
    /** 1 行（空も返す。入力の終わり・中断は null） */
    line: (prompt: string) => Promise<string | null>;
    choose: (title: string, items: readonly string[]) => Promise<number | "quit">;
};

/** sft project update-secret が使う部品（質問・ホームなど） */
export type UpdateSecretDeps = {
    prompts: SecretPrompts;
    home: string;
    makeTempDir: () => string;
    removeDir: (path: string) => void;
    platform: string;
    /** 今の日時（YYYY-MM-DD HH:MM。PC の時刻） */
    nowText: () => string;
};

type Org = { suffix: "PROD" | "STG" | "DEV"; tier: "main" | "staging" | "develop"; label: string; alias: string };
const ORGS: Org[] = [
    { suffix: "PROD", tier: "main", label: "main の組織", alias: "prod" },
    { suffix: "STG", tier: "staging", label: "ステージング組織", alias: "staging" },
    { suffix: "DEV", tier: "develop", label: "開発組織", alias: "develop" },
];

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

const KIND_LABEL: Record<OrgKind, string> = {
    production: "本番",
    sandbox: "Sandbox",
    developer: "Developer Edition",
    trial: "Trial",
    unknown: "種類を判定できません",
};

/** 本番組織と、種類を判定できない組織は、main にしかつながない。つないではいけなければ理由 */
export function orgGuardProblem(tier: string, label: string, kind: OrgKind): string | null {
    if (tier === "main") return null;
    if (kind === "production")
        return `Salesforce の本番組織は、main にしか、つなげません（${label} は ${tier} です）。`;
    if (kind === "unknown")
        return `組織の種類を判定できませんでした。Salesforce の本番組織は、main にしか、つなげません（${label} は ${tier} です）。`;
    return null;
}

/** 有効な段階（tierList の決まり。staging のない develop は無効）で、選べる組織。無視した行は警告する */
function availableOrgs(box: Toolbox): Org[] {
    const f = "sf-tools/config/branches.txt";
    const r = tierList(box.files.exists(f) ? box.files.readText(f) : null);
    if (!r.ok) throw new Stop(1, r.error);
    for (const w of r.warnings) box.output.err(`[WARNING] ${w}`);
    return ORGS.filter((o) => (r.tiers as readonly string[]).includes(o.tier));
}

function expandHome(path: string, home: string): string {
    return path.startsWith("~") ? `${home}${path.slice(1)}` : path;
}

async function text(deps: UpdateSecretDeps, prompt: string): Promise<string> {
    const v = await deps.prompts.text(prompt);
    if (v === "quit") throw new Stop(1, "中断しました。");
    return v;
}

async function secret(deps: UpdateSecretDeps, prompt: string): Promise<string> {
    const v = await deps.prompts.secret(prompt);
    if (v === "quit") throw new Stop(1, "中断しました。");
    return v;
}

async function yes(ask: Ask, question: string): Promise<boolean> {
    const a = await ask("", question);
    if (a === "need") throw new Stop(20, "");
    if (a === "quit" || a === "interrupted") throw new Stop(1, "中断しました。");
    return a === "yes";
}

async function gh(box: Toolbox, args: string[], input?: string) {
    return box.run("gh", args, input === undefined ? undefined : { input }).catch(() => null);
}

/** 区切りを / にそろえ、//・. を畳む */
function normalizePath(path: string): string {
    return path
        .replace(/\\/g, "/")
        .split("/")
        .filter((part, i) => part !== "." && (part !== "" || i === 0))
        .join("/");
}

/** path が固定の置き場（base）の中なら、base から下のフォルダとファイルに、リンクがあるか */
function linkedUnder(box: Toolbox, base: string, path: string): boolean {
    if (!path.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return false;
    let at = path.slice(0, base.length);
    const parts = path.slice(base.length + 1).split("/");
    for (let i = 0; ; i++) {
        if (box.files.isLink?.(at)) return true;
        if (i >= parts.length) return false;
        at += `/${parts[i]}`;
    }
}

/** 秘密鍵ファイル（~/.sf-jwt/<リポジトリ名>/server.key があれば、それ。なければ入力） */
async function keyFile(box: Toolbox, deps: UpdateSecretDeps, repo: string, always: boolean): Promise<string> {
    const fixed = `${deps.home}/.sf-jwt/${repo}/server.key`;
    if (!always && box.files.exists(fixed)) {
        const linked = linkedKeyPath(box, deps.home, repo);
        if (linked !== null) throw new Stop(1, `鍵の置き場所がリンクです。実体のフォルダにしてください: ${linked}`);
        return fixed;
    }
    const path = expandHome(
        await text(deps, `  秘密鍵ファイルのパスを入力してください（例: ~/.sf-jwt/${repo}/server.key）：`),
        deps.home,
    );
    if (!box.files.exists(path)) throw new Stop(1, `ファイルが存在しません: ${path}`);
    // 打ち間違いと、たどり方の抜け道をなくす: 絶対パスだけ・.. は使えない
    const typed = normalizePath(path);
    if (!/^(\/|[A-Za-z]:\/)/.test(typed) || typed.split("/").includes(".."))
        throw new Stop(1, `秘密鍵のパスは、絶対パス（~/ も可）で、.. を使わずに入力してください: ${path}`);
    if (box.files.isLink?.(path) || linkedUnder(box, `${normalizePath(deps.home)}/.sf-jwt`, typed))
        throw new Stop(1, `鍵の置き場所がリンクです。実体のファイルを指定してください: ${path}`);
    return path;
}

async function setPrivateKey(box: Toolbox, full: string, path: string): Promise<void> {
    // CR を除いて（Windows で作った PEM）、1 行の Base64 にする。値はログに出さない（標準入力で渡す）
    const value = base64(box.files.readText(path).replace(/\r/g, ""));
    const r = await gh(box, ["secret", "set", "SF_PRIVATE_KEY", "-R", full], value);
    if (r === null || r.code !== 0) throw new Stop(1, "SF_PRIVATE_KEY の更新に失敗しました。");
    box.output.err("[SUCCESS] SF_PRIVATE_KEY を更新しました。");
}

/** ログイン先（環境変数 SF_INIT_LOGIN_URL_<組織> があれば、聞かない。login-url.ts） */
async function loginUrl(box: Toolbox, deps: UpdateSecretDeps, org: Org): Promise<string> {
    const r = await chooseLoginUrl(box, deps.prompts, {
        label: org.label,
        tier: org.tier,
        envName: `SF_INIT_LOGIN_URL_${org.suffix}`,
    });
    if ("quit" in r) throw new Stop(1, "中断しました。");
    if ("error" in r) throw new Stop(1, r.error);
    return r.url;
}

/** JWT の接続テスト（一時的なホームの中）→ 組織の種類の確認 → 組織の情報の保存。失敗・つないではいけない組織なら止める */
async function testJwt(
    box: Toolbox,
    deps: UpdateSecretDeps,
    full: string,
    org: Org,
    consumerKey: string,
    username: string,
    url: string,
    key: string,
): Promise<void> {
    const mask = (s: string): string => (consumerKey === "" ? s : s.split(consumerKey).join("***masked***"));
    box.output.err(`[INFO] JWT 接続テスト中: ${org.label}...`);
    box.output.err(
        `[INFO]   sf org login jwt --client-id *** --jwt-key-file ${key} --username ${username} --instance-url ${url} --alias ${org.alias}`,
    );
    const home = deps.makeTempDir();
    let info: ReturnType<typeof parseOrgInfo> = null;
    try {
        // HOME と USERPROFILE を一時フォルダにすると、認証・エイリアス・暗号鍵が、すべてその中に作られる（本物の ~/.sfdx は変わらない）。
        // Windows 以外は、暗号鍵を OS のキーチェーンでなく一時ホームのファイルに置かせる（mac のキーチェーンのダイアログを避ける）
        const env: Record<string, string> = { HOME: home, USERPROFILE: home };
        if (deps.platform !== "win32") env.SF_USE_GENERIC_UNIX_KEYCHAIN = "true";
        const login = await box
            .run(
                "sf",
                [
                    "org",
                    "login",
                    "jwt",
                    "--client-id",
                    consumerKey,
                    "--jwt-key-file",
                    key,
                    "--username",
                    username,
                    "--instance-url",
                    url,
                    "--alias",
                    org.alias,
                ],
                { env },
            )
            .catch(() => null);
        if (login === null || login.code !== 0) {
            box.output.err(`[ERROR]   ${mask(login?.output ?? "sf を起動できません").trim()}`);
            throw new Stop(1, `JWT 接続テストに失敗しました（${org.label}）。`);
        }
        box.output.err(`[INFO]   ${mask(login.output).trim()}`);
        box.output.err(`[SUCCESS] JWT 接続テスト成功: ${org.label}`);
        const q = await box
            .run(
                "sf",
                [
                    "data",
                    "query",
                    "--query",
                    "SELECT Id, Name, IsSandbox, OrganizationType, TrialExpirationDate FROM Organization LIMIT 1",
                    "--target-org",
                    org.alias,
                    "--json",
                ],
                { env },
            )
            .catch(() => null);
        info = q !== null && q.code === 0 ? parseOrgInfo(q.stdout) : null;
    } finally {
        deps.removeDir(home); // アクセストークンなどが入るため、必ず消す
    }
    const kind = orgKind(info);
    box.output.err(
        `[INFO]   ログインした組織: ${info?.name || "（名前を取得できません）"}（${KIND_LABEL[kind]}${info ? ` / 組織 ID ${info.id}` : ""}）`,
    );
    const problem = orgGuardProblem(org.tier, org.label, kind);
    if (problem !== null) {
        box.output.err(`[ERROR]   ${problem}`);
        throw new Stop(
            1,
            `${org.label}（${org.tier}）に、Salesforce の本番組織、または、種類を判定できない組織は、つなげません（本番組織は main のみです）。`,
        );
    }
    if (kind === "unknown")
        box.output.err("[WARNING]   組織の種類を判定できませんでした（main のため、このまま続行します）。");
    if (info !== null) {
        const values: [string, string][] = [
            [`SF_ORG_ID_${org.suffix}`, info.id],
            [`SF_ORG_NAME_${org.suffix}`, info.name],
            [`SF_ORG_KIND_${org.suffix}`, kind],
            [`SF_ORG_CHECKED_${org.suffix}`, deps.nowText()],
        ];
        for (const [name, value] of values) {
            const r = await gh(box, ["variable", "set", name, "--body", value, "-R", full]);
            if (r === null || r.code !== 0) box.output.err(`[WARNING]   ${name} を保存できませんでした。`);
        }
    }
}

async function chooseOrg(box: Toolbox, deps: UpdateSecretDeps): Promise<Org> {
    const orgs = availableOrgs(box);
    const i = await deps.prompts.choose(
        "対象組織を選択してください:",
        orgs.map((o) => `${o.label}（${o.suffix}）`),
    );
    if (i === "quit") throw new Stop(1, "中断しました。");
    return orgs[i] as Org;
}

async function setVariable(box: Toolbox, full: string, name: string, value: string): Promise<void> {
    const r = await gh(box, ["variable", "set", name, "--body", value, "-R", full]);
    if (r === null || r.code !== 0) throw new Stop(1, `${name} の更新に失敗しました。`);
}

async function setConsumerKey(box: Toolbox, full: string, org: Org, value: string): Promise<void> {
    const r = await gh(box, ["secret", "set", `SF_CONSUMER_KEY_${org.suffix}`, "-R", full], value);
    if (r === null || r.code !== 0) throw new Stop(1, `SF_CONSUMER_KEY_${org.suffix} の更新に失敗しました。`);
}

async function currentUsername(box: Toolbox, full: string, org: Org): Promise<string> {
    const r = await gh(box, ["variable", "get", `SF_USERNAME_${org.suffix}`, "-R", full]);
    return r !== null && r.code === 0 ? r.stdout.trim() : "";
}

/** gh の認証ユーザーが、オーナーか、オーナーの組織の有効な管理者か。違えば理由（認証ユーザーを読めないときも、理由を返して止める） */
export async function ghOwnerProblem(box: Toolbox, owner: string): Promise<string | null> {
    const me = await gh(box, ["api", "user", "--jq", ".login"]);
    const user = me !== null && me.code === 0 ? me.stdout.trim() : "";
    if (user === "")
        return "gh の認証ユーザーを確かめられません（gh auth status で、ログインと通信を確かめてください）。";
    if (user.toLowerCase() === owner.toLowerCase()) return null;
    const m = await gh(box, ["api", `user/memberships/orgs/${owner}`, "--jq", '.role + " " + .state']);
    if (m !== null && m.code === 0 && m.stdout.trim() === "admin active") {
        box.output.err(`[INFO] gh の認証ユーザー（${user}）は組織 ${owner} の管理者です。続行します。`);
        return null;
    }
    return `gh の認証ユーザー（${user}）がリポジトリオーナー（${owner}）と一致せず、組織の管理者（admin）でもありません。`;
}

async function updateSecret(args: readonly string[], box: Toolbox, deps: UpdateSecretDeps, ask: Ask): Promise<number> {
    const rest = args.filter((a) => a !== "-v" && a !== "--verbose");
    if (rest.length > 0) throw new Stop(1, `不明なオプションです: ${rest[0]}`);
    const err = (s: string): void => box.output.err(s);
    // 警告と確認を省くのは、本物の Actions だけ（GITHUB_ACTIONS=true だけでは外れない）
    if (!isRealGithubActions(box)) {
        adminWarning(box, ["GitHub Secrets を更新します", "誤った値を設定すると、CI/CD が停止します"]);
        if (!(await yes(ask, "続行しますか？"))) throw new Stop(1, "中断しました。");
    }
    const origin = await originRepo(box);
    if (origin.kind !== "ok") throw new Stop(1, "origin から GitHub のリポジトリを特定できません。");
    const full = `${origin.owner}/${origin.repo}`;
    const ownerProblem = await ghOwnerProblem(box, origin.owner);
    if (ownerProblem !== null) throw new Stop(1, ownerProblem);
    err(`[INFO] リポジトリ: ${full}`);
    if (!isRealGithubActions(box)) {
        const sf = await box.run("sf", ["--version"]).catch(() => null);
        if (sf === null || sf.code !== 0)
            throw new Stop(
                1,
                "sf の終了コードが 0 ではないため、処理を中断しました（npm 版の Salesforce CLI が前提です）。",
            );
    }

    const menu = await deps.prompts.choose("更新する項目を選択してください:", [
        "秘密鍵を更新（SF_PRIVATE_KEY）",
        "コンシューマーキーを更新（SF_CONSUMER_KEY_xxx）",
        "ユーザー名を更新（SF_USERNAME_xxx）",
        "すべて更新",
    ]);
    if (menu === "quit") throw new Stop(1, "中断しました。");

    if (menu === 0) {
        const key = await keyFile(box, deps, origin.repo, true);
        if (await yes(ask, "SF_PRIVATE_KEY を更新してよいですか？")) await setPrivateKey(box, full, key);
        else err("[INFO] スキップしました。");
    } else if (menu === 1) {
        const org = await chooseOrg(box, deps);
        const key = await keyFile(box, deps, origin.repo, false);
        const consumerKey = await secret(deps, `  ${org.label}のコンシューマーキーを入力してください：`);
        let username = await currentUsername(box, full, org);
        if (username !== "") {
            err(`[INFO]   現在の接続ユーザー名: ${username}`);
            if (!(await yes(ask, "このユーザー名で接続テストを実行しますか？"))) username = "";
        }
        if (username === "")
            username = await text(deps, `  ${org.label}の接続ユーザー名を入力してください（接続テスト用）：`);
        const url = await loginUrl(box, deps, org);
        await testJwt(box, deps, full, org, consumerKey, username, url, key);
        await setConsumerKey(box, full, org, consumerKey);
        err(`[SUCCESS] SF_CONSUMER_KEY_${org.suffix} を更新しました。`);
    } else if (menu === 2) {
        const org = await chooseOrg(box, deps);
        const key = await keyFile(box, deps, origin.repo, false);
        const current = await currentUsername(box, full, org);
        if (current !== "") err(`[INFO]   現在の接続ユーザー名: ${current}`);
        const consumerKey = await secret(
            deps,
            `  ${org.label}のコンシューマーキーを入力してください（接続テスト用）：`,
        );
        const username = await text(deps, `  ${org.label}の新しい接続ユーザー名を入力してください：`);
        const url = await loginUrl(box, deps, org);
        await testJwt(box, deps, full, org, consumerKey, username, url, key);
        await setVariable(box, full, `SF_USERNAME_${org.suffix}`, username);
        err(`[SUCCESS] SF_USERNAME_${org.suffix} を更新しました。`);
    } else {
        const key = await keyFile(box, deps, origin.repo, false);
        err(`[INFO]   秘密鍵: ${key}`);
        if (await yes(ask, "SF_PRIVATE_KEY を更新しますか？")) await setPrivateKey(box, full, key);
        for (const org of availableOrgs(box)) {
            err(`[HEADER]   ${org.label}（${org.suffix}）の設定`);
            const consumerKey = await secret(deps, "    コンシューマーキーを入力してください：");
            const username = await text(deps, "    接続ユーザー名を入力してください：");
            const url = await loginUrl(box, deps, org);
            await testJwt(box, deps, full, org, consumerKey, username, url, key);
            await setConsumerKey(box, full, org, consumerKey);
            await setVariable(box, full, `SF_USERNAME_${org.suffix}`, username);
            await setVariable(box, full, `SF_INSTANCE_URL_${org.suffix}`, url);
            err(`[SUCCESS]   ${org.label}の Secret / Variables を更新しました。`);
        }
    }
    err("[SUCCESS] JWT Secrets の更新が完了しました。");
    return 0;
}

/** folderName: 今いるフォルダの名前（force-* でなければ止める。別のリポジトリに Secrets を書かないため） */
export async function runUpdateSecret(
    args: readonly string[],
    box: Toolbox,
    deps: UpdateSecretDeps & { folderName: string },
    ask: Ask,
): Promise<number> {
    try {
        if (!isRealGithubActions(box) && !deps.folderName.startsWith("force-"))
            throw new Stop(1, `force-* フォルダで実行してください（今いるフォルダ: ${deps.folderName}）。`);
        return await updateSecret(args, box, deps, ask);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
