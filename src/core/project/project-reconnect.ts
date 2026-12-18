/**
 * sft project reconnect <main|staging|develop>: 1 つの段階の接続先（Salesforce 組織）を付け替える（管理者向け）。
 * 「お試しで Sandbox に入れた → 本番に入れる」「組織を作り直した」ときなどに、1 つの段階の接続先だけを、外部クライアントアプリの
 * 自動作成まで含めて、やり直す。段階（ブランチ）は増やさない（増やすのは add-tier。鍵・ユーザー名だけの更新は update-secret）。
 * 流れ:
 *   1. 段階が main（prod も main）/ staging / develop 以外・force-* でない・origin が GitHub でないときは止める。
 *      staging / develop は、sf-tools/config/branches.txt にその行がなければ止める
 *   2. いまの接続（Variables のログイン先・種類・ユーザー・組織名・組織 ID）を表示し、管理者向けの警告 → gh の認証ユーザーが
 *      オーナー（組織なら有効な管理者）か → 「付け替えますか？」（いいえは止める。Actions の上でも省かない）
 *   3. ~/.sf-jwt/<リポジトリ名>/server.key・server.crt のどちらかがなければ止める
 *   4. registerJwtSecretEca（eca.ts）: ログイン → 種類の確認（本番は main のみ）→ アプリの作成 → 鍵の取得 → JWT の接続テスト → 登録
 *   5. 以前の組織 ID と新しい組織 ID が両方あって違うときは、以前の組織にアプリ SF_TOOLS_<名前> が残ることと、削除の場所を表示する
 *      （自動では消さない）。以前の組織 ID が保存されていなかったときは、確認を促す INFO を表示する
 * 途中で止まったときに残るもの（自動では戻さない）: deploy のあとで止まると新しい組織にアプリが残る。登録は 1 つずつ行うため、
 * 途中で止まると新旧の値が混ざる（もう一度 reconnect を実行してそろえる）
 * 終了コード: 0 = OK / 1 = 止めた / 20 = AI 操作の確認待ち
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { contentLines } from "../shared/branches.ts";
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { linkedKeyPath } from "./create-state.ts";
import { type EcaDeps, EcaStop, type EcaTarget, ecaName, registerJwtSecretEca } from "./eca.ts";
import { orgKindLabel } from "./project-status.ts";
import { ghOwnerProblem } from "./update-secret.ts";

/** reconnect が使う部品（ECA の部品に、フォルダ名とホームを足したもの） */
export type ReconnectDeps = EcaDeps & { folderName: string; home: string };

const TIERS: Record<string, Pick<EcaTarget, "tier" | "suffix" | "label" | "alias">> = {
    main: { tier: "main", suffix: "PROD", label: "メイン組織", alias: "prod" },
    prod: { tier: "main", suffix: "PROD", label: "メイン組織", alias: "prod" },
    staging: { tier: "staging", suffix: "STG", label: "ステージング組織", alias: "staging" },
    develop: { tier: "develop", suffix: "DEV", label: "開発組織", alias: "develop" },
};

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

async function reconnect(args: readonly string[], box: Toolbox, deps: ReconnectDeps, ask: Ask): Promise<number> {
    const err = (l: string) => box.output.err(l);
    const rest = args.filter((a) => a !== "-v" && a !== "--verbose");
    if (rest.length !== 1)
        throw new Stop(1, "reconnect には、main・staging・develop のいずれかを 1 つ指定してください。");
    const t = TIERS[rest[0] ?? ""];
    if (t === undefined) throw new Stop(1, "reconnect には、main・staging・develop のいずれかを指定してください。");
    err(`[HEADER] 接続先の付け替え: ${rest[0]}`);

    // 1. リポジトリ・段階の確認
    if (!deps.folderName.startsWith("force-")) throw new Stop(1, "force-* ディレクトリ内で実行してください。");
    const origin = await originRepo(box);
    if (origin.kind !== "ok") throw new Stop(1, "origin から GitHub のリポジトリを特定できません。");
    const repo = `${origin.owner}/${origin.repo}`;
    if (t.tier !== "main") {
        let lines: string[] = [];
        try {
            lines = contentLines(box.files.readText("sf-tools/config/branches.txt"));
        } catch {
            lines = [];
        }
        if (!lines.includes(t.tier))
            throw new Stop(1, `${t.tier} は、branches.txt にありません（段階を増やすときは add-tier ${t.tier}）。`);
    }

    // 2. いまの接続を表示し、確認する
    const variable = async (name: string) => {
        const r = await box.run("gh", ["variable", "get", name, "-R", repo]).catch(() => null);
        return r !== null && r.code === 0 ? r.stdout.replace(/\r/g, "").trim() : "";
    };
    const oldUrl = await variable(`SF_INSTANCE_URL_${t.suffix}`);
    const oldUser = await variable(`SF_USERNAME_${t.suffix}`);
    const oldKind = await variable(`SF_ORG_KIND_${t.suffix}`);
    const oldId = await variable(`SF_ORG_ID_${t.suffix}`);
    const oldName = await variable(`SF_ORG_NAME_${t.suffix}`);
    err("");
    err(`  リポジトリ : ${repo}`);
    err(`  段階       : ${t.tier}`);
    err("  いまの接続 :");
    if (oldUrl !== "" || oldUser !== "") {
        err(`      ログイン先 : ${oldUrl || "（未設定）"}`);
        err(`      種類       : ${orgKindLabel(oldKind || "unknown")}`);
        err(`      ユーザー   : ${oldUser || "（未設定）"}`);
        err(`      組織       : ${oldName || "（未確認）"}${oldId !== "" ? `（ID ${oldId}）` : ""}`);
    } else err("      （未接続）");
    err("");
    // 管理者向けの警告と確認（CLAUDE.md 2.4）。Actions の上でも省かない（Actions で動かす想定がない）
    for (const l of [
        "!!  このコマンドは管理者専用です",
        "    接続先（Secrets / Variables）が書き換わります",
        "    管理者以外は、実行しないでください",
        "",
    ])
        err(l);
    err(`[WARNING] この段階（${t.tier}）の接続先を、付け替えます。Secrets / Variables が、まとめて更新されます。`);
    const owner = await ghOwnerProblem(box, origin.owner);
    if (owner !== null) throw new Stop(1, owner);
    const a = await ask("", "  付け替えますか？");
    if (a === "need") throw new Stop(20, "");
    if (a !== "yes") throw new Stop(1, "中断しました。");

    // 3. 鍵と証明書
    const jwtDir = `${deps.home}/.sf-jwt/${origin.repo}`;
    const linked = linkedKeyPath(box, deps.home, origin.repo);
    if (linked !== null) throw new Stop(1, `鍵の置き場所がリンクです。実体のフォルダにしてください: ${linked}`);
    for (const [file, what] of [
        ["server.key", "秘密鍵"],
        ["server.crt", "証明書"],
    ] as const)
        if (!box.files.exists(`${jwtDir}/${file}`)) throw new Stop(1, `${what}が見つかりません: ${jwtDir}/${file}`);

    // 4. ログイン → 種類の確認 → アプリの作成 → 登録
    const info = await registerJwtSecretEca(box, deps, ask, {
        ...t,
        repo,
        keyFile: `${jwtDir}/server.key`,
        certFile: `${jwtDir}/server.crt`,
    });

    // 5. 古い組織に残るもの（自動では消さない）
    err("");
    const app = ecaName(origin.repo);
    const newId = info?.id ?? "";
    if (oldId !== "" && newId !== "" && oldId !== newId) {
        err(
            `[WARNING] 古い組織（${oldName || "名前なし"} / ID ${oldId}）には、以前の接続に使った外部クライアントアプリ「${app}」が、残っています（自動では、削除しません）。`,
        );
        err("[INFO]   不要であれば、その組織の「設定」→「外部クライアントアプリ マネージャ」で、削除してください。");
    } else if (oldId === "")
        err(
            `[INFO] 以前の接続先の組織 ID は、保存されていませんでした。古い組織に、以前の接続に使った外部クライアントアプリ「${app}」が残っていないか、必要なら、確認してください。`,
        );
    err(`[SUCCESS] 付け替えが完了しました: ${t.tier}`);
    err("[INFO] いまの接続を見る: sft project status");
    return 0;
}

/** sft project reconnect の本体。1 つの段階の接続先を付け替える。終了コードを返す */
export async function runProjectReconnect(
    args: readonly string[],
    box: Toolbox,
    deps: ReconnectDeps,
    ask: Ask,
): Promise<number> {
    try {
        return await reconnect(args, box, deps, ask);
    } catch (e) {
        if (!(e instanceof Stop) && !(e instanceof EcaStop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
