/**
 * sft（引数なし・force-* の中）の起動の準備。bin/sf-start.sh の移し先（doc/design/rebuild-design.md 2 章: 「組織に接続し、手元の準備をして、ランチャーを開く」）。
 *   1. 接続の確認: .sf/config.json があり、やり直しの指定（forceRelogin）がなければ、sf org display --json。エイリアスが取れ、組織 ID が
 *      00D で始まれば接続済み（ログインを省く）。connectedStatus が認証の期限切れ・取り消しなら、WARNING でログインし直す。
 *      sf の失敗・JSON でないときは、未接続として扱う。通信の失敗など、ほかの connectedStatus は接続済みとして進む
 *   2. 未接続（またはやり直し）のログイン（loginOrg）: エイリアスの入力（空は聞き直し・q と入力の終わりで中断）→
 *      sf alias unset vscodeOrg（失敗は無視）→ ログイン先の選択（login-url.ts。環境変数 SF_INIT_LOGIN_URL_START で指定できる）→
 *      sf org logout（失敗は無視）→ sf org login web --set-default（ブラウザ。失敗したら中断し、設定ファイルは書かない）
 *   3. .sf/config.json（{"target-org": エイリアス}）と .sfdx/sfdx-config.json（{"defaultusername": エイリアス}）を書く。
 *      VS Code（code .）を起動する（なければ WARNING）。AI 向けの案内（CLAUDE.md の「\@<手順書>」・AGENTS.md の
 *      「<手順書>」。手順書は sf-tools/node_modules/\@tama-create/sf-tools/doc/ai-dev-loop.md）がなければ WARNING（ファイルは書き換えない。未コミットの変更を作らないため）
 *   4. 手元の準備（sft doctor。今の sf-refresh.sh の代わり。裏ではなく、ランチャーの前に動かす。失敗しても WARNING で進む）
 *   5. デバッグログの自動の取り始め（log-session.ts の beginLog。答えがなければ聞く。取るなら、ランチャーの裏で取り続ける）
 *   6. ランチャーを開く。中で組織を切り替えたら、デバッグログを新しい組織に移す（前の組織は leave、新しい組織で取り始め）。
 *      閉じたら、デバッグログの後始末（leave）。終了コードは、ランチャーによらず 0（中断・ログインの失敗は 1）
 * なくしたもの: sf-tools の git pull と、24 時間ごとの CLI の自動の更新（版の固定・人が sft update-cli を動かす: 設計 1.2 の 5・2.4）。更新の「知らせ」だけは、src/commands/start.ts が起動時に出す。
 *   WSL の wslview の補い（WSL は force-* の対象外: CLAUDE.md 4.1）。
 * sf の確認は、シェル版の sf-refresh.sh と同じく、doctor が毎回確かめる（Java は 24 時間省く）
 *
 * @packageDocumentation
 */

import type { LogSession } from "../log/log-session.ts";
import type { LoginUrlPrompts } from "../project/login-url.ts";
import { chooseLoginUrl } from "../project/login-url.ts";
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

/** sf の出力が、保存した認証の期限切れ・取り消しを示すか（lib/org.sh の org_is_auth_expired と同じ） */
export function isAuthExpired(text: string): boolean {
    return /expired access\/refresh token|invalid_grant|RefreshTokenAuthError/.test(text);
}

/** 接続済みなら、そのエイリアス。未接続・期限切れなら null */
export async function connectedAlias(box: Toolbox): Promise<string | null> {
    const r = await box.run("sf", ["org", "display", "--json"]).catch(() => null);
    if (r === null) return null;
    let data: { result?: { alias?: unknown; id?: unknown; connectedStatus?: unknown } };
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
    box.output.err(`[INFO] 組織 (${alias}) に接続済みです。`);
    return alias;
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
        tier: "main",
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
    err("[INFO] ブラウザでログインして接続を許可してください...");
    await box.run("sf", ["org", "logout", "--target-org", alias, "--no-prompt"]).catch(() => null);
    // ブラウザでのログイン。応答は、そのまま画面に流す（ブラウザが開かないときの URL の案内を見せるため）
    const login = await box
        .run("sf", ["org", "login", "web", "--set-default", "--alias", alias, "--instance-url", chosen.url], {
            onChunk: (text) => box.output.err(text.replace(/\n$/, "")),
        })
        .catch(() => null);
    if (login === null || login.code !== 0) {
        err(`[ERROR] Salesforce へのログインに失敗しました（エイリアス: ${alias}）。`);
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
    box.files.writeText(".sf/config.json", `${JSON.stringify({ "target-org": alias })}\n`);
    box.files.writeText(".sfdx/sfdx-config.json", `${JSON.stringify({ defaultusername: alias })}\n`);
}

/** AI 向けの手順書（固定した版と一緒に入る） */
const AI_GUIDE = "sf-tools/node_modules/@tama-create/sf-tools/doc/ai-dev-loop.md";

function aiGuidanceMissing(box: Toolbox): string[] {
    const has = (path: string, needle: string) => {
        try {
            return box.files.exists(path) && box.files.readText(path).includes(needle);
        } catch {
            return false;
        }
    };
    const missing: string[] = [];
    if (!has("CLAUDE.md", `@${AI_GUIDE}`)) missing.push("CLAUDE.md");
    if (!has("AGENTS.md", AI_GUIDE)) missing.push("AGENTS.md");
    return missing;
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
            `[WARNING] AI 向けの案内（${names} の、手順書 ${AI_GUIDE} を指す行）がありません。AI が sf-tools の使い方を知らないまま作業します。`,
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
    // （シェル版は、sf-switch-org.sh が sf-start.sh を動かし直して、同じことになる）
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
