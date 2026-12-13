/**
 * promote-check の外の部品の本物（一時フォルダ・部品の一覧の作成と保存）。テストは、偽物を渡す（src/core/daily/promote-check.ts）
 *
 * 前のリリースのコミットの部品は、sf-tools/logs/promote-cache/（git 管理外）に、コミットとブランチごとに保存する。
 * コミットは変わらないので、一度作れば、作り直さない（sf の起動が遅く、1 回に十数秒かかるため）。保存が読めない・形が違うときは、ないものとして作り直す。
 * **GitHub Actions の上では、保存を読まない・書かない**: Actions で動く作業ツリーは PR の先端（作者が中身を決められる）なので、`git add -f` で入れた偽の保存で R2 を素通りさせられる。
 * Actions は、毎回新しく取得するので、保存がなくても損はない（doc/design/one-way-promotion-design.md 2.2）
 *
 * @packageDocumentation
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildTargetPairs } from "../core/daily/manifest-build.ts";
import type { PromoteDeps } from "../core/daily/promote-check.ts";
import { isRealGithubActions } from "../core/shared/org.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { removeTree } from "./temp-dir.ts";

/** 保存の置き場（プロジェクトのルートからの相対。logs は git 管理外） */
export const PAIRS_CACHE_DIR = "sf-tools/logs/promote-cache";
/** 保存の形の版（変えたら、古い保存は使わない） */
const CACHE_VERSION = 1;

/** 保存のファイル名（コミットとブランチごと。ブランチ名の / などは、ファイル名に使える形にする） */
export function pairsCachePath(oid: string, branch: string): string {
    return `${PAIRS_CACHE_DIR}/${oid}-${encodeURIComponent(branch)}.json`;
}

/** 保存を読む。なければ・形が違えば null */
export function readPairsCache(box: Toolbox, oid: string, branch: string): string[] | null {
    const path = pairsCachePath(oid, branch);
    try {
        if (!box.files.exists(path)) return null;
        const data = JSON.parse(box.files.readText(path)) as {
            v?: unknown;
            oid?: unknown;
            branch?: unknown;
            pairs?: unknown;
        };
        if (data.v !== CACHE_VERSION || data.oid !== oid || data.branch !== branch) return null;
        if (!Array.isArray(data.pairs) || data.pairs.length === 0 || !data.pairs.every((p) => typeof p === "string"))
            return null;
        return data.pairs as string[];
    } catch {
        return null;
    }
}

/** 保存する（書けなくても、判定は進める） */
export function writePairsCache(box: Toolbox, oid: string, branch: string, pairs: readonly string[]): void {
    try {
        box.files.makeDir(PAIRS_CACHE_DIR);
        box.files.writeText(
            pairsCachePath(oid, branch),
            `${JSON.stringify({ v: CACHE_VERSION, oid, branch, pairs })}\n`,
        );
    } catch {
        // 保存できなくても、次に作り直すだけ
    }
}

/** promote-check の外の部品の本物を作る（一時フォルダ・部品の一覧の作成と保存） */
export function realPromoteDeps(box: Toolbox): PromoteDeps {
    let count = 0;
    let base: string | null = null;
    return {
        makeTempDir: () => mkdtempSync(join(tmpdir(), "sf-promote-check-")),
        removeDir: (path) => {
            removeTree(path);
            if (base) removeTree(base);
        },
        cachedPairs: (oid, branch) => (isRealGithubActions(box) ? null : readPairsCache(box, oid, branch)),
        buildPairs: async (dir, branch, cacheKey) => {
            base ??= mkdtempSync(join(tmpdir(), "sf-promote-manifest-"));
            const out = join(base, `m-${count++}`);
            const pairs = await buildTargetPairs(box, dir, `sf-tools/release/${branch}`, out);
            if (pairs !== null && cacheKey !== undefined && !isRealGithubActions(box))
                writePairsCache(box, cacheKey, branch, pairs);
            return pairs;
        },
    };
}
