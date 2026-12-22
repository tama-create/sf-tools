/**
 * sft admin test-types: メタデータの種類ごとに、リリースと削除ができるかを、実際の組織で確かめる（管理者向け）。
 * 種類ごとの最小のサンプル・作成・削除の本体は、これまでどおり Node の lib/typecheck.js を node で動かす（名前に SfToolsE2eMin を
 * 含むものだけを作って消す判定も、そちらにある）。ここでは、その前の安全の確認と、--coverage の突き合わせをする。
 * 安全の確認（緩めないこと: CLAUDE.md 2.4。下の警告と確認の質問のあと、組織に何かする前に行う）: GitHub Actions の上・--org がない・予約名（prod・staging・develop・main）・
 *   sf の終了コードが 0 でない・組織の情報を読めない・本番・種類を判定できない・共有の組織（組織 ID が、GitHub の SF_ORG_ID_* と同じ。
 *   エイリアスの名前は見ない。GitHub から読めなければ、警告を出して、名前と種類だけで判定する） → 何もせずに止める
 * 警告と確認は、--list・--coverage（読み取りのみ）でも出す。組織を使うときは、安全の確認を通ったあと、接続先の名前と種類を示して、もう一度確認する
 * （-y で確認だけを省ける）
 *
 * @packageDocumentation
 */
import type { Ask } from "../shared/ai-answers.ts";
import { isReservedOrgAlias } from "../shared/branches.ts";
import { createLineWriter } from "../shared/lines.ts";
import { isSharedOrg, orgKind, readOrgInfo } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** test-types が使う部品（lib/typecheck.js の場所など） */
export type TestTypesDeps = {
    /** lib/typecheck.js の場所 */
    typecheckJs: string;
    /** config/changeset-types.txt・config/metadata-capability.txt の場所 */
    changesetFile: string;
    capabilityFile: string;
    makeTempDir: () => string;
    removeDir: (path: string) => void;
};

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

const KIND_LABEL = { sandbox: "Sandbox", developer: "Developer Edition", trial: "Trial" } as const;

/** 長い行を、空白のところで 110 文字までに折る */
export function foldLine(line: string, width = 110): string[] {
    const out: string[] = [];
    let rest = line;
    while (rest.length > width) {
        const cut = rest.lastIndexOf(" ", width - 1);
        const at = cut > 0 ? cut + 1 : width;
        out.push(rest.slice(0, at));
        rest = rest.slice(at);
    }
    out.push(rest);
    return out;
}

/** 変更セット対応の種類と、実機で確認した結果の突き合わせ（--coverage）。表示の行を返す */
export function coverageReport(changeset: string, capability: string): string[] {
    const rel = new Map<string, string>();
    const del = new Map<string, string>();
    for (const raw of capability.split("\n")) {
        const line = raw.replace(/\r/g, "");
        if (line.startsWith("#") || line.trim() === "") continue;
        const f = line.split("\t");
        rel.set(f[0] ?? "", f[1] ?? "");
        del.set(f[0] ?? "", f[2] ?? "");
    }
    // 可否の表の種類名が、変更セット側の複数形と違うもの
    const alias: Record<string, string> = {
        CustomLabels: "CustomLabel",
        AssignmentRules: "AssignmentRule",
        EscalationRules: "EscalationRule",
    };
    const n = { ok: 0, relonly: 0, limited: 0, unknown: 0, untested: 0 };
    const list: Record<keyof typeof n, string[]> = { ok: [], relonly: [], limited: [], unknown: [], untested: [] };
    let total = 0;
    for (const raw of changeset.split("\n")) {
        if (raw.startsWith("#") || /^[ \t\r]*$/.test(raw)) continue;
        const t = raw.replace(/\r/g, "");
        total++;
        let k = t;
        const a = alias[t];
        if (a !== undefined && rel.has(a) && (!rel.has(t) || (rel.get(t) === "unknown" && del.get(t) === "unknown")))
            k = a;
        let cls: keyof typeof n;
        const r = rel.get(k);
        const d = del.get(k);
        if (r === undefined) cls = "untested";
        else if (r === "ok" && d === "ok") cls = "ok";
        else if (r === "ng" || d === "ng" || r === "limited" || d === "limited") cls = "limited";
        else if (r === "ok") cls = "relonly";
        else cls = "unknown";
        n[cls]++;
        list[cls].push(t);
    }
    const pad = (v: number): string => String(v).padStart(4);
    const lines = [
        `変更セットで扱える種類: ${total}`,
        `  リリースも削除も、実機で確認済み       : ${pad(n.ok)}（${total ? Math.floor((n.ok * 100) / total) : 0}%）`,
        `  リリースのみ確認済み（削除は未確認）   : ${pad(n.relonly)}`,
        `  条件つき・確認済みの NG                : ${pad(n.limited)}`,
        `  判定できない（組織の機能がない など）  : ${pad(n.unknown)}`,
        `  まだ試していない                       : ${pad(n.untested)}`,
    ];
    const section = (title: string, items: string[]): void => {
        if (items.length > 0) lines.push("", title, ...foldLine(items.join(", ")));
    };
    section("【条件つき・確認済みの NG】", list.limited);
    section("【リリースのみ確認済み】", list.relonly);
    section("【判定できない】", list.unknown);
    section("【まだ試していない】", list.untested);
    return lines;
}

async function testTypes(args: readonly string[], box: Toolbox, deps: TestTypesDeps, ask: Ask): Promise<number> {
    let org = "";
    let mode: "full" | "validate" = "full";
    let only = "";
    let out = "./sf-test-types-result.txt";
    let list = false;
    let coverage = false;
    let assumeYes = false;
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        const v = args[i + 1];
        const need = (what: string): string => {
            if (v === undefined || v.startsWith("--")) throw new Stop(1, what);
            i++;
            return v;
        };
        if (a === "--org") org = need("--org にエイリアスを指定してください。");
        else if (a === "--validate-only") mode = "validate";
        else if (a === "--only") only = need("--only に種類を指定してください（例: ApexPage,Queue）。");
        else if (a === "--out") out = need("--out にファイルを指定してください。");
        else if (a === "--list") list = true;
        else if (a === "--coverage") coverage = true;
        else if (a === "-y" || a === "--yes") assumeYes = true;
        else throw new Stop(1, `不明なオプションです: ${a}`);
    }
    const err = (s: string): void => box.output.err(s);

    // 管理者向けの警告と確認（最初に。読み取りのみのモードも同じ。-y は確認だけを省く）
    const warning =
        coverage || list
            ? ["読み取りのみです（組織には、接続しません）。"]
            : mode === "full"
              ? ["個人用の組織へ、実際に、リリースして、削除します。", "名前に SfToolsE2eMin を含むものだけ扱います。"]
              : [
                    "個人用の組織で、検証だけ行います（何も反映しません）。",
                    "名前に SfToolsE2eMin を含むものだけ扱います。",
                ];
    for (const l of ["", "!!  このコマンドは管理者専用です", ...warning.map((w) => `    ${w}`), ""]) err(l);
    if (!assumeYes) {
        const a = await ask("", "続行しますか？");
        if (a === "need") throw new Stop(20, "");
        if (a !== "yes") throw new Stop(1, "中断しました。");
    }

    if (coverage) {
        if (!box.files.exists(deps.changesetFile))
            throw new Stop(1, `変更セット対応の種類の一覧が見つかりません: ${deps.changesetFile}`);
        if (!box.files.exists(deps.capabilityFile))
            throw new Stop(1, `可否の表が見つかりません: ${deps.capabilityFile}`);
        for (const l of coverageReport(box.files.readText(deps.changesetFile), box.files.readText(deps.capabilityFile)))
            box.output.out(l);
        return 0;
    }
    if (!box.files.exists(deps.typecheckJs))
        throw new Stop(1, `lib/typecheck.js が見つかりません: ${deps.typecheckJs}`);
    const stream = async (nodeArgs: string[]): Promise<number> => {
        const outW = createLineWriter((l) => box.output.out(l));
        const errW = createLineWriter((l) => box.output.err(l));
        const r = await box
            .run("node", [deps.typecheckJs, ...nodeArgs], {
                onChunk: (text, s) => (s === "stdout" ? outW : errW).push(text),
            })
            .catch(() => null);
        outW.flush();
        errW.flush();
        if (r === null) throw new Stop(1, "node を起動できません。");
        return r.code;
    };
    if (list) return stream(["--list"]);

    // 安全の確認（NG なら、何もせずに止める）
    if (box.env("GITHUB_ACTIONS") === "true") throw new Stop(1, "GitHub Actions 上では、実行できません。");
    if (org === "") throw new Stop(1, "--org で、接続先の組織のエイリアスを指定してください。");
    if (isReservedOrgAlias(org))
        throw new Stop(
            1,
            `${org} は、共有環境の予約名のため、実行できません（共有環境は、GitHub Actions 経由だけです）。`,
        );
    const sf = await box.run("sf", ["--version"]).catch(() => null);
    if (sf === null || sf.code !== 0)
        throw new Stop(
            1,
            "sf の終了コードが 0 ではないため、処理を中断しました（npm 版の Salesforce CLI が前提です）。",
        );
    const info = await readOrgInfo(box, org);
    if (info === null) throw new Stop(1, `組織の種類を読み取れません（${org}）。推測では、実行しません。`);
    const kind = orgKind(info);
    if (kind === "production")
        throw new Stop(
            1,
            `${org} は、本番の組織です。実行できません（Developer Edition・Sandbox・Scratch・Trial のみ）。`,
        );
    if (kind === "unknown") throw new Stop(1, `${org} の種類を判定できません。実行しません（推測しません）。`);
    if (await isSharedOrg(box, info))
        throw new Stop(
            1,
            `${org} は、共有環境（本番・staging・develop）の組織のため、実行できません（共有環境は、GitHub Actions 経由だけです）。`,
        );
    err(`[INFO]   接続先: ${org} / ${info.name || "（名前なし）"} / ${KIND_LABEL[kind]}`);
    // 冒頭の確認は、接続先が分かる前のもの。組織に何かする前に、接続先を示して、もう一度聞く
    if (!assumeYes) {
        const a = await ask("", "この組織で実行しますか？");
        if (a === "need") throw new Stop(20, "");
        if (a !== "yes") throw new Stop(1, "中断しました。");
    }

    const work = deps.makeTempDir();
    let rc: number;
    try {
        err("[INFO] 確認を始めます（種類ごとに、数十秒かかります。進行を表示します）");
        rc = await stream([
            "--org",
            org,
            "--work",
            work,
            "--mode",
            mode,
            "--out",
            out,
            ...(only === "" ? [] : ["--only", only]),
        ]);
    } finally {
        deps.removeDir(work);
    }
    if (rc === 0) err(`[SUCCESS] すべての種類で、確認が通りました。結果: ${out}`);
    else if (rc === 3) err(`[WARNING] リリース・削除できない種類があります（上の表と ${out} を確認してください）。`);
    else throw new Stop(1, `確認の実行に失敗しました（終了コード ${rc}）。`);
    return 0;
}

/** sft admin test-types の本体。安全の確認のあと、種類ごとのリリース・削除の可否を実際の組織で確かめる。終了コードを返す */
export async function runTestTypes(
    args: readonly string[],
    box: Toolbox,
    deps: TestTypesDeps,
    ask: Ask,
): Promise<number> {
    try {
        return await testTypes(args, box, deps, ask);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
