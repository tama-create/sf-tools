import assert from "node:assert/strict";
import { test } from "node:test";
import { coverageReport, foldLine, runTestTypes } from "../../../src/core/daily/test-types.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const orgJson = (sandbox: boolean, type = "Developer Edition") =>
    JSON.stringify({
        status: 0,
        result: { records: [{ Id: "00D000000000001AAA", Name: "Dev", IsSandbox: sandbox, OrganizationType: type }] },
    });

/** variables: GitHub の Variable（null = GitHub のプロジェクトではない・"error" = GitHub から読めない） */
function setup(
    org: string | null = orgJson(false),
    typecheckCode = 0,
    env: Record<string, string> = {},
    variables: Record<string, string> | "error" | null = null,
) {
    const t = fakeToolbox(
        (c: Call) => {
            if (c.command === "sf" && c.args[0] === "--version") return result();
            if (c.command === "sf" && c.args[0] === "data")
                return org === null ? result({ code: 1 }) : result({ stdout: org });
            if (c.command === "git" && c.args.includes("get-url") && variables !== null)
                return result({ stdout: "https://github.com/o/force-x.git\n" });
            if (c.command === "gh" && c.args[0] === "variable" && variables !== null && variables !== "error")
                return result({
                    stdout: JSON.stringify(Object.entries(variables).map(([name, value]) => ({ name, value }))),
                });
            if (c.command === "node") return result({ code: typecheckCode, output: "ApexPage ok ok\n" });
            return result({ code: 1 });
        },
        [],
        env,
    );
    t.files.set("tc.js", "");
    const removed: string[] = [];
    const deps = {
        typecheckJs: "tc.js",
        changesetFile: "cs.txt",
        capabilityFile: "cap.txt",
        makeTempDir: () => "/tmp/w",
        removeDir: (p: string) => void removed.push(p),
    };
    return { t, deps, removed };
}
const always =
    (a: Answer | "need"): Ask =>
    async () =>
        a;
const ranNode = (t: ReturnType<typeof fakeToolbox>) =>
    t.calls.some((c) => c.command === "node" && c.args.includes("--org"));

test("coverageReport: 区分ごとの数と、別名（CustomLabels → CustomLabel）", () => {
    const lines = coverageReport(
        "# x\nApexPage\nCustomLabels\nQueue\nFlow\nNew\n",
        "ApexPage\tok\tok\nCustomLabel\tok\tok\nQueue\tok\tunknown\nFlow\tng\tok\n",
    );
    assert.equal(lines[0], "変更セットで扱える種類: 5");
    assert.match(lines[1] ?? "", / {3}2（40%）$/);
    assert.ok(lines.includes("【まだ試していない】"));
    assert.ok(lines.includes("New"));
});

test("foldLine: 空白で 110 文字までに折る", () => {
    const long = Array.from({ length: 40 }, (_, i) => `Type${i}`).join(", ");
    for (const l of foldLine(long)) assert.ok(l.length <= 110);
    assert.equal(foldLine(long).join(""), long);
});

test("Developer Edition: 一時フォルダで lib/typecheck.js を動かし、消す", async () => {
    const s = setup();
    assert.equal(await runTestTypes(["--org", "mydev", "--only", "ApexPage"], s.t.box, s.deps, always("yes")), 0);
    const call = s.t.calls.find((c) => c.command === "node");
    assert.deepEqual(call?.args, [
        "tc.js",
        "--org",
        "mydev",
        "--work",
        "/tmp/w",
        "--mode",
        "full",
        "--out",
        "./sf-test-types-result.txt",
        "--only",
        "ApexPage",
    ]);
    assert.deepEqual(s.removed, ["/tmp/w"]);
    assert.ok(s.t.out.includes("ApexPage ok ok"));
});

test("安全の確認: 本番・判定できない・読めない・予約名・Actions の上・--org なしは、何もせずに止める", async () => {
    const cases: [ReturnType<typeof setup>, string[]][] = [
        [setup(orgJson(false, "Enterprise Edition")), ["--org", "x"]],
        [setup(orgJson(false, "")), ["--org", "x"]],
        [setup(null), ["--org", "x"]],
        [setup(), ["--org", "prod"]],
        [setup(orgJson(true), 0, { GITHUB_ACTIONS: "true" }), ["--org", "x", "-y"]],
        [setup(), []],
    ];
    for (const [s, args] of cases) {
        assert.equal(await runTestTypes(args, s.t.box, s.deps, always("yes")), 1, args.join(" "));
        assert.equal(ranNode(s.t), false, args.join(" "));
    }
});

test("共有の組織: 別名でつないでいても、組織 ID が段階と同じなら、確認を省いても（-y）何もせずに止める", async () => {
    const s = setup(orgJson(true), 0, {}, { SF_ORG_ID_STG: "00D000000000001AAA" });
    assert.equal(await runTestTypes(["--org", "mybox", "-y"], s.t.box, s.deps, always("yes")), 1);
    assert.equal(ranNode(s.t), false);
    assert.match(s.t.err.join("\n"), /mybox は、共有環境（本番・staging・develop）の組織/);
});

test("共有の組織: ID が違えば動く。GitHub から読めなければ、警告を出して、名前と種類だけで判定する", async () => {
    const own = setup(orgJson(true), 0, {}, { SF_ORG_ID_STG: "00D000000000002AAA" });
    assert.equal(await runTestTypes(["--org", "mybox"], own.t.box, own.deps, always("yes")), 0);
    assert.equal(ranNode(own.t), true);
    const unread = setup(orgJson(true), 0, {}, "error");
    assert.equal(await runTestTypes(["--org", "mybox"], unread.t.box, unread.deps, always("yes")), 0);
    assert.match(unread.t.err.join("\n"), /\[WARNING\] 共有の組織/);
});

test("確認で N なら止める（--list も）。-y なら聞かない。答えがなければ 20", async () => {
    const s = setup();
    assert.equal(await runTestTypes(["--list"], s.t.box, s.deps, always("no")), 1);
    assert.equal(s.t.calls.length, 0);
    const y = setup();
    assert.equal(await runTestTypes(["--list", "-y"], y.t.box, y.deps, always("no")), 0);
    assert.equal(await runTestTypes(["--org", "x"], setup().t.box, setup().deps, always("need")), 20);
});

test("lib/typecheck.js が 3 なら警告で 0、それ以外の失敗は 1", async () => {
    const a = setup(orgJson(true), 3);
    assert.equal(await runTestTypes(["--org", "x", "--validate-only"], a.t.box, a.deps, always("yes")), 0);
    assert.match(a.t.err.join("\n"), /リリース・削除できない種類があります/);
    const b = setup(orgJson(true), 1);
    assert.equal(await runTestTypes(["--org", "x"], b.t.box, b.deps, always("yes")), 1);
});

test("安全の確認のあと、接続先を示してもう一度聞く。N なら、何もせずに止める", async () => {
    const s = setup();
    let asked = 0;
    const ask: Ask = async () => (++asked === 1 ? "yes" : "no");
    assert.equal(await runTestTypes(["--org", "mydev"], s.t.box, s.deps, ask), 1);
    assert.equal(asked, 2);
    assert.equal(ranNode(s.t), false);
    assert.match(s.t.err.join("\n"), /接続先: mydev \//);
});
