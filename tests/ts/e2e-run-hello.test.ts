// tests/e2e/run-hello.ts のテスト（書くファイル・Slack の応答の判定・失敗した実行の 1 回の再実行。GitHub への問い合わせは、偽物で受ける）
import assert from "node:assert/strict";
import { test } from "node:test";
import { HELLO_SET } from "../../src/core/project/verify-gh.ts";
import { type HelloEnv, runOkOrRetry, slackOk, writeRelease, writeRemove } from "../e2e/run-hello.ts";

function files() {
    const map = new Map<string, string>();
    return { map, rc: { writeFile: (p: string, t: string) => void map.set(p, t) } as never };
}

test("リリースで書くファイル: Hello World の 4 ファイルと deploy-target.txt（remove-target.txt は触らない）", () => {
    const f = files();
    writeRelease(f.rc, "/c/home/o/e2e-1/job/force-e2e-1", "job");
    const keys = [...f.map.keys()].map((k) => k.replaceAll("\\", "/"));
    for (const p of HELLO_SET.paths("all"))
        assert.ok(
            keys.some((k) => k.endsWith(p)),
            p,
        );
    assert.ok(keys.some((k) => k.endsWith("sf-tools/release/job/deploy-target.txt")));
    assert.ok(!keys.some((k) => k.endsWith("remove-target.txt")));
    assert.ok([...f.map.values()].some((v) => v.includes("@isTest")));
});

test("削除で書くファイル: remove-target.txt だけ（2 つのクラスを消す指定）", () => {
    const f = files();
    writeRemove(f.rc, "/c/home/o/e2e-1/job/force-e2e-1", "job");
    assert.equal(f.map.size, 1);
    const [k, v] = [...f.map.entries()][0] as [string, string];
    assert.ok(k.replaceAll("\\", "/").endsWith("sf-tools/release/job/remove-target.txt"));
    assert.match(v, /ApexClass:SfToolsE2eHello\b/);
    assert.match(v, /ApexClass:SfToolsE2eHelloTest/);
});

type Gh = {
    conclusion: (id: number) => Promise<string>;
    rerunAndWait: (id: number) => Promise<boolean>;
    gh: (a: string[]) => Promise<string | null>;
    log: (id: number) => Promise<string | null>;
};
function helloEnv(gh: Partial<Gh>): { h: HelloEnv; logs: string[] } {
    const logs: string[] = [];
    const h = {
        rc: { log: (l: string, t: string) => logs.push(`${l} ${t}`), env: {} },
        repo: {
            repo: "o/force-e2e-1",
            gh: {
                conclusion: async () => "success",
                rerunAndWait: async () => false,
                gh: async () => null,
                log: async () => null,
                ...gh,
            },
        },
        flaky: { count: 0 },
    } as unknown as HelloEnv;
    return { h, logs };
}

test("Slack の応答: 「Slack の応答:」か「Slack response:」の行に ok:true があれば成功", async () => {
    const ok = (text: string) => slackOk(helloEnv({ log: async () => text }).h, 1);
    assert.equal(await ok('x\nSlack の応答: {"ok":true,"ts":"1"}\ny'), true);
    assert.equal(await ok('Slack response: {"ok":true}'), true);
    assert.equal(await ok('Slack の応答: {"ok":false}'), false);
    assert.equal(await ok('{"ok":true} だが、見出しがない'), false);
    assert.equal(await slackOk(helloEnv({ log: async () => null }).h, 1), false);
});

test("失敗した実行: 成功ならそのまま。失敗なら 1 回だけ再実行し、成功すれば警告つきで成功（数える）。再実行でも失敗、再実行できなければ失敗", async () => {
    const okEnv = helloEnv({});
    assert.equal(await runOkOrRetry(okEnv.h, 1, "x"), true);
    assert.equal(okEnv.h.flaky.count, 0);
    let n = 0;
    const flaky = helloEnv({
        conclusion: async () => (++n === 1 ? "failure" : "success"),
        rerunAndWait: async () => true,
    });
    assert.equal(await runOkOrRetry(flaky.h, 1, "x"), true);
    assert.equal(flaky.h.flaky.count, 1);
    assert.ok(flaky.logs.some((l) => l.includes("再実行で成功しました")));
    const stillBad = helloEnv({ conclusion: async () => "failure", rerunAndWait: async () => true });
    assert.equal(await runOkOrRetry(stillBad.h, 1, "x"), false);
    assert.ok(stillBad.logs.some((l) => l.includes("再実行でも失敗しました")));
    const noRerun = helloEnv({ conclusion: async () => "failure", rerunAndWait: async () => false });
    assert.equal(await runOkOrRetry(noRerun.h, 1, "x"), false);
    assert.equal(noRerun.h.flaky.count, 0);
});
