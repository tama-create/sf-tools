/**
 * メタデータの種類の表。シェル版の config/metadata-capability.txt（bin/sf-check.sh の lookup_capability・type_of_path・
 * check_capability）・config/metadata-dirs.txt・config/changeset-types.txt の読み取りと検索の移し先
 * （doc/design/rebuild-design.md 11.2 の段階 1）。core は Node 専用の機能を使わないので、ファイルは読まず、中身の文字列を受け取る
 *
 * @packageDocumentation
 */

/** 可否。ok = 確認できた / ng = 必ずできない / limited = 条件によってできない / unknown = 確認していない */
export type Capability = "ok" | "ng" | "limited" | "unknown";

/** メタデータの種類 1 つの可否（リリース・削除）の表の 1 行 */
export type CapabilityRow = {
    /** release・delete は、表に書いてある文字のまま（上の 4 つ以外が来ても、そのまま持つ） */
    release: string;
    delete: string;
    note: string;
};

/** 可否の表（タブ区切り: 種類 / release / delete / 備考）を読む。同じ種類が複数あれば、最初の行を使う */
export function parseCapabilityTable(text: string): Map<string, CapabilityRow> {
    const table = new Map<string, CapabilityRow>();
    for (const raw of text.split("\n")) {
        if (raw.startsWith("#")) continue;
        const cols = raw.split("\t").map((c) => c.replace(/\r/g, ""));
        const type = cols[0] ?? "";
        if (type === "" || table.has(type)) continue;
        table.set(type, { release: cols[1] ?? "", delete: cols[2] ?? "", note: cols[3] ?? "" });
    }
    return table;
}

/** [files] のパスから、種類を推定する（確認済みの NG がありうる主な種類だけ）。分からなければ null */
export function typeOfPath(path: string): string | null {
    if (/\/flows\/.*\.flow-meta\.xml$/.test(path)) return "Flow";
    if (/\/classes\/.*\.cls$/.test(path)) return "ApexClass";
    if (/\/triggers\/.*\.trigger$/.test(path)) return "ApexTrigger";
    if (/\/lwc\//.test(path)) return "LightningComponentBundle";
    if (/\/aura\//.test(path)) return "AuraDefinitionBundle";
    if (/\/servicePresenceStatuses\//.test(path)) return "ServicePresenceStatus";
    if (/\/standardValueSets\//.test(path)) return "StandardValueSet";
    return null;
}

/** 可否の確認の結果（問題なし・エラー・警告と、種類・リリースか削除か・注意） */
export type CapabilityCheck =
    { level: "ok" } | { level: "error" | "warning"; type: string; what: "リリース" | "削除"; note: string };

/**
 * 種類の可否の確認。deploy-target.txt（label が remove で始まらない）は release を、remove-target.txt は delete を見る。
 * ng はエラー・limited は警告・それ以外（表にない・unknown）は何もしない。
 * ignore（SF_CHECK_IGNORE_CAPABILITY=1）なら、確認しない
 */
export function checkCapability(
    table: ReadonlyMap<string, CapabilityRow>,
    label: string,
    type: string | null,
    ignore = false,
): CapabilityCheck {
    if (type === null || type === "" || ignore) return { level: "ok" };
    const row = table.get(type);
    if (!row) return { level: "ok" };
    const removing = label.startsWith("remove");
    const status = removing ? row.delete : row.release;
    const what = removing ? "削除" : "リリース";
    if (status === "ng") return { level: "error", type, what, note: row.note };
    if (status === "limited") return { level: "warning", type, what, note: row.note };
    return { level: "ok" };
}

/** 種類 → force-app/main/default の下のフォルダ名の表（config/metadata-dirs.txt。1 行に「種類名 フォルダ名」。空白区切り） */
export function parseMetadataDirs(text: string): Map<string, string> {
    const dirs = new Map<string, string>();
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "").trim();
        if (line === "" || line.startsWith("#")) continue;
        const [type, dir] = line.split(/\s+/);
        if (type && dir && !dirs.has(type)) dirs.set(type, dir);
    }
    return dirs;
}

/** 1 行 1 種類の一覧（config/changeset-types.txt）。# で始まる行と空行は無視 */
export function parseTypeList(text: string): string[] {
    const types: string[] = [];
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "").trim();
        if (line === "" || line.startsWith("#")) continue;
        types.push(line);
    }
    return types;
}
