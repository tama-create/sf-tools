// tests/e2e/github.ts のテスト（gh は偽物。操作してよいリポジトリの照合・コメントの確認・リリースの印・実行の取り消し）
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRepo, E2eRepo } from "../e2e/github.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

const REPO = "my-org/force-e2e-20261206-123456";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const ENV = { E2E_OWNER: "my-org", E2E_POLL_SEC: "0" };

const ghArgs = (c: Call): string => c.args.join(" ");

test("操作してよいリポジトリ: オーナーが鍵一式と同じで、名前がテスト用の形のものだけ。ガードを通っていなければ動かない", () => {
    const env = { E2E_OWNER: "my-org" };
    checkRepo(env, true, REPO);
    for (const bad of [
        "other-org/force-e2e-20261206-123456", // オーナーが違う
        "my-org/force-test-ts", // 名前が違う
        "my-org/force-e2e-20261206-123456/x", // 名前が違う
        "force-e2e-20261206-123456", // オーナーがない
        "/force-e2e-20261206-123456", // オーナーが空
        "",
    ]) {
        assert.throws(() => checkRepo(env, true, bad), /テスト用ではないリポジトリ/, bad);
    }
    assert.throws(() => checkRepo(env, false, REPO), /ガードを通っていない/);
    assert.throws(() => checkRepo({}, true, REPO), /テスト用ではない/, "鍵一式にオーナーがなければ、どれも通さない");
    const t = fakeToolbox(undefined, [], ENV);
    assert.throws(() => new E2eRepo(t.box, true, "other-org/force-e2e-20261206-123456"), /テスト用ではない/);
    assert.throws(() => new E2eRepo(t.box, false, REPO), /ガードを通っていない/);
    assert.equal(t.calls.length, 0);
});

test("PR の作成・マージ・クローズ: 番号は出力の URL の末尾。本文は決まった文。失敗は null・false", async () => {
    const t = fakeToolbox(
        (c) =>
            ghArgs(c).startsWith("pr create")
                ? result({ stdout: "https://github.com/my-org/x/pull/42\n" })
                : ghArgs(c).startsWith("pr view")
                  ? result({ stdout: `${"a".repeat(40)}\n` })
                  : result(),
        [],
        ENV,
    );
    const r = new E2eRepo(t.box, true, REPO);
    assert.equal(await r.prCreate("feature/x", "題名"), "42");
    const create = t.calls[0]?.args ?? [];
    assert.equal(create[create.indexOf("--base") + 1], "main");
    assert.match(create[create.indexOf("--body") + 1] ?? "", /リポジトリごと削除されます/);
    await r.prCreate("feature/x", "題名", "staging");
    assert.equal(t.calls[1]?.args[t.calls[1].args.indexOf("--base") + 1], "staging");
    assert.equal(await r.prMerge("42"), true);
    assert.equal(await r.prClose("42"), true);
    const merge = t.calls.find((c) => c.args[1] === "merge")?.args;
    assert.deepEqual(merge, ["pr", "merge", "42", "-R", REPO, "--merge", "--match-head-commit", "a".repeat(40)]);
    const bad = new E2eRepo(fakeToolbox(() => result({ code: 1 }), [], ENV).box, true, REPO);
    assert.equal(await bad.prCreate("a", "b"), null);
    assert.equal(await bad.prMerge("1"), false);
});

test("PR のマージ: ブランチ保護で押せない間は待つ。越えるマージは --admin を付ける", async () => {
    const states = ["UNKNOWN", "BLOCKED", "CLEAN"];
    const t = fakeToolbox(
        (c) => {
            const j = ghArgs(c);
            if (j.includes("mergeStateStatus")) return result({ stdout: `${states.shift() ?? "CLEAN"}\n` });
            return j.startsWith("pr view") ? result({ stdout: `${SHA}\n` }) : result();
        },
        [],
        ENV,
    );
    const r = new E2eRepo(t.box, true, REPO);
    assert.equal(await r.prMerge("42"), true);
    assert.equal(t.calls.filter((c) => ghArgs(c).includes("mergeStateStatus")).length, 3);
    assert.equal(ghArgs(t.calls.at(-1) as Call).includes("--admin"), false);
    assert.equal(await r.prMergeBypass("42"), true);
    assert.equal(t.calls.at(-1)?.args.at(-1), "--admin");
});

test("コメントの確認: 反映の遅れに備えてやり直す。見つからなければ false。取得の失敗は「含まれていない」と取り違えない", async () => {
    let n = 0;
    const later = fakeToolbox(() => result({ stdout: ++n < 3 ? "古いコメント" : "古いコメント\n---\n検証 OK" }), [], {
        ...ENV,
        E2E_COMMENT_TRIES: "5",
    });
    const r = new E2eRepo(later.box, true, REPO);
    assert.equal(await r.commentHas("7", "検証 OK"), true);
    assert.equal(later.calls.length, 3);

    const never = fakeToolbox(() => result({ stdout: "ない" }), [], { ...ENV, E2E_COMMENT_TRIES: "2" });
    assert.equal(await new E2eRepo(never.box, true, REPO).commentHas("7", "検証 OK"), false);
    assert.equal(never.calls.length, 2);

    const absent = new E2eRepo(fakeToolbox(() => result({ stdout: "別の文" }), [], ENV).box, true, REPO);
    assert.equal(await absent.commentAbsent("7", "検証 OK"), true);
    const present = new E2eRepo(fakeToolbox(() => result({ stdout: "検証 OK" }), [], ENV).box, true, REPO);
    assert.equal(await present.commentAbsent("7", "検証 OK"), false);
    const down = new E2eRepo(fakeToolbox(() => result({ code: 1 }), [], ENV).box, true, REPO);
    assert.equal(await down.commentAbsent("7", "検証 OK"), false, "取得に失敗したら、含まれていないとは言わない");
    assert.equal(await down.commentHas("7", "x"), false);
});

test("PR の先端のコミット: 40 桁の 16 進だけ", async () => {
    const ok = new E2eRepo(fakeToolbox(() => result({ stdout: `${SHA}\n` }), [], ENV).box, true, REPO);
    assert.equal(await ok.prHeadSha("7"), SHA);
    const bad = new E2eRepo(fakeToolbox(() => result({ stdout: "xyz" }), [], ENV).box, true, REPO);
    assert.equal(await bad.prHeadSha("7"), null);
    const down = new E2eRepo(fakeToolbox(() => result({ code: 1 }), [], ENV).box, true, REPO);
    assert.equal(await down.prHeadSha("7"), null);
});

test("リリースの印: 同じ context の一番新しい状態が success で、付けたのが github-actions[bot] のときだけ", async () => {
    const rows = (...r: string[]) =>
        new E2eRepo(fakeToolbox(() => result({ stdout: `${r.join("\n")}\n` }), [], ENV).box, true, REPO);
    assert.equal(await rows("2026-12-06T10:00:00Z success github-actions[bot]").releaseMarkOk(SHA, "main"), true);
    // 新しいものが優先（古い success のあとに failure）
    assert.equal(
        await rows(
            "2026-12-06T10:00:00Z success github-actions[bot]",
            "2026-12-06T11:00:00Z failure github-actions[bot]",
        ).releaseMarkOk(SHA, "main"),
        false,
    );
    // 行の並びが逆でも、日時で決める
    assert.equal(
        await rows(
            "2026-12-06T11:00:00Z success github-actions[bot]",
            "2026-12-06T10:00:00Z failure github-actions[bot]",
        ).releaseMarkOk(SHA, "main"),
        true,
    );
    // 人が付けた印は認めない
    assert.equal(await rows("2026-12-06T10:00:00Z success some-user").releaseMarkOk(SHA, "main"), false);
    assert.equal(await rows().releaseMarkOk(SHA, "main"), false);
    // 入力の形が違うものは、gh を呼ばずに false
    const t = fakeToolbox(undefined, [], ENV);
    const r = new E2eRepo(t.box, true, REPO);
    assert.equal(await r.releaseMarkOk("abc", "main"), false);
    assert.equal(await r.releaseMarkOk(SHA, 'main"; x'), false);
    assert.equal(t.calls.length, 0);
    // 取得に失敗したら false。クエリは、context を段階で絞る
    const q = fakeToolbox(() => result({ code: 1 }), [], ENV);
    assert.equal(await new E2eRepo(q.box, true, REPO).releaseMarkOk(SHA, "staging"), false);
    assert.ok(ghArgs(q.calls[0] as Call).includes("sf-tools/released-staging"));
    assert.ok(ghArgs(q.calls[0] as Call).includes("--paginate"));
});

test("実行の取り消し: 待ち・実行中の PR の実行だけを、ブランチで絞って取り消す。取り消せなくても止めない", async () => {
    const t = fakeToolbox(
        (c) => {
            const a = ghArgs(c);
            if (a.startsWith("run list") && a.includes("--status queued")) return result({ stdout: "101\nabc\n102\n" });
            if (a.startsWith("run list")) return result({ stdout: "201" });
            if (a.startsWith("run cancel 102")) return result({ code: 1 });
            return result();
        },
        [],
        ENV,
    );
    await new E2eRepo(t.box, true, REPO).cancelPrRuns("feature/x");
    const lists = t.calls.filter((c) => c.args[1] === "list");
    assert.equal(lists.length, 2);
    for (const c of lists) {
        assert.ok(ghArgs(c).includes("--branch feature/x") && ghArgs(c).includes("--event pull_request"));
    }
    assert.deepEqual(
        t.calls.filter((c) => c.args[1] === "cancel").map((c) => c.args[2]),
        ["101", "102", "201"],
        "数字でない ID は、取り消しに渡さない",
    );
});

test("リリースの印がないこと: 取得できて、印がないときだけ true。取得の失敗は、「ない」と取り違えず false", async () => {
    const rows = (...r: string[]) =>
        new E2eRepo(fakeToolbox(() => result({ stdout: `${r.join("\n")}\n` }), [], ENV).box, true, REPO);
    assert.equal(await rows().releaseMarkAbsent(SHA, "main"), true);
    assert.equal(await rows("2026-12-06T10:00:00Z success some-user").releaseMarkAbsent(SHA, "main"), true);
    assert.equal(await rows("2026-12-06T10:00:00Z success github-actions[bot]").releaseMarkAbsent(SHA, "main"), false);
    assert.equal(
        await new E2eRepo(fakeToolbox(() => result({ code: 1 }), [], ENV).box, true, REPO).releaseMarkAbsent(
            SHA,
            "main",
        ),
        false,
    );
    assert.equal(await rows().releaseMarkAbsent("abc", "main"), false, "形が違う入力は、false");
});

test("ファイルの有無: 404 は「なし」・通信の失敗は「判断できない」。削除は、なしなら成功・判断できなければ失敗", async () => {
    const mk = (respond: (a: string) => ReturnType<typeof result>) =>
        new E2eRepo(fakeToolbox((c) => respond(ghArgs(c)), [], ENV).box, true, REPO).gh;
    assert.equal(await mk(() => result({ stdout: "abc123\n" })).fileProbe("main", "a.txt"), "present");
    assert.equal(
        await mk(() => result({ code: 1, stderr: "gh: Not Found (HTTP 404)" })).fileProbe("main", "a.txt"),
        "absent",
    );
    assert.equal(await mk(() => result({ code: 1, stderr: "connection reset" })).fileProbe("main", "a.txt"), "unknown");
    assert.equal(await mk(() => result({ code: 0, stdout: "" })).fileProbe("main", "a.txt"), "unknown");
    // 削除: なし（404）なら、何もせず成功。判断できなければ、失敗（消せたことにしない）
    const deleted: string[] = [];
    const absent = mk((a) => {
        if (a.includes("-X DELETE")) deleted.push(a);
        return result({ code: 1, stderr: "HTTP 404" });
    });
    assert.equal(await absent.fileDelete("main", "a.txt", "m"), true);
    assert.equal(deleted.length, 0);
    assert.equal(await mk(() => result({ code: 1, stderr: "timeout" })).fileDelete("main", "a.txt", "m"), false);
    // あるなら、消す
    const del: string[] = [];
    const present = mk((a) => {
        if (a.includes("-X DELETE")) {
            del.push(a);
            return result();
        }
        return result({ stdout: "sha1\n" });
    });
    assert.equal(await present.fileDelete("main", "a.txt", "m"), true);
    assert.equal(del.length, 1);
});
