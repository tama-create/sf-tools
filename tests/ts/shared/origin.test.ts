// src/core/shared/origin.ts のテスト（偽物の道具の箱で、git の応答を決める）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    discoverClones,
    originProblem,
    originRepo,
    projectHere,
    redactedOrigin,
} from "../../../src/core/shared/origin.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

/** -C の場所ごとに、origin の URL を決める（null は origin なし） */
function boxWith(urls: Record<string, string | null>, files: string[] = []) {
    const t = fakeToolbox((call) => {
        const i = call.args.indexOf("-C");
        const dir = i >= 0 ? (call.args[i + 1] as string) : ".";
        const url = urls[dir];
        return url === undefined || url === null
            ? result({ code: 2, stderr: "no origin" })
            : result({ stdout: `${url}\n` });
    });
    for (const f of files) t.files.set(f, "");
    return t;
}

test("origin: GitHub なら owner と repo・origin なし・GitHub 以外を見分ける", async () => {
    const t = boxWith({ ".": "https://github.com/o/force-a.git", gl: "https://gitlab.com/o/r", none: null });
    assert.deepEqual(await originRepo(t.box), { kind: "ok", owner: "o", repo: "force-a" });
    assert.deepEqual(await originRepo(t.box, "gl"), { kind: "notGithub" });
    assert.deepEqual(await originRepo(t.box, "none"), { kind: "none" });
    assert.deepEqual(t.calls[1]?.args, ["-C", "gl", "remote", "get-url", "origin"]);
});

test("今いるプロジェクト: フォルダの名前は見ず、一番上のフォルダか・origin が force-XXXX かで決める", async () => {
    const at = (url: string | null, prefix: string | null = "") =>
        projectHere(
            fakeToolbox(({ args }) => {
                if (args.includes("--show-prefix"))
                    return prefix === null ? result({ code: 128 }) : result({ stdout: `${prefix}\n` });
                return url === null ? result({ code: 2 }) : result({ stdout: `${url}\n` });
            }).box,
        );
    for (const repo of ["force-a", "Force-A"])
        assert.deepEqual(await at(`https://github.com/o/${repo}.git`), { kind: "ok", owner: "o", repo });
    for (const [url, prefix, reason] of [
        ["https://github.com/o/shop.git", "", /origin が o\/shop で、プロジェクトの force-XXXX ではありません/],
        ["https://github.com/o/force-.git", "", /ではありません/],
        ["https://github.com/o/force-a.git", "sf-tools/", /一番上のフォルダで実行してください/],
        ["https://github.com/o/force-a.git", null, /force-\* ディレクトリの中ではありません/],
        ["git@work:o/force-a.git", "", /GitHub のリポジトリではありません/],
        [null, "", /URL を取得できません/],
    ] as const) {
        const got = await at(url, prefix);
        assert.match(got.kind === "stopped" ? got.reason : "", reason, `${url} ${prefix}`);
    }
});

test("止める理由の文: URL の認証情報を出さない", async () => {
    const t = boxWith({ tok: "https://user:secret123@gitlab.com/o/r", none: null, ok: "git@github.com:o/r.git" });
    const msg = await originProblem(t.box, "tok");
    assert.equal(msg, "origin が GitHub のリポジトリではありません: https://***@gitlab.com/o/r");
    assert.ok(!msg?.includes("secret123"));
    assert.equal(await originProblem(t.box, "none"), "git remote（origin）の URL を取得できません。");
    assert.equal(await originProblem(t.box, "ok"), null);
});

test("伏せた origin: 認証情報を伏せる・なければ「なし」", async () => {
    const t = boxWith({
        a: "https://x-access-token:TOKEN@github.com/o/force-a",
        b: "https://github.com/o/force-b",
        c: null,
    });
    assert.equal(await redactedOrigin(t.box, "a"), "https://***@github.com/o/force-a");
    assert.equal(await redactedOrigin(t.box, "b"), "https://github.com/o/force-b");
    assert.equal(await redactedOrigin(t.box, "c"), "なし");
});

test("クローンの発見: force- の GitHub のリポジトリだけ・重複なし・バイト順", async () => {
    const urls = {
        "base/j1/force-a": "https://github.com/o/force-a",
        "base/j2/force-a": "https://github.com/o/force-a",
        "base/j1/force-b": "git@github.com:Acme/force-b.git",
        "base/j1/force-gl": "https://gitlab.com/o/force-gl",
        "base/j1/force-other": "https://github.com/o/notforce",
        "base/j1/force-bare": "https://github.com/o/force-",
        "base/j1/force-nogit": "https://github.com/o/force-nogit",
    };
    const files = Object.keys(urls)
        .filter((k) => !k.endsWith("nogit"))
        .map((k) => `${k}/.git`);
    files.push("base/j1/readme.txt");
    const t = boxWith(urls, files);
    assert.deepEqual(await discoverClones(t.box, "base"), [
        { owner: "Acme", repo: "force-b" },
        { owner: "o", repo: "force-a" },
    ]);
});
