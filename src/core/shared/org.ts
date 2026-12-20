/**
 * 組織の特定と種類の確認。
 * sf は、渡された道具の箱だけで呼ぶ（7.2）。共有環境・本番へのローカルからのリリースを止める番人なので、
 * 「確かめられないときは、止める側に倒す」（種類を確認できない組織は、本番と同じく、ローカルからは実行させない）
 *
 * @packageDocumentation
 */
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

/** ローカルからのリリースの保護: 0 = してよい（sandbox・developer・trial）/ 1 = 本番 / 2 = 種類を確認できない */
export async function orgLocalReleaseCheck(box: Toolbox, alias: string): Promise<0 | 1 | 2> {
    const kind = orgKind(await readOrgInfo(box, alias));
    if (kind === "production") return 1;
    if (kind === "unknown") return 2;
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
