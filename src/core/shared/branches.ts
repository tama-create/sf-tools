/**
 * ブランチと段階（branches.txt）の判定。
 * core は Node 専用の機能を使わない（3.4）ので、ファイルは読まず、中身の文字列を受け取る。
 * 画面に出す警告は、戻り値の warnings に入れて返す（出すかどうかは、呼ぶ側が決める）
 *
 * @packageDocumentation
 */

/** 段階の名前。並びは、常にこの順（branches.txt の並びには頼らない） */
export type Tier = "main" | "staging" | "develop";

/** 共有環境の組織エイリアス（予約名）。ローカルからのリリースを禁止する */
export const RESERVED_ORG_ALIASES = ["prod", "staging", "develop", "main"] as const;

/** 行末の CR を除き、空の行と # で始まる行（前に空白があってもよい）を除いた行（行の中身は、トリムしない） */
export function contentLines(text: string): string[] {
    return text
        .split("\n")
        .map((line) => line.replace(/\r$/, ""))
        .filter((line) => !/^\s*#/.test(line) && line.trim() !== "");
}

/**
 * sf-tools/release/branch_name.txt の中身から、ブランチ名を取り出す。release/ の下を指せない値（空・絶対パス・\ 区切り・. や .. の部分）は null
 */
export function releaseBranchName(text: string): string | null {
    const name = text.trim();
    // 2 行以上は、つなげて別の名前にせず、誤りにする
    if (/[\r\n]/.test(name) || name.includes("\\") || /^[A-Za-z]:/.test(name)) return null;
    return name.split("/").some((part) => part === "" || part === "." || part === "..") ? null : name;
}

/** ブランチの一覧と、警告 */
export type BranchList = { branches: string[]; warnings: string[] };

/**
 * branches.txt のブランチ一覧（名前を問わない全行）。保護するブランチの判定に使う。
 * text が null（ファイルがない）・ブランチが 1 つもないときは、警告つきで main だけ
 */
export function branchList(text: string | null, fileName = "sf-tools/config/branches.txt"): BranchList {
    if (text === null) {
        return {
            branches: ["main"],
            warnings: [`ブランチ構成ファイルが見つかりません: ${fileName}（デフォルト: main のみ）`],
        };
    }
    // 前後の空白と BOM は除く（保護ブランチの判定が、見えない文字で外れないように）
    const branches = contentLines(text).map((line) => line.trim());
    if (branches.length === 0) {
        return { branches: ["main"], warnings: [`${fileName} にブランチが定義されていません。デフォルト: main のみ`] };
    }
    return { branches, warnings: [] };
}

/** 段階の読み取り結果（成功なら段階の一覧と警告・失敗ならエラー） */
export type TierResult = { ok: true; tiers: Tier[]; warnings: string[] } | { ok: false; error: string };

/**
 * 有効な段階（main / staging / develop）を、決まった順で返す。考え方は doc/design/tier-scaling-design.md の 2.1（実際の規則は、ここに書くとおり）。
 * - 前後の空白を除く。段階の名前でない行は無視（strict でない場合は警告）。同じ名前が 2 行あっても 1 つ。main の行がなくても main は有効
 * - develop は、staging も有効なときだけ有効
 * - strict（一方通行の確認）: ファイルがない・main の行がない・develop があって staging がない、は失敗にする
 */
export function tierList(text: string | null, options: { strict?: boolean; fileName?: string } = {}): TierResult {
    const strict = options.strict ?? false;
    const fileName = options.fileName ?? "sf-tools/config/branches.txt";
    if (text === null) {
        if (strict) return { ok: false, error: `ブランチ構成ファイルが見つかりません（読めません）: ${fileName}` };
        return {
            ok: true,
            tiers: ["main"],
            warnings: [`ブランチ構成ファイルが見つかりません: ${fileName}（デフォルト: main のみ）`],
        };
    }
    const warnings: string[] = [];
    let hasLine = false;
    const has = { main: false, staging: false, develop: false };
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "").trim();
        if (line === "" || line.startsWith("#")) continue;
        hasLine = true;
        if (line === "main" || line === "staging" || line === "develop") {
            has[line] = true;
        } else if (!strict) {
            warnings.push(
                `${fileName} の「${line}」は、段階の名前（main / staging / develop）ではないため、段階としては無視します。`,
            );
        }
    }
    if (strict) {
        if (!has.main)
            return { ok: false, error: `${fileName} に main の行がありません（段階の構成を判断できません）。` };
        if (has.develop && !has.staging) {
            return {
                ok: false,
                error: `${fileName} に develop がありますが、staging がありません（段階の構成の誤り）。`,
            };
        }
    } else if (!hasLine) {
        warnings.push(`${fileName} にブランチが定義されていません。デフォルト: main のみ`);
    }
    const tiers: Tier[] = ["main"];
    if (has.staging) tiers.push("staging");
    if (has.develop) {
        if (has.staging) tiers.push("develop");
        else warnings.push(`${fileName} に develop がありますが、staging がないため、develop は段階として無効です。`);
    }
    return { ok: true, tiers, warnings };
}

/** ブランチが保護対象か。branchList の一覧との完全一致（大文字と小文字は区別する。固定の文字列として比べる） */
export function isProtectedBranch(branch: string, list: readonly string[]): boolean {
    return list.includes(branch);
}

/** 共有環境の組織エイリアス（予約名）か。完全一致（大文字と小文字は区別する） */
export function isReservedOrgAlias(alias: string): boolean {
    return (RESERVED_ORG_ALIASES as readonly string[]).includes(alias);
}

/** ブランチ保護（Ruleset）の必須ステータスチェックの名前。ワークフローのジョブ名（ワークフロー名は含めない） */
export function requiredStatusCheckNames(): string[] {
    return ["デプロイ検証", "順序チェック"];
}

/**
 * 段階ごとの、ブランチ保護（Ruleset）の必須ステータスチェックの名前。
 * develop は「デプロイ検証」だけ。「順序チェック」（wf-sequence）は main / staging への PR でしか動かず、develop への PR には
 * 結果が出ないため、必須にすると、develop への PR がマージできなくなる。main / staging は requiredStatusCheckNames の 2 つ
 */
export function requiredStatusCheckNamesFor(branch: string): string[] {
    return branch === "develop" ? ["デプロイ検証"] : requiredStatusCheckNames();
}
