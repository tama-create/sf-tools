/**
 * ターゲットファイル（deploy-target.txt / remove-target.txt）から、マニフェストを作る。シェル版の lib/manifest.sh
 * （manifest_parse_list・manifest_generate・manifest_build）の移し先（doc/design/rebuild-design.md 11.2 の段階 2）。
 * release（組織へ出す）と promote-check（一方通行の確認の R2）が共有する。sf は、渡された道具の箱だけで呼ぶ（7.2）。
 *
 * 【決まり】（シェル版から移したもの。動きは変えない）
 *   - リストの行: [files] セクション（既定）は --source-dir、[members] セクションは --metadata。# で始まる行・空行は無視。
 *     行末の CR と前後の空白は除く
 *   - [files] と [members] は、別々に sf project generate manifest で作り、統合する
 *     （両方を同時に渡すと、sf は共通部分だけ（重なりがなければ空）を返し、しかも成功として終わるため）
 *   - 作ったものにメンバーが 1 つもなければ、失敗にする（NothingToDeploy の成功扱いで、見落とさないため）
 *   - deploy-target.txt が空で remove-target.txt にだけ対象があるときは、メンバーのない package.xml（version 60.0）を作る
 *   - 反映と削除の重なりの確認・組織にない削除の対象を外す処理は、組織に出すときの処理なので、ここではしない
 *   - buildTargetPairs は、一方通行の R2 の比べ用に、部品の一覧（種類:メンバー）だけを作る（[members] は sf を使わずに読む。速い）
 *
 * @packageDocumentation
 */

import { compareBytes, mergePackageXml } from "../shared/package-xml.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { pairsAll } from "./promote.ts";

/** ターゲットファイルの 1 行を、sf の引数にしたもの（--source-dir か --metadata と、その値） */
export type TargetArg = { kind: "source-dir" | "metadata"; value: string };

/** リストを読み、sf の引数にする（[files] は --source-dir・[members] は --metadata） */
export function parseTargetList(text: string): TargetArg[] {
    const args: TargetArg[] = [];
    let section: "files" | "members" = "files";
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r/g, "").trim();
        if (line === "[files]") section = "files";
        else if (line === "[members]") section = "members";
        else if (line !== "" && !line.startsWith("#"))
            args.push({ kind: section === "files" ? "source-dir" : "metadata", value: line });
    }
    return args;
}

/** マニフェストを作った結果（package.xml と削除用・変更なし・失敗） */
export type ManifestBuild =
    | { kind: "ok"; packageXml: string; destructiveXml: string | null }
    /** 両方のリストに対象がない（何も作らない） */
    | { kind: "nochange" }
    | { kind: "error"; message: string };

const EMPTY_PACKAGE =
    '<?xml version="1.0" encoding="UTF-8"?><Package xmlns="http://soap.sforce.com/2006/04/metadata"><version>60.0</version></Package>\n';

async function generate(
    box: Toolbox,
    dir: string,
    out: string,
    name: string,
    args: readonly TargetArg[],
    label: { deploy: string; remove: string },
    extra: readonly string[],
): Promise<string | { error: string }> {
    const base = name.replace(/\.xml$/, "");
    const parts: string[] = [];
    const groups: [string, TargetArg[]][] = [
        ["files", args.filter((a) => a.kind === "source-dir")],
        ["members", args.filter((a) => a.kind === "metadata")],
    ];
    for (const [group, items] of groups) {
        if (items.length === 0) continue;
        const partName = `${base}.${group}.xml`;
        const flag = group === "files" ? "--source-dir" : "--metadata";
        const sfArgs = [
            "project",
            "generate",
            "manifest",
            ...items.flatMap((a) => [flag, a.value]),
            "--output-dir",
            out,
            "--name",
            partName,
            ...extra,
        ];
        const r = await box.run("sf", sfArgs, { cwd: dir });
        if (r.code !== 0) return { error: `sf project generate manifest が失敗しました（${partName}）。` };
        parts.push(`${out}/${partName}`);
    }
    if (parts.length === 0) return { error: `${name}: 生成する対象がありません。` };
    const merged = mergePackageXml(parts.map((p) => box.files.readText(p)));
    for (const p of parts) box.files.removeFile(p); // 統合前の一時ファイルの除去
    if (!merged.includes("<members>")) {
        return {
            error: `${name} に、メンバーが 1 つも含まれていません（ターゲットファイルの記述が、マニフェストに反映されていません）。${label.deploy} / ${label.remove} の、パス・種別名:メンバー名を確認してください。`,
        };
    }
    box.files.writeText(`${out}/${name}`, merged);
    return merged;
}

/**
 * [members] の 1 行を、マニフェストの「種類:メンバー」にする（sf を使わない）。
 * 「種類:名前」はそのまま・種類だけの行は、その種類のすべて（種類:*）。sf project generate manifest --metadata が作るものと同じ
 */
export function memberPair(value: string): string {
    const i = value.indexOf(":");
    return i < 0 ? `${value.trim()}:*` : `${value.slice(0, i).trim()}:${value.slice(i + 1).trim()}`;
}

/**
 * リリースのフォルダ reldir のターゲットファイルから、宣言した部品の一覧（種類:メンバー）だけを作る（一方通行の R2 の比べ用）。
 * buildManifest と同じ結果になるが、速い: [members] の行は、sf を使わずに読み（sf の起動は、1 回に 10 秒以上かかることがある）、
 * [files] の行だけ、sf で部品に直す（反映の側と削除の側は、同時に動かす）。作れない・空なら null
 */
export async function buildTargetPairs(
    box: Toolbox,
    dir: string,
    reldir: string,
    out: string,
): Promise<string[] | null> {
    const read = (rel: string): string | null => {
        const path = dir === "." ? rel : `${dir}/${rel}`;
        return box.files.exists(path) ? box.files.readText(path) : null;
    };
    const deployText = read(`${reldir}/deploy-target.txt`);
    const removeText = read(`${reldir}/remove-target.txt`);
    if (deployText === null || removeText === null) return null;
    box.files.makeDir(out);
    const label = { deploy: `${reldir}/deploy-target.txt`, remove: `${reldir}/remove-target.txt` };
    const one = async (name: string, text: string): Promise<string[] | null> => {
        const args = parseTargetList(text);
        const pairs = args.filter((a) => a.kind === "metadata").map((a) => memberPair(a.value));
        const files = args.filter((a) => a.kind === "source-dir");
        if (files.length > 0) {
            const made = await generate(box, dir, out, name, files, label, []);
            if (typeof made !== "string") return null;
            pairs.push(...pairsAll(made));
        }
        return pairs;
    };
    const [deploy, remove] = await Promise.all([
        one("package.xml", deployText),
        one("destructiveChanges.xml", removeText),
    ]);
    if (deploy === null || remove === null) return null;
    const all = [...new Set([...deploy, ...remove])];
    return all.length > 0 ? all.sort(compareBytes) : null;
}

/**
 * リリースのフォルダ reldir（dir からの相対）のターゲットファイルから、out に package.xml・destructiveChanges.xml を作る。
 * dir は、プロジェクトのルート（sf project generate manifest が sfdx-project.json を読むため）。out は、書き込める場所
 * （sf の --output-dir にそのまま渡す）。out の古い package.xml・destructiveChanges.xml は、先に消す。
 * extra は、sf に足す引数（release の --json など）
 */
export async function buildManifest(
    box: Toolbox,
    dir: string,
    reldir: string,
    out: string,
    extra: readonly string[] = [],
): Promise<ManifestBuild> {
    const deployList = `${reldir}/deploy-target.txt`;
    const removeList = `${reldir}/remove-target.txt`;
    box.files.makeDir(out);
    box.files.removeFile(`${out}/package.xml`);
    box.files.removeFile(`${out}/destructiveChanges.xml`);
    const read = (rel: string): string | null => {
        const path = dir === "." ? rel : `${dir}/${rel}`;
        return box.files.exists(path) ? box.files.readText(path) : null;
    };
    const deployText = read(deployList);
    if (deployText === null) return { kind: "error", message: `ターゲットファイルが見つかりません: ${deployList}` };
    const removeText = read(removeList);
    if (removeText === null) return { kind: "error", message: `ターゲットファイルが見つかりません: ${removeList}` };
    const deploy = parseTargetList(deployText);
    const remove = parseTargetList(removeText);
    if (deploy.length === 0 && remove.length === 0) return { kind: "nochange" };
    const label = { deploy: deployList, remove: removeList };
    let packageXml: string;
    if (deploy.length > 0) {
        const made = await generate(box, dir, out, "package.xml", deploy, label, extra);
        if (typeof made !== "string") return { kind: "error", message: made.error };
        packageXml = made;
    } else {
        // 対象ゼロでも CLI エラーを防ぐために最小構成の XML を作る
        packageXml = EMPTY_PACKAGE;
        box.files.writeText(`${out}/package.xml`, packageXml);
    }
    let destructiveXml: string | null = null;
    if (remove.length > 0) {
        const made = await generate(box, dir, out, "destructiveChanges.xml", remove, label, extra);
        if (typeof made !== "string") return { kind: "error", message: made.error };
        destructiveXml = made;
    }
    return { kind: "ok", packageXml, destructiveXml };
}
