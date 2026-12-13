/**
 * 「Salesforce CLI の新しい版があります」の知らせ（architecture.md 1.2 の 4・4.3）。自動では更新しない（更新は、人が sft update-cli を単独で動かす）。
 * 今の sf の版（sf --version の `@salesforce/cli/2.1.3`）と、npm の最新（npm view \@salesforce/cli version）を比べる。
 * npm への問い合わせは、24 時間に 1 回まで（記録のファイルに書く）。失敗したら 5 分は試さず、黙って知らせない。GitHub Actions では動かさない。
 * 記録: {"at": 時刻, "version": npm の最新}。失敗したときは {"failedAt": 時刻}。壊れていたら、確かめ直す
 *
 * @packageDocumentation
 */
import { isNewer, LOOKUP_TIMEOUT_MS, RETRY_MS } from "./new-version.ts";
import type { Toolbox } from "./toolbox.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** sf --version の出力から、版を取り出す（読めなければ null） */
export function sfVersionOf(output: string): string | null {
    return /@salesforce\/cli\/(\d+\.\d+\.\d+)/.exec(output)?.[1] ?? null;
}

/** 新しい版があれば、知らせの 1 行。なければ（確かめられないときも）null */
export async function cliUpdateNotice(box: Toolbox, stampFile: string, signal?: AbortSignal): Promise<string | null> {
    if (box.env("GITHUB_ACTIONS") === "true" || box.env("SFT_NO_UPDATE_CHECK") === "1") return null;
    const now = box.clock.now().getTime();
    let latest: string | null = null;
    try {
        const rec = JSON.parse(box.files.readText(stampFile)) as {
            at?: unknown;
            version?: unknown;
            failedAt?: unknown;
        };
        if (typeof rec.failedAt === "number" && now - rec.failedAt >= 0 && now - rec.failedAt < RETRY_MS) return null;
        if (typeof rec.at === "number" && typeof rec.version === "string" && now - rec.at >= 0 && now - rec.at < DAY_MS)
            latest = rec.version;
    } catch {
        // 記録がない・壊れている: 確かめ直す
    }
    if (latest === null) {
        const r = await box
            .run("npm", ["view", "@salesforce/cli", "version"], { timeoutMs: LOOKUP_TIMEOUT_MS, signal })
            .catch(() => null);
        if (r?.aborted) return null; // 中断は失敗ではない（記録しない）
        const v = r !== null && r.code === 0 ? r.stdout.trim() : "";
        latest = /^\d+\.\d+\.\d+$/.test(v) ? v : null;
        try {
            box.files.writeText(
                stampFile,
                JSON.stringify(latest === null ? { failedAt: now } : { at: now, version: latest }),
            );
        } catch {
            // 記録を書けなくても、知らせはする
        }
        if (latest === null) return null;
    }
    const s = await box.run("sf", ["--version"], { timeoutMs: 20_000 }).catch(() => null);
    const current = s !== null && s.code === 0 ? sfVersionOf(s.stdout) : null;
    if (current === null || !isNewer(latest, current)) return null;
    return `Salesforce CLI の新しい版があります（今 ${current} → ${latest}）。自動では更新しません。sft update-cli を、単独で動かしてください。`;
}
