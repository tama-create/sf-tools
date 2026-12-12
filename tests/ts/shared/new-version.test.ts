import assert from "node:assert/strict";
import { test } from "node:test";
import { isNewer, newVersionNotice } from "../../../src/core/shared/new-version.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const STAMP = "/home/u/.sft-update-check";

test("isNewer: 正式な版は試しの版より新しい・試しの版は番号で比べる・読めない版は新しいとしない", () => {
    assert.equal(isNewer("1.4.0", "1.4.0-dev.5"), true);
    assert.equal(isNewer("1.4.0-dev.5", "1.4.0"), false);
    assert.equal(isNewer("1.4.0-dev.10", "1.4.0-dev.9"), true);
    assert.equal(isNewer("1.4.0-dev.5", "1.4.0-dev.5"), false);
    assert.equal(isNewer("1.10.0", "1.9.9"), true);
    assert.equal(isNewer("2.0.0-dev.1", "1.9.9"), true);
    assert.equal(isNewer("x", "1.0.0"), false);
});

const tags = (c: Call) =>
    c.command === "npm"
        ? result({ stdout: JSON.stringify({ latest: "1.4.0-dev.1", next: "1.4.0-dev.6" }) })
        : result({ code: 1 });

test("試しの版は next と比べる。結果を記録し、24 時間は問い合わせない", async () => {
    const t = fakeToolbox(tags);
    const notice = await newVersionNotice(t.box, { current: "1.4.0-dev.5", stampFile: STAMP });
    assert.match(notice ?? "", /今 1\.4\.0-dev\.5 → 1\.4\.0-dev\.6/);
    assert.equal(t.calls.length, 1);
    await newVersionNotice(t.box, { current: "1.4.0-dev.5", stampFile: STAMP });
    assert.equal(t.calls.length, 1, "記録があるので、問い合わせない");
});

test("npm 12 の出力（札の一覧が配列に包まれる）でも、知らせる", async () => {
    const t = fakeToolbox((c) =>
        c.command === "npm"
            ? result({ stdout: JSON.stringify([{ latest: "1.4.0-dev.1", next: "1.4.0-dev.6" }]) })
            : result({ code: 1 }),
    );
    const notice = await newVersionNotice(t.box, { current: "1.4.0-dev.5", stampFile: STAMP });
    assert.match(notice ?? "", /今 1\.4\.0-dev\.5 → 1\.4\.0-dev\.6/);
});

test("同じ版・新しくない版・問い合わせの失敗・Actions・SFT_NO_UPDATE_CHECK は、知らせない", async () => {
    assert.equal(await newVersionNotice(fakeToolbox(tags).box, { current: "1.4.0-dev.6", stampFile: STAMP }), null);
    assert.equal(
        await newVersionNotice(fakeToolbox(() => result({ code: 1 })).box, {
            current: "1.4.0-dev.5",
            stampFile: STAMP,
        }),
        null,
    );
    assert.equal(
        await newVersionNotice(fakeToolbox(() => result({ stdout: "ゴミ" })).box, {
            current: "1.4.0-dev.5",
            stampFile: STAMP,
        }),
        null,
    );
    const a = fakeToolbox(tags, [], { GITHUB_ACTIONS: "true" });
    assert.equal(await newVersionNotice(a.box, { current: "1.4.0-dev.5", stampFile: STAMP }), null);
    assert.equal(a.calls.length, 0);
    const n = fakeToolbox(tags, [], { SFT_NO_UPDATE_CHECK: "1" });
    assert.equal(await newVersionNotice(n.box, { current: "1.4.0-dev.5", stampFile: STAMP }), null);
});

test("正式な版は latest と比べる。記録が壊れていれば、確かめ直す", async () => {
    const t = fakeToolbox((c) =>
        c.command === "npm"
            ? result({ stdout: JSON.stringify({ latest: "1.5.0", next: "1.6.0-dev.1" }) })
            : result({ code: 1 }),
    );
    t.files.set(STAMP, "壊れた記録");
    assert.match((await newVersionNotice(t.box, { current: "1.4.0", stampFile: STAMP })) ?? "", /今 1\.4\.0 → 1\.5\.0/);
    assert.equal(t.calls.length, 1);
});

test("記録: 24 時間たてば問い合わせ直す・札が違えば使わない・未来の時刻は使わない・失敗は 5 分試さない・開発中の版は比べない", async () => {
    const day = 24 * 60 * 60 * 1000;
    const mk = (rec: object) => {
        const t = fakeToolbox(tags);
        t.files.set(STAMP, JSON.stringify(rec));
        return t;
    };
    const now = fakeToolbox(tags).box.clock.now().getTime();
    const cur = { current: "1.4.0-dev.5", stampFile: STAMP };
    const old = mk({ at: now - day - 60_000, tag: "next", version: "1.4.0-dev.5" });
    assert.match((await newVersionNotice(old.box, cur)) ?? "", /dev\.6/);
    assert.equal(old.calls.length, 1);
    const otherTag = mk({ at: now, tag: "latest", version: "1.4.0-dev.5" });
    await newVersionNotice(otherTag.box, cur);
    assert.equal(otherTag.calls.length, 1);
    const future = mk({ at: now + day, tag: "next", version: "1.4.0-dev.5" });
    await newVersionNotice(future.box, cur);
    assert.equal(future.calls.length, 1);
    const failed = mk({ failedAt: now - 60_000 }); // 5 分以内
    assert.equal(await newVersionNotice(failed.box, cur), null);
    assert.equal(failed.calls.length, 0);
    const soon = mk({ failedAt: now - 60_000 });
    assert.equal(await newVersionNotice(soon.box, cur), null);
    const retry = mk({ failedAt: now - 10 * 60 * 1000 });
    await newVersionNotice(retry.box, cur);
    assert.equal(retry.calls.length, 1);
    const off = fakeToolbox(() => result({ code: 1 }));
    await newVersionNotice(off.box, cur);
    assert.ok("failedAt" in JSON.parse(off.files.get(STAMP) ?? "{}"), "失敗を記録する");
    const dev = fakeToolbox(tags);
    assert.equal(await newVersionNotice(dev.box, { current: "0.0.0-dev.0", stampFile: STAMP }), null);
    assert.equal(dev.calls.length, 0);
});
