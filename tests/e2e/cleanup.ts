// tests/e2e/cleanup.ts - e2e の一括の掃除（GitHub のテスト用リポジトリ・Salesforce のテスト用アプリと Apex クラス・ローカルのテスト用フォルダ）。
// 一覧と削除は remote.ts、管理用ログインは session.ts を通す。**削除の安全ガードを緩めないこと**（CLAUDE.md 2.4）:
//   ・実行前のガード（guards.ts の guardEnv）を通っていなければ、何も動かない（remote.ts の requireGuard）
//   ・消すのは、タイムスタンプ付きの決まった名前だけ（guards.ts の isTarget*）。ローカルは、名前に加えて、置き場所（親のフォルダ）も照合する
//   ・一覧の取得に失敗したのを「対象なし」と取り違えない。失敗として記録して、次へ進む（後始末を途中で止めないため）
import { basename, join } from "node:path";
import { isTargetApex, isTargetJwtDir, isTargetProject, isTargetTmp, isTier, tierAvailable } from "./guards.ts";
import {
    deleteApex,
    deleteEca,
    deletePage,
    deleteRepo,
    listTargetApex,
    listTargetEcas,
    listTargetPages,
    listTargetRepos,
    type RemoteCtx,
    requireGuard,
} from "./remote.ts";
import { type SessionCtx, sfAdminLogin } from "./session.ts";

/** ローカルのファイルの出入り（テストでは偽物にする） */
export type LocalFs = {
    /** 直下の名前の一覧（隠しファイルも含む）。フォルダでなければ空 */
    listDir: (path: string) => string[];
    /** リンクをたどらずに調べた種類。なければ missing */
    kind: (path: string) => "dir" | "symlink" | "file" | "missing";
    /** 自分が所有しているか（共有の一時フォルダ対策） */
    ownedByMe: (path: string) => boolean;
    /** 最後に変えてからの経過（分） */
    ageMinutes: (path: string) => number;
    /** フォルダを、中身ごと消す。失敗は例外 */
    removeRecursive: (path: string) => void;
};

export type CleanupCtx = RemoteCtx &
    SessionCtx & {
        fs: LocalFs;
        /** ホームのフォルダ（~/.sf-jwt の場所） */
        homeDir: string;
        /** 一時フォルダの置き場（TMPDIR。既定 /tmp） */
        tmpDir: string;
        /** いま実行中の e2e の一時フォルダ（E2E_TMP）。掃除の対象にしない */
        activeTmp?: string;
    };

export type CleanupMode = "list" | "delete";

/** 区切りを / にそろえ、末尾の / を除く（置き場所の照合用） */
const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** ローカルのテスト用フォルダの置き場（作業フォルダ・JWT の証明書・一時フォルダ） */
function localRoots(ctx: CleanupCtx): { work: string; jwt: string; tmp: string } {
    const root = ctx.env.E2E_HOME_ROOT ?? "";
    const owner = ctx.env.E2E_OWNER ?? "";
    return {
        // どちらかが空なら、置き場所なし（相対パスの「.」を、作業フォルダの置き場と取り違えない）
        work: root === "" || owner === "" ? "" : norm(join(root, owner)),
        jwt: norm(join(ctx.homeDir, ".sf-jwt")),
        tmp: norm(ctx.tmpDir),
    };
}

/** ローカルのテスト用フォルダ（作業フォルダ・JWT 用の証明書フォルダ・強制終了で残った一時ファイル）の一覧（フルパス） */
export function listTargetLocal(ctx: CleanupCtx): string[] {
    requireGuard(ctx);
    const roots = localRoots(ctx);
    const out: string[] = [];
    for (const n of roots.work === "" ? [] : ctx.fs.listDir(roots.work)) {
        const p = `${roots.work}/${n}`;
        if (isTargetProject(n) && ctx.fs.kind(p) === "dir") out.push(p);
    }
    for (const n of ctx.fs.listDir(roots.jwt)) {
        const p = `${roots.jwt}/${n}`;
        if (isTargetJwtDir(n) && ctx.fs.kind(p) === "dir") out.push(p); // シンボリックリンクは対象外
    }
    // 強制終了などで残った、一時ファイル・フォルダ（認証 URL を含む）。次のものは、対象外にする
    //   ・いま実行中の e2e の一時フォルダ ・新しいもの（E2E_TMP_MIN_AGE 分以内。既定 30。別の実行の途中かもしれない）
    //   ・自分が作ったものでないもの・シンボリックリンク（共有の一時フォルダ対策）
    // 空・数字でない値は、既定の 30（空を 0 と読むと、実行中の別の e2e の一時フォルダを、消してしまうため）
    const rawAge = ctx.env.E2E_TMP_MIN_AGE ?? "";
    const age = /^[0-9]+$/.test(rawAge) ? Number(rawAge) : 30;
    const active = ctx.activeTmp === undefined || ctx.activeTmp === "" ? null : norm(ctx.activeTmp);
    for (const n of ctx.fs.listDir(roots.tmp)) {
        const p = `${roots.tmp}/${n}`;
        if (!isTargetTmp(n)) continue;
        const kind = ctx.fs.kind(p);
        if (kind === "missing" || kind === "symlink" || !ctx.fs.ownedByMe(p)) continue;
        if (active !== null && p === active) continue;
        if (ctx.fs.ageMinutes(p) > age) out.push(p);
    }
    return out;
}

/**
 * ローカルのテスト用フォルダを 1 つ消す。名前が対象の形でなく、または、置き場所が決まった場所でなければ、消さずに例外。
 * JWT 用の証明書フォルダは、sft project create が作る中身（server.key / server.crt）だけのときに限り、消す。
 * ほかのファイルが入っているとき（e2e が作ったものではない可能性）は、消さずに false
 */
export async function deleteLocal(ctx: CleanupCtx, path: string): Promise<boolean> {
    requireGuard(ctx);
    const p = norm(path);
    const base = basename(p);
    const parent = p.slice(0, p.length - base.length).replace(/\/+$/, "");
    const roots = localRoots(ctx);
    const place = isTargetProject(base)
        ? roots.work
        : isTargetJwtDir(base)
          ? roots.jwt
          : isTargetTmp(base)
            ? roots.tmp
            : null;
    if (place === null || place === "" || parent !== place) throw new Error(`削除対象外のフォルダ名です: ${path}`);
    if (isTargetJwtDir(base)) {
        for (const f of ctx.fs.listDir(p)) {
            if (f !== "server.key" && f !== "server.crt") {
                ctx.log("ERROR", `  ${path} に、想定外のファイル（${f}）があるため、削除しません。`);
                return false;
            }
        }
    }
    try {
        ctx.fs.removeRecursive(p);
    } catch {
        throw new Error(`フォルダの削除に失敗しました: ${path}`);
    }
    return true;
}

/**
 * Salesforce 側の掃除（外部クライアントアプリ・Apex クラス）。管理用ログインは、呼び出し側で済ませておく（env.E2E_TIER の組織）。
 * 失敗したものがあれば false（ほかの掃除は止めずに続ける）
 */
export async function cleanupSalesforce(
    ctx: CleanupCtx,
    mode: CleanupMode,
    hello: string,
    helloTest: string,
): Promise<boolean> {
    let ok = true;
    const ecas = await listTargetEcas(ctx);
    if (ecas === null) {
        ctx.log(
            "ERROR",
            "  Salesforce: 外部クライアントアプリの一覧を取得できませんでした（対象の有無を判断できません）。",
        );
        ok = false;
    } else if (ecas.length === 0) {
        ctx.log("INFO", "  Salesforce: 対象の外部クライアントアプリはありません。");
    } else {
        for (const name of ecas) {
            ctx.log("INFO", `  Salesforce: ${name}`);
            if (mode !== "delete") continue;
            if (!(await deleteEca(ctx, name))) {
                ctx.log("ERROR", `  Salesforce: ${name} の削除（deploy）に失敗しました。`);
                ok = false;
                continue;
            }
            // 消えたかは、一覧の再取得で確認する（再取得に失敗した場合も、削除できたとはみなさない）
            const after = await listTargetEcas(ctx);
            if (after === null) {
                ctx.log(
                    "ERROR",
                    `  Salesforce: ${name} の削除後の一覧を取得できませんでした（削除できたか確認できません）。`,
                );
                ok = false;
            } else if (after.includes(name)) {
                ctx.log("ERROR", `  Salesforce: ${name} を削除できませんでした。`);
                ok = false;
            }
        }
    }

    // pull の確認用のページ（途中で止まって残った場合のため）
    const pages = await listTargetPages(ctx);
    if (pages === null) {
        ctx.log("ERROR", "  Salesforce: ページの一覧を取得できませんでした（対象の有無を判断できません）。");
        ok = false;
    } else
        for (const name of pages) {
            ctx.log("INFO", `  Salesforce: ページ ${name}`);
            if (mode === "delete" && !(await deletePage(ctx, name))) {
                ctx.log("ERROR", `  Salesforce: ${name} の削除に失敗しました。`);
                ok = false;
            }
        }

    // Apex クラス（Hello World。途中で止まって残った場合のため）
    const apex = await listTargetApex(ctx, hello, helloTest);
    if (apex === null) {
        ctx.log("ERROR", "  Salesforce: Apex クラスの一覧を取得できませんでした（対象の有無を判断できません）。");
        ok = false;
    } else if (apex.length === 0) {
        ctx.log("INFO", "  Salesforce: 対象の Apex クラスはありません。");
    } else {
        for (const name of apex) ctx.log("INFO", `  Salesforce: Apex クラス ${name}`);
        if (mode === "delete") {
            if (!(await deleteApex(ctx, apex))) {
                ctx.log("ERROR", "  Salesforce: Apex クラスの削除（deploy）に失敗しました。");
                ok = false;
            } else {
                const after = await listTargetApex(ctx, hello, helloTest);
                if (after === null) {
                    ctx.log(
                        "ERROR",
                        "  Salesforce: Apex クラスの削除後の一覧を取得できませんでした（削除できたか確認できません）。",
                    );
                    ok = false;
                } else if (after.length > 0) {
                    ctx.log("ERROR", "  Salesforce: Apex クラスを削除できませんでした。");
                    ok = false;
                }
            }
        }
    }
    return ok;
}

/** 一括の掃除。mode = list（一覧のみ。何も消さない）/ delete（消す）。失敗が残ったら false */
export async function cleanupAll(
    ctx: CleanupCtx,
    mode: CleanupMode,
    hello = "SfToolsE2eHello",
    helloTest = "SfToolsE2eHelloTest",
): Promise<boolean> {
    requireGuard(ctx);
    if (!isTargetApex(hello) || !isTargetApex(helloTest)) throw new Error("掃除の対象外の Apex クラス名です。");
    let ok = true;
    ctx.log("HEADER", `e2e の掃除（${mode}）`);

    // GitHub（一覧の取得に失敗したときは「対象なし」とみなさず、失敗として記録して次へ進む）
    const owner = ctx.env.E2E_OWNER ?? "";
    const repos = await listTargetRepos(ctx);
    if (repos === null) {
        ctx.log("ERROR", "  GitHub: リポジトリの一覧を取得できませんでした（対象の有無を判断できません）。");
        ok = false;
    } else if (repos.length === 0) {
        ctx.log("INFO", "  GitHub: 対象のリポジトリはありません。");
    } else {
        for (const name of repos) {
            ctx.log("INFO", `  GitHub: ${owner}/${name}`);
            if (mode !== "delete") continue;
            try {
                await deleteRepo(ctx, name);
            } catch (e) {
                ctx.log("ERROR", `  GitHub: ${e instanceof Error ? e.message : String(e)}`);
                ok = false;
            }
        }
    }

    // Salesforce（管理用ログインに失敗しても、ほかの掃除（ローカル）は止めずに続ける）。
    //   main の組織と、鍵一式にある staging・develop の組織を、順に掃除する（sft project create が、段階ごとにアプリを作るため）
    for (const tier of ["main", "staging", "develop"]) {
        if (!isTier(tier) || (tier !== "main" && !tierAvailable(ctx.env, tier))) continue;
        if (tier !== "main") ctx.log("INFO", `  Salesforce（${tier} の組織）:`);
        const tierCtx: CleanupCtx = { ...ctx, env: { ...ctx.env, E2E_TIER: tier } };
        try {
            await sfAdminLogin(tierCtx, tier);
        } catch {
            ctx.log(
                "ERROR",
                `  Salesforce: ${tier} の組織への管理用ログインに失敗したため、Salesforce の掃除（アプリ・Apex クラス）を行えませんでした。`,
            );
            ok = false;
            continue;
        }
        if (!(await cleanupSalesforce(tierCtx, mode, hello, helloTest))) ok = false;
    }

    // ローカル
    const local = listTargetLocal(ctx);
    if (local.length === 0) {
        ctx.log("INFO", "  ローカル: 対象のフォルダはありません。");
    } else {
        for (const d of local) {
            ctx.log("INFO", `  ローカル: ${d}`);
            if (mode !== "delete") continue;
            try {
                if (!(await deleteLocal(ctx, d))) ok = false;
            } catch (e) {
                ctx.log("ERROR", `  ローカル: ${e instanceof Error ? e.message : String(e)}`);
                ok = false;
            }
        }
    }
    return ok;
}
