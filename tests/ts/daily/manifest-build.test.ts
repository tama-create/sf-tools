// src/core/daily/manifest-build.ts のテスト（偽物の sf が、--output-dir に XML を書いたことにする）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    buildManifest,
    buildTargetPairs,
    memberPair,
    parseTargetList,
} from "../../../src/core/daily/manifest-build.ts";
import { pairsAll } from "../../../src/core/daily/promote.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const xml = (type: string, members: string[]) =>
    `<Package>\n    <types>\n${members.map((m) => `        <members>${m}</members>`).join("\n")}\n        <name>${type}</name>\n    </types>\n    <version>64.0</version>\n</Package>\n`;

test("リストの読み取り: [files] は --source-dir・[members] は --metadata。コメント・空行・CR を除く", () => {
    assert.deepEqual(parseTargetList("# c\r\nforce-app/a\n\n[members]\n ApexClass:A \n[files]\nforce-app/b\n"), [
        { kind: "source-dir", value: "force-app/a" },
        { kind: "metadata", value: "ApexClass:A" },
        { kind: "source-dir", value: "force-app/b" },
    ]);
    assert.deepEqual(parseTargetList("# だけ\n"), []);
});

function build(files: Record<string, string>, fail = false) {
    const t = fakeToolbox((c: Call) => {
        const i = c.args.indexOf("--name");
        const name = c.args[i + 1] as string;
        const out = c.args[c.args.indexOf("--output-dir") + 1] as string;
        if (fail) return result({ code: 1 });
        const members = name.includes("members") ? ["M"] : ["F"];
        // 偽物の sf: ファイル指定は ApexClass の F・メンバー指定は ApexClass の M を書いたことにする
        t.files.set(
            `${out}/${name}`,
            xml(
                "ApexClass",
                members.map((m) => m.split(":").pop() as string),
            ),
        );
        return result();
    });
    for (const [k, v] of Object.entries(files)) t.files.set(k, v);
    return t;
}

test("作る: [files] と [members] を別々に作って統合する。古い出力は先に消す", async () => {
    const t = build({
        "p/r/deploy-target.txt": "force-app/x\n[members]\nApexClass:M\n",
        "p/r/remove-target.txt": "# なし\n",
        "o/package.xml": "古い",
        "o/destructiveChanges.xml": "古い",
    });
    const r = await buildManifest(t.box, "p", "r", "o");
    assert.equal(r.kind, "ok");
    if (r.kind !== "ok") return;
    assert.deepEqual(
        [...r.packageXml.matchAll(/<members>(.*)<\/members>/g)].map((m) => m[1]),
        ["F", "M"],
    );
    assert.equal(r.destructiveXml, null);
    assert.equal(t.files.has("o/destructiveChanges.xml"), false);
    assert.equal(t.files.has("o/package.files.xml"), false);
    assert.deepEqual(
        t.calls.map((c) => c.options?.cwd),
        ["p", "p"],
    );
    assert.equal(t.files.get("o/package.xml"), r.packageXml);
});

test("作る: 削除だけのときは、メンバーのない package.xml（60.0）を作る", async () => {
    const t = build({ "p/r/deploy-target.txt": "", "p/r/remove-target.txt": "[members]\nApexClass:G\n" });
    const r = await buildManifest(t.box, "p", "r", "o");
    assert.equal(r.kind, "ok");
    if (r.kind !== "ok") return;
    assert.match(r.packageXml, /<version>60\.0<\/version>/);
    assert.ok(r.destructiveXml?.includes("<members>"));
});

test("作る: 両方に対象がなければ nochange・リストがなければ error・sf の失敗は error", async () => {
    assert.deepEqual(
        await buildManifest(build({ "p/r/deploy-target.txt": "#\n", "p/r/remove-target.txt": "" }).box, "p", "r", "o"),
        {
            kind: "nochange",
        },
    );
    const missing = await buildManifest(build({ "p/r/deploy-target.txt": "x\n" }).box, "p", "r", "o");
    assert.equal(missing.kind, "error");
    const failed = await buildManifest(
        build({ "p/r/deploy-target.txt": "x\n", "p/r/remove-target.txt": "" }, true).box,
        "p",
        "r",
        "o",
    );
    assert.equal(failed.kind, "error");
});

test("作る: メンバーが 1 つもなければ失敗にする（見落とさない）", async () => {
    const t = fakeToolbox(() => result());
    t.files.set("p/r/deploy-target.txt", "x\n");
    t.files.set("p/r/remove-target.txt", "");
    t.files.set("o/package.files.xml", "<Package></Package>\n");
    const r = await buildManifest(t.box, "p", "r", "o");
    assert.equal(r.kind, "error");
    assert.match(r.kind === "error" ? r.message : "", /メンバーが 1 つも/);
});

test("部品の一覧: [members] は sf を使わずに読み、[files] の分だけ sf を動かす（反映と削除の両方）", async () => {
    const t = build({
        "p/r/deploy-target.txt": "force-app/x\n[members]\nApexClass:M\nCustomObject\n",
        "p/r/remove-target.txt": "[members]\nApexClass:Old\n",
    });
    const pairs = await buildTargetPairs(t.box, "p", "r", "o");
    // 偽物の sf は、[files] に ApexClass の F を作る。種類だけの行は、その種類のすべて（*）
    assert.deepEqual(pairs, ["ApexClass:F", "ApexClass:M", "ApexClass:Old", "CustomObject:*"]);
    assert.equal(t.calls.length, 1, "[files] の 1 回だけ");
    assert.ok(t.calls[0]?.args.includes("--source-dir"));
    // [members] だけなら、sf を動かさない
    const only = build({ "p/r/deploy-target.txt": "[members]\nApexClass:M\n", "p/r/remove-target.txt": "# なし\n" });
    assert.deepEqual(await buildTargetPairs(only.box, "p", "r", "o"), ["ApexClass:M"]);
    assert.equal(only.calls.length, 0);
    // ターゲットファイルがない・両方空・sf の失敗は null
    assert.equal(await buildTargetPairs(build({ "p/r/deploy-target.txt": "x\n" }).box, "p", "r", "o"), null);
    assert.equal(
        await buildTargetPairs(
            build({ "p/r/deploy-target.txt": "#\n", "p/r/remove-target.txt": "#\n" }).box,
            "p",
            "r",
            "o",
        ),
        null,
    );
    const failed = build({ "p/r/deploy-target.txt": "force-app/x\n", "p/r/remove-target.txt": "#\n" }, true);
    assert.equal(await buildTargetPairs(failed.box, "p", "r", "o"), null);
});

test("部品の一覧: memberPair は、種類:名前はそのまま・種類だけは種類:*", () => {
    assert.equal(memberPair(" ApexClass : A "), "ApexClass:A");
    assert.equal(memberPair("Report:Folder/Name"), "Report:Folder/Name");
    assert.equal(memberPair("Layout"), "Layout:*");
});

/**
 * 本物の sf に近い偽物: --metadata は、「種類:名前」なら名前、種類だけなら * を、その種類のメンバーにする。
 * --source-dir は、フォルダの名前ごとに ApexClass:<名前>・CustomObject:<名前> を作ったことにする（部品ごとに 1 つの XML）
 */
function realisticSf(files: Record<string, string>) {
    const t = fakeToolbox((c: Call) => {
        const name = c.args[c.args.indexOf("--name") + 1] as string;
        const out = c.args[c.args.indexOf("--output-dir") + 1] as string;
        const byType = new Map<string, string[]>();
        for (let i = 0; i < c.args.length; i += 1) {
            if (c.args[i] === "--metadata") {
                const v = c.args[i + 1] as string;
                const [type, ...rest] = v.split(":");
                const list = byType.get((type as string).trim()) ?? [];
                list.push(rest.length > 0 ? rest.join(":").trim() : "*");
                byType.set((type as string).trim(), list);
            }
            if (c.args[i] === "--source-dir") {
                const dir = (c.args[i + 1] as string).split("/").pop() as string;
                byType.set("ApexClass", [...(byType.get("ApexClass") ?? []), dir]);
            }
        }
        const body = [...byType]
            .map(
                ([type, members]) =>
                    `<types>${members.map((m) => `<members>${m}</members>`).join("")}<name>${type}</name></types>`,
            )
            .join("");
        t.files.set(`${out}/${name}`, `<Package>${body}<version>64.0</version></Package>\n`);
        return result();
    });
    for (const [k, v] of Object.entries(files)) t.files.set(k, v);
    return t;
}

test("部品の一覧: buildTargetPairs は、本物のマニフェスト（buildManifest）の反映と削除の部品を合わせたものと同じ", async () => {
    const files = {
        "p/r/deploy-target.txt":
            "force-app/main/default/classes/A\n# コメント\n[members]\nApexClass:M\nCustomObject\nReport: Folder/Name \nApexClass:M\n",
        "p/r/remove-target.txt": "[files]\nforce-app/old/classes/Gone\n[members]\nApexClass:Old\nLayout\n",
    };
    const pairs = await buildTargetPairs(realisticSf(files).box, "p", "r", "o");
    const real = realisticSf(files);
    const built = await buildManifest(real.box, "p", "r", "o");
    assert.equal(built.kind, "ok");
    if (built.kind !== "ok") return;
    const expected = [...new Set([...pairsAll(built.packageXml), ...pairsAll(built.destructiveXml ?? "")])].sort(
        (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)),
    );
    assert.deepEqual(pairs, expected);
    assert.ok(pairs?.includes("CustomObject:*") && pairs.includes("Layout:*"), "種類だけの行は、種類:*");
    assert.ok(pairs?.includes("Report:Folder/Name"), "前後の空白は除く");
});
