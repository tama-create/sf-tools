// src/core/daily/check-targets.ts のテスト（シェル版の test_sf-check.sh と同じ期待値）
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTargets } from "../../../src/core/daily/check-targets.ts";
import { parseCapabilityTable } from "../../../src/core/daily/metadata-types.ts";
import { fakeToolbox } from "../fake-toolbox.ts";

const CAP = parseCapabilityTable(
    "ApexClass\tok\tok\t\nFlow\tng\tok\tフローは API で反映できない\nStandardValueSet\tok\tng\t削除不可\nCommunity\tok\tlimited\t条件つき\n",
);

function run(files: Record<string, string>, env: Record<string, string> = {}, remove = "R") {
    const t = fakeToolbox(undefined, [], env);
    for (const [k, v] of Object.entries(files)) t.files.set(k, v);
    const errors = checkTargets(t.box, "D", remove, CAP);
    return { errors, text: [...t.out, ...t.err].join("\n"), t };
}

test("問題なし: 存在するファイル・[members] の書式", () => {
    const r = run({
        D: "# c\nforce-app/main/default/classes/A.cls\n[members]\nApexClass:B\n",
        R: "# なし\n",
        "force-app/main/default/classes/A.cls": "public class A {}",
    });
    assert.equal(r.errors, 0);
    assert.match(r.text, /deploy-target\.txt: 問題なし/);
    assert.match(r.text, /\[INFO\] remove-target\.txt: 何も書かれていません/); // 空は異常ではない（WARNING にしない）
    assert.doesNotMatch(r.text, /\[WARNING\]/);
});

test("エラー: 外を指すパス・存在しないパス・書式の誤り・広いフォルダ", () => {
    const r = run({
        D: "/etc/passwd\n../x\nC:\\x\na/../b\nnone.cls\nforce-app/main/default/classes\n[members]\nApexClass\n:A\nA:\n",
        R: "",
        "force-app/main/default/classes/A.cls": "x",
    });
    assert.equal(r.errors, 9);
    assert.match(r.text, /リポジトリの外を指すパスは使えません/);
    assert.match(r.text, /パスが存在しません/);
    assert.match(r.text, /書式エラー（種別名:メンバー名）/);
    assert.match(r.text, /フォルダは、LWC・Aura/);
    assert.match(r.text, /9 件のエラーが検出されました/);
});

test("フォルダ: lwc/<名前>・aura/<名前>・objects/<名前> は書ける", () => {
    const r = run({
        D: "force-app/main/default/lwc/foo\nforce-app/main/default/objects/Acct__c/\n",
        R: "",
        "force-app/main/default/lwc/foo/foo.js": "x",
        "force-app/main/default/objects/Acct__c/a.xml": "x",
    });
    assert.equal(r.errors, 0);
});

test("種類の可否: ng はエラー・limited は警告・別の列を見る・SF_CHECK_IGNORE_CAPABILITY で省略", () => {
    const deploy = {
        D: "force-app/main/default/flows/f.flow-meta.xml\n",
        R: "[members]\nStandardValueSet:s\nFlow:f\nCommunity:c\n",
        "force-app/main/default/flows/f.flow-meta.xml": "x",
    };
    const r = run(deploy);
    assert.equal(r.errors, 2); // deploy の Flow（release ng）・remove の StandardValueSet（delete ng）。remove の Flow は delete ok
    assert.match(r.text, /フローは API で反映できない/);
    assert.match(r.text, /warning: 「Community」/);
    assert.equal(run(deploy, { SF_CHECK_IGNORE_CAPABILITY: "1" }).errors, 0);
});

test("ファイルがなければ、飛ばす（エラーにしない）", () => {
    const r = run({}, {}, "none");
    assert.equal(r.errors, 0);
    assert.match(r.text, /ファイルが存在しません。スキップします/);
});

test("テストクラス不足: 命名規則（Step A）と内容検索（Step B）で見つけ、deploy-target.txt になければ警告する", () => {
    const base = "force-app/main/default/classes";
    const r = run({
        D: `${base}/A.cls\n${base}/B.cls\n${base}/C.cls\n${base}/D.cls\n${base}/DTest.cls\n`,
        R: "",
        [`${base}/A.cls`]: "public class A {}",
        [`${base}/ATest.cls`]: "@isTest class ATest {}", // Step A。deploy にない → 警告
        [`${base}/B.cls`]: "public class B {}",
        [`${base}/Z.cls`]: "@isTest class Z { void t() { new B(); } }", // Step B（B を単語として含む）。deploy にない → 警告
        [`${base}/C.cls`]: "public class C {}", // テストなし → 何も出さない
        [`${base}/D.cls`]: "public class D {}",
        [`${base}/DTest.cls`]: "@isTest class DTest {}", // deploy にある → 警告なし
    });
    assert.equal(r.errors, 0);
    const warnings = r.text
        .split("\n")
        .filter((l) => l.includes("テストクラスが deploy-target.txt に含まれていません"));
    assert.equal(warnings.length, 2);
    assert.match(r.text, /A のテストクラス/);
    assert.match(r.text, /B のテストクラス/);
    assert.match(r.text, /テストクラス不足の可能性: 2件/);
    // 単語として含まれないもの（BB）は、見つけない
    const none = run({
        D: `${base}/B.cls\n`,
        R: "",
        [`${base}/B.cls`]: "public class B {}",
        [`${base}/Z.cls`]: "@isTest class Z { BB x; }",
    });
    assert.match(none.text, /テストクラスチェック: 問題なし/);
});
