/**
 * AI 向けの手順書（`ai-dev-loop.md`）を、force-* の CLAUDE.md・AGENTS.md が指しているかを調べる。
 * 手順書は、プロジェクトに固定した版の中にある（sf-tools/node_modules/\@tama-create/sf-tools/doc/ai-dev-loop.md）。
 * 古い形（`~/sf-tools/doc/ai-dev-loop.md` を指す。シェル版の名残）のままだと、AI は手順書を読めない。
 * 読むだけで、ファイルは書き換えない（未コミットの変更を作らないため）。使い手: 起動の準備（daily/start.ts）・版の引き上げ（project/project-upgrade.ts）
 *
 * @packageDocumentation
 */

import type { Toolbox } from "./toolbox.ts";

/** AI 向けの手順書（固定した版と一緒に入る。プロジェクトの最上位からの場所） */
export const AI_GUIDE = "sf-tools/node_modules/@tama-create/sf-tools/doc/ai-dev-loop.md";

/** 新しい版の雛形（固定した版の中。案内の行を、これに合わせる） */
export const AI_GUIDE_TEMPLATES = ["CLAUDE.md", "AGENTS.md"].map(
    (f) => `sf-tools/node_modules/@tama-create/sf-tools/templates/${f}`,
);

/** 手順書を指す行がない（なければ、古い形・ファイルなし）ファイルの名前。CLAUDE.md は「\@<手順書>」の形、AGENTS.md は手順書の場所を書く */
export function aiGuidanceMissing(box: Toolbox): string[] {
    const has = (path: string, needle: string): boolean => {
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
