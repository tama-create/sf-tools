// src/core/daily/metadata-types.ts のテスト（実際の config/ の表を読んで確かめる）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
    checkCapability,
    parseCapabilityTable,
    parseMetadataDirs,
    parseTypeList,
    typeOfPath,
} from "../../../src/core/daily/metadata-types.ts";

const config = (name: string): string => readFileSync(new URL(`../../../config/${name}`, import.meta.url), "utf8");

test("可否の表: 最初の行を使う・コメントと CR を除く", () => {
    const t = parseCapabilityTable("# c\nA\tok\tng\tメモ\r\nA\tng\tng\t後\nB\tlimited\n\n");
    assert.deepEqual(t.get("A"), { release: "ok", delete: "ng", note: "メモ" });
    assert.deepEqual(t.get("B"), { release: "limited", delete: "", note: "" });
    assert.equal(t.size, 2);
});

test("可否の確認: deploy は release・remove は delete を見る。ng はエラー・limited は警告", () => {
    const t = parseCapabilityTable("X\tng\tok\tn1\nY\tok\tlimited\tn2\nZ\tunknown\tunknown\t\n");
    assert.deepEqual(checkCapability(t, "deploy-target.txt", "X"), {
        level: "error",
        type: "X",
        what: "リリース",
        note: "n1",
    });
    assert.deepEqual(checkCapability(t, "remove-target.txt", "X"), { level: "ok" });
    assert.deepEqual(checkCapability(t, "remove-target.txt", "Y"), {
        level: "warning",
        type: "Y",
        what: "削除",
        note: "n2",
    });
    for (const type of ["Z", "none", null, ""])
        assert.deepEqual(checkCapability(t, "deploy-target.txt", type), { level: "ok" });
    assert.deepEqual(checkCapability(t, "deploy-target.txt", "X", true), { level: "ok" });
});

test("パスから種類を推定する", () => {
    const cases: [string, string | null][] = [
        ["force-app/main/default/flows/a.flow-meta.xml", "Flow"],
        ["force-app/main/default/classes/A.cls", "ApexClass"],
        ["force-app/main/default/triggers/T.trigger", "ApexTrigger"],
        ["force-app/main/default/lwc/x/x.js", "LightningComponentBundle"],
        ["force-app/main/default/aura/x/x.cmp", "AuraDefinitionBundle"],
        ["force-app/main/default/servicePresenceStatuses/s.xml", "ServicePresenceStatus"],
        ["force-app/main/default/standardValueSets/s.xml", "StandardValueSet"],
        ["force-app/main/default/objects/O/O.object-meta.xml", null],
    ];
    for (const [path, type] of cases) assert.equal(typeOfPath(path), type, path);
});

test("実際の表を読める: 可否・フォルダ名・変更セットの種類", () => {
    const cap = parseCapabilityTable(config("metadata-capability.txt"));
    assert.ok(cap.size > 100);
    assert.deepEqual(cap.get("ApexClass"), { release: "ok", delete: "ok", note: "" });
    assert.equal(cap.get("ConnectedApp")?.release, "limited");
    const dirs = parseMetadataDirs(config("metadata-dirs.txt"));
    assert.equal(dirs.get("ApexClass"), "classes");
    assert.equal(dirs.get("CustomField"), dirs.get("CustomObject"));
    const types = parseTypeList(config("changeset-types.txt"));
    assert.equal(types.length, 337);
    assert.ok(types.includes("ApexClass"));
});
