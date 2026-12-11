// src/core/shared/package-xml.ts のテスト（シェル版の test_common.sh の merge_package_xml・manifest_overlap などと同じ期待値）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    manifestDropPairs,
    manifestMissingInOrg,
    manifestOverlap,
    manifestPairs,
    mergePackageXml,
} from "../../../src/core/shared/package-xml.ts";

function xml(types: Record<string, string[]>, version = "64.0"): string {
    const body = Object.entries(types)
        .map(
            ([t, ms]) =>
                `    <types>\n${ms.map((m) => `        <members>${m}</members>`).join("\n")}\n        <name>${t}</name>\n    </types>`,
        )
        .join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n${body}\n    <version>${version}</version>\n</Package>\n`;
}

test("統合: 種類 → メンバーの順に、重複を除いて並べる。version は最初のもの", () => {
    const a = xml({ ApexClass: ["B", "A"], LWC: ["x"] }, "65.0");
    const b = xml({ ApexClass: ["A", "C"], CustomField: ["O.F__c"] }, "60.0");
    const merged = mergePackageXml([a, b]);
    assert.equal(merged, xml({ ApexClass: ["A", "B", "C"], CustomField: ["O.F__c"], LWC: ["x"] }, "65.0"));
});

test("統合: メンバーがなければ空のマニフェスト・version がなければ 64.0", () => {
    const empty =
        '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n</Package>\n';
    const out = mergePackageXml([empty, empty]);
    assert.equal(out, `${empty.replace("</Package>", "    <version>64.0</version>\n</Package>")}`);
});

test("統合: 日本語の名前は、UTF-8 のバイト順（シェル版の LC_ALL=C と同じ）", () => {
    // UTF-16 順では U+FF21（全角 A。EF BC A1）が U+1F600（絵文字。F0…）より後ろだが、バイト順では前
    const merged = mergePackageXml([xml({ T: ["\u{1F600}", "Ａ", "a"] })]);
    assert.deepEqual(
        [...merged.matchAll(/<members>(.*)<\/members>/g)].map((m) => m[1]),
        ["a", "Ａ", "\u{1F600}"],
    );
});

test("重なり: 両方にある種類:メンバーだけ。* は比べない", () => {
    const a = xml({ CustomField: ["O.A__c", "O.B__c"], ApexClass: ["*"] });
    const b = xml({ CustomField: ["O.B__c"], ApexClass: ["*"] });
    assert.deepEqual(manifestOverlap(a, b), ["CustomField:O.B__c"]);
    assert.deepEqual(manifestOverlap(a, xml({ ApexClass: ["X"] })), []);
    assert.deepEqual(manifestPairs(a), ["CustomField:O.A__c", "CustomField:O.B__c"]);
});

test("組織にないもの: 大文字小文字を区別せず・確かめられないものは「ある」とみなす", () => {
    const x = xml({
        ApexClass: ["Gone", "Here", "here2"],
        Report: ["f/r"],
        Layout: ["Account-Account %28x%29"],
        CustomField: ["O.F__c"],
        ApexPage: ["*"],
    });
    const lookup = (t: string): string[] | null => {
        if (t === "ApexClass") return ["HERE", "Here2"];
        if (t === "CustomField") return null; // 一覧が取れない
        return [];
    };
    assert.deepEqual(manifestMissingInOrg(x, lookup), ["ApexClass:Gone"]);
});

test("除く: 指定の組だけを除き、メンバーがなくなった種類はごと除く。<types> の外は残す", () => {
    const x = xml({ ApexClass: ["A", "B"], ApexPage: ["P"] });
    const out = manifestDropPairs(x, ["ApexClass:A", "ApexPage:P"]);
    assert.equal(out, xml({ ApexClass: ["B"] }));
    assert.equal(manifestDropPairs(x, []), x);
});
