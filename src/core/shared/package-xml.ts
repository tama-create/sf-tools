/**
 * package.xml 形式のマニフェストの統合と比較。シェル版の lib/package-xml.sh（merge_package_xml・manifest_overlap・
 * manifest_missing_in_org・manifest_drop_pairs）の移し先（doc/design/rebuild-design.md 11.2 の段階 1）。
 * core は Node 専用の機能を使わない（3.4）ので、ファイルは読まず、XML の文字列を受け取る。
 * 読み方はシェル版と同じ「行ごと」: 各 <types> の <members> を、次の <name> の種類のものとする
 * （sf が生成する形が前提。<name> が <members> より前にある XML は、正しく読めない）。
 * 並び順は LC_ALL=C の sort -u と同じ（UTF-8 のバイト順。JS の既定の UTF-16 順とは、日本語の名前で食い違う）
 *
 * @packageDocumentation
 */

const MEMBERS = /<members>/;
const NAME = /<name>/;

/** 行を、改行で分ける（最後の改行の後ろの空文字は、行にしない。awk と同じ） */
function lines(text: string): string[] {
    const parts = text.split("\n");
    if (parts[parts.length - 1] === "") parts.pop();
    return parts;
}

function memberOf(line: string): string {
    return line.replace(/^\s*<members>/, "").replace(/<\/members>\s*$/, "");
}

function nameOf(line: string): string {
    return line.replace(/^\s*<name>/, "").replace(/<\/name>\s*$/, "");
}

/** UTF-8 のバイト順の比べ方（LC_ALL=C の sort と同じ） */
export function compareBytes(a: string, b: string): number {
    const x = new TextEncoder().encode(a);
    const y = new TextEncoder().encode(b);
    for (let i = 0; i < Math.min(x.length, y.length); i++)
        if (x[i] !== y[i]) return (x[i] as number) < (y[i] as number) ? -1 : 1;
    return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

/** 重複を除き、バイト順に並べる（sort -u） */
function sortUnique(items: Iterable<string>): string[] {
    return [...new Set(items)].sort(compareBytes);
}

/** 1 つのマニフェストから、[種類, メンバー] の並びを、出てきた順に取り出す */
function readPairs(xml: string): [string, string][] {
    const pairs: [string, string][] = [];
    let members: string[] = [];
    for (const line of lines(xml)) {
        if (MEMBERS.test(line)) members.push(memberOf(line));
        if (NAME.test(line)) {
            const type = nameOf(line);
            for (const m of members) pairs.push([type, m]);
            members = [];
        }
    }
    return pairs;
}

/**
 * 複数のマニフェストを 1 つに統合する。種類 → メンバーの順に、重複を除いて、バイト順に並べる。
 * <version> は、最初に見つかったもの（どの入力にもなければ 64.0）。入力が 0 個のときは、呼ぶ側が先に止める
 */
export function mergePackageXml(inputs: readonly string[]): string {
    let version = "<version>64.0</version>";
    for (const xml of inputs) {
        const found = /<version>[^<]*<\/version>/.exec(xml);
        if (found) {
            version = found[0];
            break;
        }
    }
    const rows = sortUnique(inputs.flatMap((xml) => readPairs(xml).map(([t, m]) => `${t}\t${m}`)));
    const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<Package xmlns="http://soap.sforce.com/2006/04/metadata">'];
    let current = "";
    for (const row of rows) {
        const tab = row.indexOf("\t");
        const type = row.slice(0, tab);
        if (type !== current) {
            if (current !== "") out.push(`        <name>${current}</name>`, "    </types>");
            out.push("    <types>");
            current = type;
        }
        out.push(`        <members>${row.slice(tab + 1)}</members>`);
    }
    if (current !== "") out.push(`        <name>${current}</name>`, "    </types>");
    out.push(`    ${version}`, "</Package>");
    return `${out.join("\n")}\n`;
}

/** 「種類:メンバー」の一覧（重複なし・バイト順。ワイルドカード * は含めない） */
export function manifestPairs(xml: string): string[] {
    return sortUnique(
        readPairs(xml)
            .filter(([, m]) => m !== "*")
            .map(([t, m]) => `${t}:${m}`),
    );
}

/** 2 つのマニフェストの、両方にある「種類:メンバー」（バイト順）。反映と削除の重なりを見つける */
export function manifestOverlap(a: string, b: string): string[] {
    const inB = new Set(manifestPairs(b));
    return manifestPairs(a).filter((p) => inB.has(p));
}

/** フォルダの中にある種類は、フォルダを指定しない一覧には出ないため、確かめない（ある、とみなす） */
const FOLDERED_TYPES = new Set(["Report", "Dashboard", "Document", "EmailTemplate"]);

/**
 * 削除のマニフェストの「種類:メンバー」のうち、組織にないものを返す（バイト順）。
 * orgNames は、種類ごとに、組織にある名前の一覧を返す。一覧が取れないとき（sf の失敗など）は null（ある、とみなす）。
 * 「ない」とするのは、確かめられたときだけ。ワイルドカードと、英数字・「_」「.」「-」以外を含む名前は、確かめない。
 * 比べるときは、大文字・小文字を区別しない（外しすぎて、消すはずのものが黙って残るのを防ぐ）
 */
export function manifestMissingInOrg(xml: string, orgNames: (type: string) => readonly string[] | null): string[] {
    const missing: string[] = [];
    const cache = new Map<string, Set<string> | null>();
    for (const pair of manifestPairs(xml)) {
        const colon = pair.indexOf(":");
        const type = pair.slice(0, colon);
        const member = pair.slice(colon + 1);
        if (FOLDERED_TYPES.has(type)) continue;
        if (!/^[A-Za-z0-9_.-]+$/.test(member)) continue;
        if (!cache.has(type)) {
            const names = orgNames(type);
            cache.set(type, names === null ? null : new Set(names.map((n) => n.toLowerCase())));
        }
        const names = cache.get(type);
        if (names && !names.has(member.toLowerCase())) missing.push(pair);
    }
    return missing;
}

/** マニフェストから、指定の「種類:メンバー」を除く。メンバーがなくなった <types> は、ごと除く。<types> の外の行は、そのまま残す */
export function manifestDropPairs(xml: string, drop: readonly string[]): string {
    const dropSet = new Set(drop.filter((l) => l !== ""));
    const out: string[] = [];
    let inTypes = false;
    let members: string[] = [];
    let type = "";
    for (const line of lines(xml)) {
        if (/<types>/.test(line)) {
            inTypes = true;
            members = [];
            continue;
        }
        if (inTypes && MEMBERS.test(line)) {
            members.push(memberOf(line));
            continue;
        }
        if (inTypes && NAME.test(line)) {
            type = nameOf(line);
            continue;
        }
        if (inTypes && /<\/types>/.test(line)) {
            const kept = members.filter((m) => !dropSet.has(`${type}:${m}`));
            if (kept.length > 0) {
                out.push(
                    "    <types>",
                    ...kept.map((m) => `        <members>${m}</members>`),
                    `        <name>${type}</name>`,
                    "    </types>",
                );
            }
            inTypes = false;
            continue;
        }
        if (inTypes) continue;
        out.push(line);
    }
    return `${out.join("\n")}\n`;
}
