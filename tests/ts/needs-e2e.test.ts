// tools/needs-e2e.ts のテスト（git は偽物。絞り込み指定・引数・戻り値）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    E2E_EXCLUDE_PATHS,
    E2E_TARGET_PATHS,
    e2eWords,
    isTextOnlyDiff,
    isTextOnlyPackageJson,
    needsE2e,
    pathspec,
} from "../../tools/needs-e2e.ts";

test("絞り込み指定: 対象のパスのあとに、除外（:!パス）が続く", () => {
    const spec = pathspec();
    assert.deepEqual(spec.slice(0, E2E_TARGET_PATHS.length), [...E2E_TARGET_PATHS]);
    assert.deepEqual(
        spec.slice(E2E_TARGET_PATHS.length),
        E2E_EXCLUDE_PATHS.map((p) => `:!${p}`),
    );
    assert.ok(E2E_TARGET_PATHS.includes("src") && E2E_TARGET_PATHS.includes("templates"));
    assert.ok(E2E_EXCLUDE_PATHS.includes("src/commands/metasync.ts"));
    for (const n of ["context", "detect", "plan", "retrieve", "source", "sync"])
        assert.ok(E2E_EXCLUDE_PATHS.includes(`src/core/daily/metasync-${n}.ts`), n);
});

test("差分: 変更があれば 0 と一覧・なければ 1・git の失敗は 2。既定は origin/main...origin/development", () => {
    const seen: string[][] = [];
    const found = needsE2e([], (a) => {
        seen.push(a);
        return a[1] === "--name-status" ? "A\tsrc/core/daily/release.ts\nD\tsrc/core/daily/deploy.ts\n" : "";
    });
    assert.deepEqual(found, { code: 0, out: ["src/core/daily/release.ts", "src/core/daily/deploy.ts"], err: "" });
    assert.deepEqual(seen[0]?.slice(0, 5), [
        "diff",
        "--name-status",
        "--no-renames",
        "origin/main...origin/development",
        "--",
    ]);
    assert.equal(needsE2e(["a", "b"], () => "").code, 1);
    assert.equal(
        needsE2e(["x"], () => {
            throw new Error("bad");
        }).code,
        2,
    );
});

test("--last-change: 最後のコミットの SHA を出す。なければ 1。引数の誤りは 2", () => {
    assert.deepEqual(
        needsE2e(["--last-change"], () => "abc123\n"),
        { code: 0, out: ["abc123"], err: "" },
    );
    assert.equal(needsE2e(["--last-change", "HEAD"], () => "").code, 1);
    assert.equal(needsE2e(["--last-change", "a", "b"], () => "").code, 2);
    assert.equal(needsE2e(["--zzz"], () => "").code, 2);
    assert.equal(needsE2e(["a", "b", "c"], () => "").code, 2);
});

/** 変更の前と後の行から、差分と、前後のソースを作って判定する */
function textOnly(file: string, before: string[], after: string[], words: string[] = [], wrap = ["", ""]): boolean {
    const [head = "", tail = ""] = wrap;
    const lines = [...before.map((l) => `-${l}`), ...after.map((l) => `+${l}`)];
    const diff = `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n${lines.join("\n")}\n`;
    const src = (ls: string[]): string => `${head}\n${ls.join("\n")}\n${tail}`;
    return isTextOnlyDiff(file, diff, words, src(before), src(after));
}

test("文章だけの変更: コメントと、画面に出す文だけなら true", () => {
    const f = "src/a.ts";
    assert.ok(textOnly(f, [" * 古い説明"], [" * 新しい説明", " * 足した行"]));
    assert.ok(textOnly(f, ["    // 古い"], ["    // 新しい"]));
    assert.ok(textOnly(f, ['  out(box, "本番へ、出せます。");'], ['  out(box, "どの段階へも、出せます。");']));
    assert.ok(textOnly(f, ['  "古い、文です。",'], ['  "新しい、文です。",'], [], ["out(box, [", "]);"]));
    assert.ok(
        textOnly(f, [`  box.output.err(\`\${n} 件、出しました。\`);`], [`  box.output.err(\`\${n} 件を、反映。\`);`]),
    );
    assert.ok(textOnly("templates/a.yml", ["      # 古い"], ["      # 新しい"]));
});

test("動きに関わる変更は、必ず数える（false）", () => {
    const f = "src/a.ts";
    const cases: [string[], string[], string[]?][] = [
        [['  return ["デプロイ検証"];'], ['  return ["順序チェック"];']], // 短い名前（必須チェックなど）
        [['  run("sf", "a");'], ['  run("sf", "b");']],
        [['  if (a) out("止めます。");'], ['  if (b) out("止めます。");']],
        [[`  out(\`\${a} 件、出しました。\`);`], [`  out(\`\${b} 件、出しました。\`);`]], // 式が変わった
        [[], ['  out("足した文です。");']], // 行が増えた
        [["/* 説明 */ run(a);"], ["/* 説明 */ run(b);"]],
        // 文が、画面に出す以外に使われている
        [['  if (t.includes("失敗、しました。")) x();'], ['  if (t.includes("失敗です。")) x();']],
        [['  "失敗、しました。",'], ['  "失敗です。",'], ["t.includes(", ");"]],
        [['  "失敗、しました。",'], ['  "失敗です。",'], ["const bad = [", "];"]],
        [['  if (t === "失敗、しました。") x();'], ['  if (t === "失敗です。") x();']],
        [['  out(t === "失敗、しました。");'], ['  out(t === "失敗です。");']],
        [['  out("失敗、しました。".length);'], ['  out("失敗です。".length);']],
        [['const M = "失敗、しました。";'], ['const M = "失敗です。";']],
        [['  throw new Error("失敗、しました。");'], ['  throw new Error("失敗です。");']],
        [["// 生成する行 1"], ["// 生成する行 2"], ["const js = `", "`;"]], // テンプレート文字列の中
    ];
    for (const [b, a, wrap] of cases) assert.equal(textOnly(f, b, a, [], wrap), false, `${b.join()} / ${a.join()}`);
    assert.equal(textOnly("templates/a.yml", ["  name: 古い、名前。"], ["  name: 新しい、名前。"]), false);
    assert.equal(isTextOnlyDiff(f, "", [], "", ""), false);
});

test("e2e が探している言葉が消えるときは、数える", () => {
    const words = e2eWords('// コメントの言葉\nassert(out.includes("反映"));');
    assert.deepEqual(words, ["反映"]);
    const [b, a] = [['  out("組織へ、反映しました。");'], ['  out("組織へ、出しました。");']];
    assert.equal(textOnly("src/a.ts", b, a, words), false);
    assert.ok(textOnly("src/a.ts", b, a));
});

test("package.json: 説明の項目だけなら true・依存や版は false", () => {
    assert.ok(isTextOnlyPackageJson('{"description":"a","version":"1"}', '{"description":"b","version":"1"}'));
    assert.equal(isTextOnlyPackageJson('{"version":"1"}', '{"version":"2"}'), false);
});

test("差分モード: 文章だけなら 1（理由は標準エラー）。CLAUDE.md・e2e の部品・追加は数える。読めなければ数える", () => {
    const run = (status: string) => needsE2e(["a", "b"], (a) => (a[1] === "--name-status" ? status : ""));
    const doc = run("M\tconfig/install/release/README.md\n");
    assert.equal(doc.code, 1);
    assert.match(doc.err, /数えません: config\/install\/release\/README\.md/);
    for (const s of ["M\ttemplates/CLAUDE.md", "A\ttemplates/README.md", "M\ttests/e2e/run.ts", "M\tsrc/a.ts"])
        assert.equal(run(s).code, 0, s);
});
