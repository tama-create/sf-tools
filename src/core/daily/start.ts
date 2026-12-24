/**
 * sft（引数なし・force-* の中）の起動の準備（doc/design/architecture.md 2.1: 「組織に接続し、手元の準備をして、ランチャーを開く」）。つなぐのは自分用の組織だけ（本番は断る）。
 *   1. 接続の確認: .sf/config.json があれば、sf org display --json。エイリアスが取れ、組織 ID が
 *      00D で始まれば接続済み（ログインを省く）。connectedStatus が認証の期限切れ・取り消しなら、WARNING でログインし直す。
 *      本番の組織、または共有環境（本番・staging・develop。組織 ID が GitHub の SF_ORG_ID_* と同じ組織）につながっていたら、
 *      接続済みとせず、ログインし直す（本番かどうかは、組織の URL で本番でないと分かっても、共有環境の確認のために組織へ問い合わせる）。
 *      種類を確認できないときは、通信できない場所でも起動できるように進む。反映・検証・ログ・取り込みは、それぞれが止める）。
 *      sf の終了コードは見ず、出力の JSON の中身で判定する。sf を起動できない・JSON でないときは、未接続として扱う。通信の失敗など、ほかの connectedStatus は接続済みとして進む
 *   2. 未接続（またはやり直し）のログイン（loginOrg）: エイリアスの入力（空は聞き直し・q と入力の終わりで中断）→
 *      sf alias unset vscodeOrg（失敗は無視）→ ログイン先の選択（login-url.ts。環境変数 SF_INIT_LOGIN_URL_START で指定できる）→
 *      sf org login web（ブラウザ。失敗したら中断し、設定ファイルは書かない）。ログインの前に sf org logout は、呼ばない
 *      （同じユーザーの別名の認証が、すべて消え、ログインを中断・失敗したときに、元の接続が使えなくなるため）。
 *      ログインしたら、組織の種類を確かめる。本番・共有環境の組織・種類を確認できない組織は、つながない: 接続設定を書かずに中断し、エイリアスを元に戻し、
 *      このログインで増えた認証を消す（前からあった認証は消さない）。--set-default は付けない（確かめる前に、接続先が変わるため）
 *   3. .sf/config.json（{"target-org": エイリアス}）と .sfdx/sfdx-config.json（{"defaultusername": エイリアス}）を書く（ほかのキーは残して差し替える。壊れた JSON は作り直す）。
 *      VS Code（code .）を起動する（なければ WARNING）。AI 向けの案内（CLAUDE.md の「\@<手順書>」・AGENTS.md の
 *      「<手順書>」。手順書は sf-tools/node_modules/\@tama-create/sf-tools/doc/ai-dev-loop.md）がなければ WARNING（ファイルは書き換えない。未コミットの変更を作らないため）
 *   4. 手元の準備（sft doctor。起動時は、フックと release/ だけをランチャーの前に済ませ、sf・Java の確認と LWC の部品は裏で動かす。ランチャーの Start は全部を前に動かす。失敗しても WARNING で進む）
 *   5. デバッグログの自動の取り始め（log-session.ts の beginLog。答えがなければ聞く。取るなら、ランチャーの裏で取り続ける）
 *   6. ランチャーを開く。中で組織を切り替えたら、デバッグログを新しい組織に移す（前の組織は leave、新しい組織で取り始め）。
 *      閉じたら、デバッグログの後始末（leave）。終了コードは、ランチャーによらず 0（中断・ログインの失敗は 1）
 * 版は固定: CLI の自動の更新はしない（更新は人が sft update-cli で行う: architecture.md 1.2 の 4・2.4）。更新の「知らせ」と、パソコンの sft を固定した版にそろえることは、src/commands/start.ts が、この起動の前に行う。
 *   WSL の wslview の補い（WSL は force-* の対象外: CLAUDE.md 1.7）。
 * sf の確認は、doctor が毎回確かめる（Java は 24 時間省く）
 *
 * @packageDocumentation
 */

import type { LogSession } from "../log/log-session.ts";
import type { LoginUrlPrompts } from "../project/login-url.ts";
import { chooseLoginUrl } from "../project/login-url.ts";
import { AI_GUIDE, aiGuidanceMissing } from "../shared/ai-guide.ts";
import { isNonProductionUrl, orgLocalReleaseCheck } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** 起動の準備が使う部品（フォルダ名・ログイン先の質問・手元の準備・ランチャー・デバッグログの自動の取り始め） */
export type StartDeps = {
    folderName: string;
    prompts: LoginUrlPrompts;
    /** 手元の準備（sft doctor）。終了コード */
    doctor: () => Promise<number>;
    /** ランチャーを開く。終了コード。orgSwitched は、ランチャーの中で組織を切り替えた（sft switch-org が成功した）ときに呼ぶ */
    launcher: (orgSwitched: () => Promise<void>) => Promise<number>;
    /** デバッグログの自動の取り始め（log-session.ts の beginLog）。取るなら、終わりに呼ぶ leave を返す */
    log?: (org: string) => Promise<LogSession | null>;
};

/** sf の出力が、保存した認証の期限切れ・取り消しを示すか */
export function isAuthExpired(text: string): boolean {
    return /expired access\/refresh token|invalid_grant|RefreshTokenAuthError/.test(text);
}

/** 接続済みなら、そのエイリアス。未接続・期限切れ・本番の組織なら null */
export async function connectedAlias(box: Toolbox): Promise<string | null> {
    const r = await box.run("sf", ["org", "display", "--json"]).catch(() => null);
    if (r === null) return null;
    let data: { result?: { alias?: unknown; id?: unknown; connectedStatus?: unknown; instanceUrl?: unknown } };
    try {
        data = JSON.parse(r.stdout);
    } catch {
        return null;
    }
    const alias = typeof data.result?.alias === "string" ? data.result.alias : "";
    const id = typeof data.result?.id === "string" ? data.result.id : "";
    if (alias === "" || alias === "null" || !id.startsWith("00D")) return null;
    const status = typeof data.result?.connectedStatus === "string" ? data.result.connectedStatus : "";
    if (isAuthExpired(status)) {
        box.output.err(`[WARNING] 組織 (${alias}) の認証が切れています。ログインし直してください（q で中断）。`);
        return null;
    }
    const url = typeof data.result?.instanceUrl === "string" ? data.result.instanceUrl : "";
    const kind = await orgLocalReleaseCheck(box, alias);
    if (kind === 1 && !isNonProductionUrl(url)) {
        box.output.err(
            `[WARNING] 組織 (${alias}) は、本番の組織です。手元からは、つなげません。自分用の組織（Sandbox・Developer Edition など）にログインし直してください（q で中断）。`,
        );
        return null;
    }
    if (kind === 3) {
        box.output.err(
            `[WARNING] 組織 (${alias}) は、共有環境（本番・staging・develop）の組織です。手元からは、つなげません。自分用の組織（Sandbox・Developer Edition など）にログインし直してください（q で中断）。`,
        );
        return null;
    }
    box.output.err(`[INFO] 組織 (${alias}) に接続済みです。`);
    return alias;
}

/** sf の JSON の result（配列）を読む。読めなければ null */
async function sfList(box: Toolbox, args: readonly string[]): Promise<Record<string, unknown>[] | null> {
    const r = await box.run("sf", [...args, "--json"]).catch(() => null);
    if (r === null || r.code !== 0) return null;
    try {
        const data = JSON.parse(r.stdout) as { result?: unknown };
        return Array.isArray(data.result) ? (data.result as Record<string, unknown>[]) : null;
    } catch {
        return null;
    }
}

/** ログインの前の、sf のエイリアスの指す先（なければ null）と、認証のあるユーザー名（一覧を読めなければ null） */
type LoginBefore = { aliasTo: string | null; users: string[] | null };

/** ログインの前の状態を覚える（つながない組織だったときに、元に戻すため） */
async function rememberLogins(box: Toolbox, alias: string): Promise<LoginBefore> {
    const [aliases, auths] = await Promise.all([sfList(box, ["alias", "list"]), sfList(box, ["org", "list", "auth"])]);
    const to = aliases?.find((x) => x.alias === alias)?.value;
    return {
        aliasTo: typeof to === "string" && to !== "" ? to : null,
        users: auths === null ? null : auths.map((x) => String(x.username)),
    };
}

/** つながない組織へのログインを取り消す。前からあった認証は消さない。前の状態か、ユーザー名を読めなければ、認証は残して知らせる */
async function undoLogin(box: Toolbox, alias: string, before: LoginBefore): Promise<void> {
    const user = (await sfList(box, ["alias", "list"]))?.find((x) => x.alias === alias)?.value;
    const known = typeof user === "string" && user !== "" && before.users !== null;
    let left = !known;
    if (known && !before.users?.includes(user)) {
        const out = await box.run("sf", ["org", "logout", "--target-org", user, "--no-prompt"]).catch(() => null);
        left = out === null || out.code !== 0;
    }
    const back = before.aliasTo === null ? ["unset", alias] : ["set", `${alias}=${before.aliasTo}`];
    await box.run("sf", ["alias", ...back]).catch(() => null);
    if (left)
        box.output.err(
            "[WARNING] この PC に、いまのログインの認証が残っているかもしれません。sf org list で確かめ、要らなければ sf org logout で消してください。",
        );
}

/** エイリアスを聞いてログインし、接続設定を書く（sft switch-org のやり直しも使う）。成功ならエイリアス、中断・失敗なら null */
export async function loginOrg(box: Toolbox, deps: Pick<StartDeps, "prompts">): Promise<string | null> {
    const err = (l: string) => box.output.err(l);
    const alias = await deps.prompts.text("接続する組織のエイリアスを入力してください [q で中断]: ");
    if (alias === "quit") {
        err("[ERROR] 中断しました。");
        return null;
    }
    await box.run("sf", ["alias", "unset", "vscodeOrg", "--json"]).catch(() => null); // 古い VS Code 向けの設定（失敗しても続ける）
    const chosen = await chooseLoginUrl(box, deps.prompts, {
        label: `組織 ${alias}`,
        tier: "自分用",
        hint: "Developer Edition・Trial など（※ 本番の組織には、つなげません）",
        envName: "SF_INIT_LOGIN_URL_START",
    });
    if ("quit" in chosen) {
        err("[ERROR] 中断しました。");
        return null;
    }
    if ("error" in chosen) {
        err(`[ERROR] ${chosen.error}`);
        return null;
    }
    const before = await rememberLogins(box, alias);
    err("[INFO] ブラウザでログインして接続を許可してください...");
    // ブラウザでのログイン。応答は、そのまま画面に流す（ブラウザが開かないときの URL の案内を見せるため）
    const login = await box
        .run("sf", ["org", "login", "web", "--alias", alias, "--instance-url", chosen.url], {
            onChunk: (text) => box.output.err(text.replace(/\n$/, "")),
        })
        .catch(() => null);
    if (login === null || login.code !== 0) {
        err(`[ERROR] Salesforce へのログインに失敗しました（エイリアス: ${alias}）。`);
        return null;
    }
    const kind = await orgLocalReleaseCheck(box, alias);
    if (kind !== 0) {
        err(
            kind === 1
                ? "[ERROR] 本番の組織には、手元からは、つなげません。本番への反映は、GitHub で PR をマージすると、自動で行われます。"
                : kind === 3
                  ? "[ERROR] 共有環境（本番・staging・develop）の組織には、手元からは、つなげません。反映は、GitHub で PR をマージすると、自動で行われます。"
                  : "[ERROR] 組織の種類を確認できないため、つなぎません（本番の組織に、まちがえてつながないためです）。",
        );
        await undoLogin(box, alias, before);
        err("[INFO] 自分用の組織（Sandbox・Developer Edition など）で、やり直してください。");
        return null;
    }
    writeOrgConfig(box, alias);
    err("[SUCCESS] 接続完了！");
    return alias;
}

/** VS Code の Salesforce 拡張と sf が読む接続設定を書く */
export function writeOrgConfig(box: Toolbox, alias: string): void {
    box.files.makeDir(".sf");
    box.files.makeDir(".sfdx");
    // ほかの設定は残して、接続先だけを書き換える
    const merge = (path: string, key: string) => {
        let data: Record<string, unknown> = {};
        try {
            const read: unknown = box.files.exists(path) ? JSON.parse(box.files.readText(path)) : {};
            if (typeof read === "object" && read !== null && !Array.isArray(read)) data = read as typeof data;
        } catch {
            // 壊れた設定は、作り直す
        }
        box.files.writeText(path, `${JSON.stringify({ ...data, [key]: alias })}\n`);
    };
    merge(".sf/config.json", "target-org");
    merge(".sfdx/sfdx-config.json", "defaultusername");
}

/** 起動の準備（組織への接続の確認・手元の準備）を行う。終了コードを返す */
export async function runStart(box: Toolbox, deps: StartDeps): Promise<number> {
    const err = (l: string) => box.output.err(l);
    if (!deps.folderName.startsWith("force-")) {
        err("[ERROR] force-* フォルダで実行してください。");
        return 1;
    }
    err("=== 開発タスクのスタートアップを開始します (sft) ===");
    err("[INFO] Salesforce 接続確認中...");
    let alias = box.files.exists(".sf/config.json") ? await connectedAlias(box) : null;
    if (alias === null) {
        alias = await loginOrg(box, deps);
        if (alias === null) return 1;
    } else {
        writeOrgConfig(box, alias);
    }
    err("[SUCCESS] Salesforce に接続しました");
    err("[INFO] VS Code を起動中...");
    const code = await box.run("code", ["."], { allowCmdShell: true }).catch(() => null);
    if (code !== null && code.code === 0) err("[SUCCESS] VS Code を起動しました。");
    else err("[WARNING] 'code' コマンドが見つかりません。VS Code を手動で起動してください。");
    const missing = aiGuidanceMissing(box);
    if (missing.length > 0) {
        const names = missing.join("・");
        err(
            `[WARNING] AI 向けの案内（${names} の、手順書 ${AI_GUIDE} を指す行）がありません。AI が SF-TOOLS の使い方を知らないまま作業します。`,
        );
        err(
            `[WARNING]   sf-tools/node_modules/@tama-create/sf-tools/templates/ の ${names} の行を、プロジェクトのルートの同じ名前のファイルに足して（ファイルがなければコピーして）、コミットしてください。`,
        );
    }
    if ((await deps.doctor()) !== 0)
        err("[WARNING] 手元の準備に、うまくいかないところがありました（上の表示を確認してください）。");
    // デバッグログ（自動の取り始め）: 取るなら、ランチャーの裏で取り続け、閉じたら後始末する
    let session = deps.log ? await deps.log(alias).catch(() => null) : null;
    // ランチャーの中で組織を切り替えたら、前の組織の取得を後始末して（TraceFlag を消す）、新しい組織で取り始める
    const orgSwitched = async () => {
        const next = await connectedAlias(box);
        if (next === null || next === alias || !deps.log) return;
        await session
            ?.leave()
            .catch((e: unknown) =>
                box.output.err(`[WARNING] 前の組織のデバッグログの後始末に失敗しました: ${String(e)}`),
            );
        alias = next;
        session = await deps.log(next).catch(() => null);
    };
    try {
        await deps.launcher(orgSwitched);
    } finally {
        await session?.leave();
    }
    return 0;
}
