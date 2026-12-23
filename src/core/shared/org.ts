/**
 * 組織の特定と種類の確認。
 * sf は、渡された道具の箱だけで呼ぶ（7.2）。共有環境・本番へのローカルからのリリースを止める番人なので、
 * 「確かめられないときは、止める側に倒す」（種類を確認できない組織は、本番と同じく、ローカルからは実行させない）
 * 共有の組織（本番・staging・develop）かどうかは、エイリアスの名前ではなく、組織 ID で見分ける（sft project が GitHub の Variable
 * SF_ORG_ID_PROD・SF_ORG_ID_STG・SF_ORG_ID_DEV に保存した ID と比べる）。守るのは、SF-TOOLS を使う場合だけ（ほかの道具は範囲外）
 *
 * @packageDocumentation
 */
import { originRepo } from "./origin.ts";
import type { Toolbox } from "./toolbox.ts";

/** 組織の情報（ID・名前・Sandbox か・エディション・試用期限） */
export type OrgInfo = { id: string; name: string; isSandbox: string; edition: string; trialExpires: string };

/** 組織の種類。unknown = 確認できない */
export type OrgKind = "production" | "sandbox" | "developer" | "trial" | "unknown";

function text(value: unknown): string {
    return value === undefined || value === null ? "" : String(value);
}

/** sf data query の JSON から、組織の情報を取り出す。status が 0 以外・JSON でない・Id と IsSandbox がないときは null */
export function parseOrgInfo(json: string): OrgInfo | null {
    let data: { status?: unknown; result?: { records?: Record<string, unknown>[] } };
    try {
        data = JSON.parse(json);
    } catch {
        return null;
    }
    if (data.status !== undefined && data.status !== null && String(data.status) !== "0") return null;
    const rec = data.result?.records?.[0];
    if (!rec) return null;
    const info: OrgInfo = {
        id: text(rec.Id),
        name: text(rec.Name),
        isSandbox: text(rec.IsSandbox),
        edition: text(rec.OrganizationType),
        trialExpires: text(rec.TrialExpirationDate),
    };
    return info.id !== "" && info.isSandbox !== "" ? info : null;
}

/** 種類を決める。情報がなければ unknown */
export function orgKind(info: OrgInfo | null): OrgKind {
    if (!info || info.id === "" || info.isSandbox === "") return "unknown";
    if (info.isSandbox === "true") return "sandbox";
    if (info.edition.includes("Developer")) return "developer";
    if (info.trialExpires !== "") return "trial";
    if (info.edition === "") return "unknown";
    return "production";
}

/** 組織（エイリアス）の情報を、sf data query で読む。読めなければ null */
export async function readOrgInfo(box: Toolbox, alias: string): Promise<OrgInfo | null> {
    const r = await box
        .run("sf", [
            "data",
            "query",
            "--query",
            "SELECT Id, Name, IsSandbox, OrganizationType, TrialExpirationDate FROM Organization LIMIT 1",
            "--target-org",
            alias,
            "--json",
        ])
        .catch(() => null);
    if (r === null || r.code !== 0) return null;
    return parseOrgInfo(r.stdout);
}

/** 組織の URL（My Domain）だけで、本番でないと分かるか（Salesforce が種類ごとに分けたドメイン。会社が選べる部分では判定しない） */
export function isNonProductionUrl(url: string): boolean {
    return /^https:\/\/[A-Za-z0-9-]+\.(sandbox|develop|scratch|trailblaze)\.my\.salesforce\.com(\/|$)/i.test(url);
}

/** 共有の組織（本番・staging・develop）の組織 ID を保存してある、GitHub の Variable の名前（sft project が登録する） */
const SHARED_ORG_ID_VARIABLES: readonly string[] = ["SF_ORG_ID_PROD", "SF_ORG_ID_STG", "SF_ORG_ID_DEV"];

/** 共有の組織の ID の読み取り結果（1 回の起動につき 1 回だけ読む。失敗の警告も 1 回だけ） */
const sharedIdCache = new WeakMap<Toolbox, Promise<string[] | null>>();

async function readSharedOrgIds(box: Toolbox): Promise<string[] | null> {
    const o = await originRepo(box);
    if (o.kind !== "ok") return null; // GitHub のプロジェクトでなければ、照らし合わせる相手がない（警告もしない）
    const r = await box
        .run("gh", ["variable", "list", "-R", `${o.owner}/${o.repo}`, "--json", "name,value"])
        .catch(() => null);
    let rows: unknown = null;
    if (r !== null && r.code === 0) {
        try {
            rows = JSON.parse(r.stdout);
        } catch {
            rows = null;
        }
    }
    if (!Array.isArray(rows)) {
        box.output.err(
            "[WARNING] 共有の組織（本番・staging・develop）かどうかを、GitHub の設定から確認できませんでした（gh のログインや通信を確かめてください）。組織の名前と種類だけで判定します。",
        );
        return null;
    }
    return (rows as { name?: unknown; value?: unknown }[])
        .filter((v) => typeof v.name === "string" && SHARED_ORG_ID_VARIABLES.includes(v.name))
        .map((v) => text(v.value).trim())
        .filter((v) => v !== "");
}

/** 共有の組織（本番・staging・develop）の組織 ID の一覧。確認できなければ null（GitHub のプロジェクトでない場合も null） */
export function sharedOrgIds(box: Toolbox): Promise<string[] | null> {
    let p = sharedIdCache.get(box);
    if (p === undefined) {
        p = readSharedOrgIds(box);
        sharedIdCache.set(box, p);
    }
    return p;
}

/** 組織 ID が同じか。Salesforce の ID は、先頭の 15 文字（大文字と小文字を区別する）が同じなら同じ組織 */
function sameOrgId(a: string, b: string): boolean {
    return a.length >= 15 && b.length >= 15 && a.slice(0, 15) === b.slice(0, 15);
}

/** 共有の組織（本番・staging・develop）か。組織 ID が、GitHub の SF_ORG_ID_* と同じかで見分ける。GitHub から読めなければ false（警告を 1 回出す） */
export async function isSharedOrg(box: Toolbox, info: OrgInfo): Promise<boolean> {
    const ids = await sharedOrgIds(box);
    return ids?.some((id) => sameOrgId(id, info.id)) ?? false;
}

/**
 * ローカルからのリリースの保護: 0 = してよい（自分用の sandbox・developer・trial）/ 1 = 本番 / 2 = 種類を確認できない /
 * 3 = 共有の組織（組織 ID が、GitHub の SF_ORG_ID_*（本番・staging・develop）と同じ。エイリアスの名前は見ない）。
 * GitHub から ID を読めないときは、名前と種類だけの判定に戻す（警告を 1 回出す。止めると、通信のない場所で開発できなくなるため）
 */
export async function orgLocalReleaseCheck(box: Toolbox, alias: string): Promise<0 | 1 | 2 | 3> {
    const info = await readOrgInfo(box, alias);
    const kind = orgKind(info);
    if (kind === "production") return 1;
    if (kind === "unknown" || info === null) return 2;
    if (!isRealGithubActions(box) && (await isSharedOrg(box, info))) return 3;
    return 0;
}

/**
 * 本物の GitHub Actions 上か。GITHUB_ACTIONS=true は、手元で 1 つ設定すれば誰でも通れる。本番・共有環境の拒否と確認の省略が、
 * その 1 つだけで外れると、手元の誤操作や、AI が確認を迂回する手段になる。
 * そのため、ランナーが一緒に必ず設定する値（GITHUB_RUN_ID・GITHUB_REPOSITORY・GITHUB_WORKFLOW・RUNNER_OS）もそろっているときだけ、
 * Actions 上とみなす。守れるのは、手元の誤操作と、うっかりの迂回まで（意図した偽装は防げない。本当の守りは、本番・共有環境の認証情報が
 * GitHub Secrets にだけあること）
 */
export function isRealGithubActions(box: Toolbox): boolean {
    if (box.env("GITHUB_ACTIONS") !== "true") return false;
    if (!/^[0-9]+$/.test(box.env("GITHUB_RUN_ID") ?? "")) return false;
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(box.env("GITHUB_REPOSITORY") ?? "")) return false;
    return (box.env("GITHUB_WORKFLOW") ?? "") !== "" && (box.env("RUNNER_OS") ?? "") !== "";
}

/**
 * 接続先の組織のエイリアスを決める。優先順位: 引数 > 環境変数 SF_TARGET_ORG > sf org display の alias。
 * sf org display は、一時的に失敗することがあるため、特定できなければ待ってやり直す
 * （SF_TOOLS_ORG_DISPLAY_TRIES・SF_TOOLS_ORG_DISPLAY_WAIT。既定 3 回・2 秒）。特定できなければ null（応答の要点は、WARNING で残す）
 */
export async function getTargetOrg(box: Toolbox, explicit: string): Promise<string | null> {
    if (explicit !== "") return explicit;
    const fromEnv = box.env("SF_TARGET_ORG") ?? "";
    if (fromEnv !== "") return fromEnv;
    const tries = Math.max(1, Number.parseInt(box.env("SF_TOOLS_ORG_DISPLAY_TRIES") ?? "3", 10) || 3);
    const waitSec = Number.parseInt(box.env("SF_TOOLS_ORG_DISPLAY_WAIT") ?? "2", 10);
    let cause = "";
    for (let i = 1; i <= tries; i++) {
        const r = await box.run("sf", ["org", "display", "--json"]).catch(() => null);
        const out = r?.stdout ?? "";
        try {
            const data = JSON.parse(out) as { result?: { alias?: unknown }; message?: unknown };
            const alias = text(data.result?.alias);
            if (alias !== "" && alias !== "null") return alias;
            cause = text(data.message).split("\n")[0]?.slice(0, 200) ?? "";
        } catch {
            cause = "";
        }
        if (i < tries) await box.clock.sleep((Number.isNaN(waitSec) ? 2 : waitSec) * 1000);
    }
    box.output.err(
        `[WARNING] sf org display で、接続先を取得できませんでした（${tries} 回試行）。sf の応答: ${cause === "" ? "（応答なし）" : cause}`,
    );
    return null;
}
