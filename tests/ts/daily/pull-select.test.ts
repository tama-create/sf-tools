// src/core/daily/pull-select.ts のテスト（sft pull の判定）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    appendTargets,
    bundleFolder,
    classify,
    type Entry,
    flowStatus,
    ignoreMatcher,
    judge,
    lineDiff,
    overwrittenByOthers,
    pullTypes,
    replaced,
    samePart,
    targetPaths,
    type Versions,
} from "../../../src/core/daily/pull-select.ts";

const ME = "005000000000001AAA";
const OTHER = "005000000000002AAA";
const SINCE = Date.parse("2026-12-01T00:00:00Z");

const entry = (type: string, fullName: string, more: Partial<Entry> = {}): Entry => ({
    type,
    fullName,
    by: ME,
    createdBy: ME,
    createdDate: "2026-12-02T00:00:00.000Z",
    date: "2026-12-02T00:00:00.000Z",
    state: "unmanaged",
    ...more,
});

test("pullTypes: 親が有効な子だけを足し、除外を効かせる。--type は、その種類だけ", () => {
    const metadata = "# c\nApexClass\r\nCustomObject\nProfile\n";
    const children = "CustomObject CustomField\nCustomLabels CustomLabel\n";
    assert.deepEqual(pullTypes(metadata, children, "Profile\n", ""), ["ApexClass", "CustomObject", "CustomField"]);
    assert.deepEqual(pullTypes(metadata, children, "", "CustomMetadata"), ["CustomMetadata"]);
});

test("classify: 自分の・期間内の・管理パッケージでないものだけ。まとめの種類と、他の人が作った権限セットは表示だけ", () => {
    const r = classify(
        [
            entry("ApexClass", "A"),
            entry("ApexClass", "Theirs", { by: OTHER }),
            entry("ApexClass", "Old", { date: "2026-11-01T00:00:00.000Z" }),
            entry("ApexClass", "Epoch", { date: "1970-01-01T00:00:00.000Z" }),
            entry("ApexClass", "Pkg", { state: "installed" }),
            entry("Profile", "Admin"),
            entry("CustomLabel", "L"),
            entry("PermissionSet", "Mine"),
            entry("PermissionSet", "Shared", { createdBy: OTHER }),
        ],
        ME,
        SINCE,
        false,
    );
    assert.deepEqual(
        r.candidates.map((c) => [c.entry.fullName, c.selected]),
        [
            ["A", true],
            ["Mine", true],
        ],
    );
    assert.deepEqual(
        r.displayOnly.map((d) => d.entry.fullName),
        ["L", "Shared", "Admin"],
    );
    assert.equal(r.older, 1);
});

test("classify: --type では、期間より前・日時なしも、未選択で並ぶ", () => {
    const r = classify([entry("CustomMetadata", "T.R", { date: "1970-01-01T00:00:00.000Z" })], ME, SINCE, true);
    assert.deepEqual(
        r.candidates.map((c) => c.selected),
        [false],
    );
});

test("overwrittenByOthers: 自分が作ったものと、対象のファイル・ジョブのコミットにあるものを、他の人が保存したら知らせる", () => {
    const theirs = { by: OTHER, createdBy: OTHER };
    const list = [
        entry("ApexClass", "A", { by: OTHER }),
        entry("ApexClass", "B", theirs),
        entry("ApexClass", "C", theirs),
    ];
    const dirs = new Map([["ApexClass", "classes"]]);
    const mine = ["force-app/main/default/classes/C.cls"];
    assert.deepEqual(
        overwrittenByOthers(list, ME, SINCE, mine, dirs).map((e) => e.fullName),
        ["A", "C"],
    );
});

test("samePart: 項目・オブジェクトの本体・部品のフォルダ", () => {
    const dirs = new Map([["LightningComponentBundle", "lwc"]]);
    const base = "force-app/main/default";
    assert.ok(samePart(entry("CustomField", "O__c.F__c"), `${base}/objects/O__c/fields/F__c.field-meta.xml`, dirs));
    assert.ok(!samePart(entry("CustomObject", "O__c"), `${base}/objects/O__c/fields/F__c.field-meta.xml`, dirs));
    assert.ok(samePart(entry("LightningComponentBundle", "card"), `${base}/lwc/card`, dirs));
    assert.ok(!samePart(entry("LightningComponentBundle", "car"), `${base}/lwc/card`, dirs));
    assert.ok(samePart(entry("ApexClass", "Foo"), "ApexClass:Foo", dirs));
    assert.ok(samePart(entry("ApexClass", "Foo"), "ApexClass:*", dirs));
    assert.ok(!samePart(entry("ApexClass", "Foo"), "ApexClass:Bar", dirs));
    assert.ok(samePart(entry("Report", "F/R"), "Report:F/R", dirs));
});

test("ignoreMatcher: .forceignore と、__tests__・. で始まるファイル", () => {
    const ignored = ignoreMatcher("# c\n**/jsconfig.json\npackage.xml\n**/__tests__/**\n!keep\n");
    const card = "force-app/main/default/lwc/card";
    for (const p of [
        `${card}/__tests__/a.test.js`,
        `${card}/jsconfig.json`,
        `${card}/.eslintrc.json`,
        `${card}/__mocks__/x.js`,
    ])
        assert.ok(ignored(p), p);
    assert.ok(!ignored(`${card}/card.js`));
});

const v = (more: Partial<Versions>): Versions => ({
    fetched: "org",
    worktree: "old",
    head: "old",
    main: "old",
    base: "old",
    history: true,
    ...more,
});

test("judge: main か開始時と同じなら外し、手元と同じなら追記だけ", () => {
    assert.equal(judge([v({ fetched: "old" })], true, false), "exclude");
    assert.equal(judge([v({ worktree: "org", head: "org" })], true, false), "append");
});

test("judge: 手元で直していても、組織の内容で上書きする（コミットの前でも、あとでも）。開始時の記録がなくても同じ", () => {
    for (const recorded of [true, false]) {
        assert.equal(judge([v({})], recorded, false), "copy");
        assert.equal(judge([v({ worktree: "mine" })], recorded, false), "copy");
        assert.equal(judge([v({ head: "mine", worktree: "mine" })], recorded, false), "copy");
    }
});

test("judge: 組織が前回の取り込みから変わっていなければ、手元の直しを残す", () => {
    assert.equal(judge([v({ worktree: "mine" })], true, true), "keep");
    assert.equal(judge([v({ worktree: "org" })], true, true), "append");
});

test("judge: 新しい部品は取り込む。手元で消した部品は、取り込まない", () => {
    const fresh = v({ worktree: null, head: null, main: null, base: null, history: false });
    assert.equal(judge([fresh], false, false), "copy");
    assert.equal(judge([{ ...fresh, history: true }], true, false), "copy");
    assert.equal(judge([{ ...fresh, history: true }], false, false), "deleted");
    assert.equal(judge([v({ worktree: null })], true, false), "deleted");
    assert.equal(judge([v({ worktree: null }), v({})], true, false), "copy");
});

test("replaced: 失うもの（自分の直し・未コミット・main から来た変更）だけを知らせる", () => {
    const none = { mine: false, unsaved: false, others: false };
    assert.deepEqual(replaced(v({}), true, undefined), none);
    assert.deepEqual(replaced(v({ worktree: "last", head: "old" }), true, "last"), none);
    assert.deepEqual(replaced(v({ worktree: null }), true, undefined), none);
    assert.deepEqual(replaced(v({ worktree: "mine" }), true, undefined), { ...none, mine: true, unsaved: true });
    assert.deepEqual(replaced(v({ worktree: "mine", head: "mine" }), true, undefined), { ...none, mine: true });
    // main を取り込んだあと: 自分は直していないが、ほかの人の変更が消えるおそれ
    const merged = v({ worktree: "new", head: "new", main: "new" });
    assert.deepEqual(replaced(merged, true, undefined), { ...none, others: true });
    // main は変わったが、まだ取り込んでいない（push のときに Git が合わせる）
    assert.deepEqual(replaced(v({ main: "new" }), true, undefined), none);
});

test("appendTargets: [files] の末尾に足し、同じ行は足さず、[members] と人の行は変えない", () => {
    const before = "# x\r\n[files]\r\na\r\n\r\n[members]\r\nProfile:Admin\r\n";
    const r = appendTargets(before, ["a", "b", "b"]);
    assert.deepEqual(r.added, ["b"]);
    assert.equal(r.text, "# x\r\n[files]\r\na\r\nb\r\n\r\n[members]\r\nProfile:Admin\r\n");
    assert.equal(appendTargets("[files]\n", ["a"]).text, "[files]\na\n");
    assert.equal(appendTargets(before, ["a"]).text, before);
});

test("targetPaths と bundleFolder: LWC はフォルダ・Apex は本体・展開した静的リソースは meta", () => {
    const lwc = "force-app/main/default/lwc/card/card.js";
    assert.equal(bundleFolder("LightningComponentBundle", lwc), "force-app/main/default/lwc/card");
    assert.deepEqual(targetPaths("LightningComponentBundle", [lwc], "force-app/main/default/lwc/card"), [
        "force-app/main/default/lwc/card",
    ]);
    assert.deepEqual(targetPaths("ApexClass", ["c/A.cls-meta.xml", "c/A.cls"], null), ["c/A.cls"]);
    assert.deepEqual(targetPaths("Flow", ["f/F.flow-meta.xml"], null), ["f/F.flow-meta.xml"]);
    assert.deepEqual(targetPaths("StaticResource", ["s/r.resource-meta.xml", "s/r/a.js"], "s/r"), [
        "s/r.resource-meta.xml",
    ]);
});

test("flowStatus と lineDiff", () => {
    assert.equal(flowStatus("<Flow><status>Draft</status></Flow>"), "Draft");
    assert.deepEqual(lineDiff("a\nb\nb\n", "b\nc\n"), { added: ["c"], removed: ["a", "b"] });
});
