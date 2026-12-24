/**
 * 「SF-TOOLS の新しい版があります（今 1.3.0 → 1.4.0）」の知らせ（architecture.md 4.3・6.1）。ここでは知らせるだけ（force-* の版は固定する: architecture.md 4.2。上げるのは管理者。上がった版にパソコンの sft をそろえるのは self-update.ts）。
 * npm への問い合わせは、24 時間に 1 回まで（結果を、記録のファイルに書く）。問い合わせに失敗したら、黙って知らせない（通信できない場所で、止めない）。
 * 比べる札: 今の版が試しの版（1.4.0-dev.N など、- を含む）なら next、そうでなければ latest。GitHub Actions では動かさない（CI の邪魔をしない）。
 * ソースから動かした開発中の版（0.0.0-dev.*）は、比べない
 * 記録: {"at": 確かめた時刻（ミリ秒）, "tag": 札, "version": その札の版}。失敗したときは {"failedAt": 時刻}（5 分は、もう試さない）。壊れていたら、確かめ直す。
 *
 * @packageDocumentation
 */
import type { Toolbox } from "./toolbox.ts";

const PACKAGE = "@tama-create/sf-tools";
const DAY_MS = 24 * 60 * 60 * 1000;
/** 失敗の後に、もう試さない時間。短い（遅い通信の一度の失敗で、1 時間も知らせを止めない） */
export const RETRY_MS = 5 * 60 * 1000;
/** npm view の上限。遅い通信（実機で 7〜12 秒）でも終わらせる。起動は待たせない（呼ぶ側が、先に進む。start.ts） */
export const LOOKUP_TIMEOUT_MS = 20_000;

/** 新しい版の知らせが使う部品（今の版・npm への問い合わせ・記録のファイルなど） */
export type NewVersionDeps = {
    /** 今の sft の版 */
    current: string;
    /** 記録のファイル */
    stampFile: string;
    /** 中断（起動が先に進んだら、問い合わせを止める。止めた場合は、失敗として記録しない） */
    signal?: AbortSignal;
};

type Parsed = { nums: number[]; pre: (number | string)[] | null };

function parse(v: string): Parsed | null {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
    if (!m) return null;
    const pre = m[4] === undefined ? null : m[4].split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p));
    return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre };
}

/** a が b より新しいか（semver。読めない版は、新しいとしない） */
export function isNewer(a: string, b: string): boolean {
    const x = parse(a);
    const y = parse(b);
    if (!x || !y) return false;
    for (let i = 0; i < 3; i++)
        if ((x.nums[i] as number) !== (y.nums[i] as number)) return (x.nums[i] as number) > (y.nums[i] as number);
    if (x.pre === null || y.pre === null) return x.pre === null && y.pre !== null; // 正式な版は、試しの版より新しい
    for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
        const p = x.pre[i];
        const q = y.pre[i];
        if (p === undefined) return false;
        if (q === undefined) return true;
        if (p === q) continue;
        if (typeof p === "number" && typeof q === "number") return p > q;
        if (typeof p === "number") return false; // 数字は、文字より小さい
        if (typeof q === "number") return true;
        return p > q;
    }
    return false;
}

/**
 * npm の --json の出力を読む。npm 12 は、値が 1 つでも配列に包んで返す（npm 11 までは、そのまま）ため、
 * 要素が 1 つの配列は、中身を返す。JSON でなければ例外
 */
export function npmJson(stdout: string): unknown {
    const v: unknown = JSON.parse(stdout);
    return Array.isArray(v) && v.length === 1 ? v[0] : v;
}

/** npm view の dist-tags の出力から、札の版を取り出す */
function tagVersion(stdout: string, tag: string): string | null {
    try {
        const v = (npmJson(stdout) as Record<string, unknown>)[tag];
        return typeof v === "string" && parse(v) ? v : null;
    } catch {
        return null;
    }
}

/** 新しい版があれば、知らせの 1 行。なければ（問い合わせに失敗したときも）null */
export async function newVersionNotice(box: Toolbox, deps: NewVersionDeps): Promise<string | null> {
    if (box.env("GITHUB_ACTIONS") === "true" || box.env("SFT_NO_UPDATE_CHECK") === "1") return null;
    if (/^0\.0\.0-dev/.test(deps.current)) return null; // ソースから動かした開発中の版は、比べない
    const tag = deps.current.includes("-") ? "next" : "latest";
    const now = box.clock.now().getTime();
    let latest: string | null = null;
    try {
        const rec = JSON.parse(box.files.readText(deps.stampFile)) as {
            at?: unknown;
            tag?: unknown;
            version?: unknown;
            failedAt?: unknown;
        };
        // 問い合わせに失敗した直後（RETRY_MS の間）は、もう一度試さない（通信できない場所で、毎回待たせない）
        if (typeof rec.failedAt === "number" && now - rec.failedAt >= 0 && now - rec.failedAt < RETRY_MS) return null;
        if (
            rec.tag === tag &&
            typeof rec.at === "number" &&
            typeof rec.version === "string" &&
            now - rec.at >= 0 &&
            now - rec.at < DAY_MS
        )
            latest = rec.version;
    } catch {
        // 記録がない・壊れている: 確かめ直す
    }
    if (latest === null) {
        const r = await box
            .run("npm", ["view", PACKAGE, "dist-tags", "--json"], { timeoutMs: LOOKUP_TIMEOUT_MS, signal: deps.signal })
            .catch(() => null);
        if (r?.aborted) return null; // 中断は失敗ではない（記録しない）
        latest = r !== null && r.code === 0 ? tagVersion(r.stdout, tag) : null;
        try {
            box.files.writeText(
                deps.stampFile,
                JSON.stringify(latest === null ? { failedAt: now } : { at: now, tag, version: latest }),
            );
        } catch {
            // 記録を書けなくても、知らせはする
        }
        if (latest === null) return null;
    }
    return isNewer(latest, deps.current)
        ? `SF-TOOLS の新しい版があります（今 ${deps.current} → ${latest}）。自動では入れ替えません。版を上げるのは、管理者の操作です（sft project upgrade。管理者に頼んでください）。`
        : null;
}
