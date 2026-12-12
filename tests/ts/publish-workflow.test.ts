// .github/workflows/publish.yml のテスト（版のタグで npm に公開する専用のワークフロー）
// 起動の条件・秘密を持たない認証・公開の前の確認・版の決め方を、ファイルの内容で確かめる（実際には公開しない）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const wf = readFileSync(new URL("../../.github/workflows/publish.yml", import.meta.url), "utf8");
const has = (s: string): boolean => wf.includes(s);
/** シェルの変数の書き方（\${名前}）。テストの文字列の中に、そのまま書くと、書き方の検査が警告するため */
const sh = (name: string): string => ["$", "{", name, "}"].join("");

test("publish.yml: 版のタグの push だけで動く（ブランチ・PR・手動では動かさない）", () => {
    assert.ok(has("  push:\n    tags:\n"));
    assert.ok(has('"v[0-9]*.[0-9]*.[0-9]*"'));
    for (const bad of ["branches:", "pull_request", "workflow_dispatch", "schedule:", "workflow_run"])
        assert.ok(!has(bad), `${bad} がない`);
});

test("publish.yml: 秘密のトークンを持たない（Trusted Publishing）。権限は最小で、公開は 1 つずつ", () => {
    assert.ok(has("id-token: write"));
    assert.ok(has("contents: read"));
    for (const bad of ["secrets.", "NPM_TOKEN", "NODE_AUTH_TOKEN", "secrets: inherit", "contents: write"])
        assert.ok(!has(bad), `${bad} がない`);
    assert.ok(has("environment: npm-publish"));
    assert.ok(has("group: publish") && has("cancel-in-progress: false"));
    assert.ok(has("--provenance"));
});

test("publish.yml: 公開の前に、タグの形・main にあるコミットか・npm の版・検査（prepublishOnly）を通す", () => {
    assert.ok(has("fetch-depth: 0"), "main との前後関係を見るため、履歴ごと取得する");
    assert.ok(has('git merge-base --is-ancestor "$GITHUB_SHA" origin/main'));
    assert.ok(has('git merge-base --is-ancestor "$GITHUB_SHA" origin/development'), "試験版は development からも");
    // 安定版（latest）の分岐では、main だけ。development を許す判定は、試験版（next）の分岐の中だけにある
    const stable = wf.slice(wf.indexOf("DIST_TAG=latest"), wf.indexOf("esac"));
    assert.ok(stable.includes("origin/main") && !stable.includes("origin/development"), "安定版は main だけ");
    assert.ok(has("'^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$'"));
    assert.ok(has("11.5.1"));
    // 公開の手順は、検査（タグの形・main）→ 版を書く → 公開 の順
    const order = ["タグの形と、コミットの場所", "npm の版を確かめる", "版の番号を書く", "npm に公開"].map((s) =>
        wf.indexOf(`- name: ${s}`),
    );
    assert.ok(
        order.every((n) => n >= 0),
        "4 つの手順がある",
    );
    assert.deepEqual(
        [...order].sort((a, b) => a - b),
        order,
        "手順の順序",
    );
    // 公開の命令は 1 つだけ。タグは、印のある版が next・ない版が latest（package.json の既定の next に頼らない）
    assert.equal(wf.split("npm publish").length - 1, 1, "npm publish の命令は 1 つだけ");
    assert.ok(has(`npm publish --provenance --access public --tag "${sh("DIST_TAG")}"`));
    assert.ok(has("*-*)\n              DIST_TAG=next") && has("*)\n              DIST_TAG=latest"));
});

test("publish.yml: 版の番号はタグから決め、作業ツリーだけで書く（コミット・push をしない）", () => {
    assert.ok(has(`npm pkg set "version=${sh("VERSION")}"`) && has("npm pkg set --json private=false"));
    for (const bad of ["git commit", "git push", "git tag", "git add"]) assert.ok(!has(bad), `${bad} がない`);
});

test("publish.yml: 公開物の設計（package.json の repository が、Trusted Publisher の登録と合う形）", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
        repository?: { url?: string };
        publishConfig?: { access?: string };
    };
    assert.equal(pkg.repository?.url, "git+https://github.com/tama-create/sf-tools.git");
    assert.equal(pkg.publishConfig?.access, "public");
});
