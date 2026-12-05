import assert from "node:assert/strict";
import { test } from "node:test";
import { isNewer, newVersionNotice } from "../../src/core/new-version.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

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
  c.command === "npm" ? result({ stdout: JSON.stringify({ latest: "1.4.0-dev.1", next: "1.4.0-dev.6" }) }) : result({ code: 1 });

test("試しの版は next と比べる。結果を記録し、24 時間は問い合わせない", async () => {
  const t = fakeToolbox(tags);
  const notice = await newVersionNotice(t.box, { current: "1.4.0-dev.5", stampFile: STAMP });
  assert.match(notice ?? "", /今 1\.4\.0-dev\.5 → 1\.4\.0-dev\.6/);
  assert.equal(t.calls.length, 1);
  await newVersionNotice(t.box, { current: "1.4.0-dev.5", stampFile: STAMP });
  assert.equal(t.calls.length, 1, "記録があるので、問い合わせない");
});

test("同じ版・新しくない版・問い合わせの失敗・Actions・SFT_NO_UPDATE_CHECK は、知らせない", async () => {
  assert.equal(await newVersionNotice(fakeToolbox(tags).box, { current: "1.4.0-dev.6", stampFile: STAMP }), null);
  assert.equal(await newVersionNotice(fakeToolbox(() => result({ code: 1 })).box, { current: "1.4.0-dev.5", stampFile: STAMP }), null);
  assert.equal(
    await newVersionNotice(fakeToolbox(() => result({ stdout: "ゴミ" })).box, { current: "1.4.0-dev.5", stampFile: STAMP }),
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
    c.command === "npm" ? result({ stdout: JSON.stringify({ latest: "1.5.0", next: "1.6.0-dev.1" }) }) : result({ code: 1 }),
  );
  t.files.set(STAMP, "壊れた記録");
  assert.match((await newVersionNotice(t.box, { current: "1.4.0", stampFile: STAMP })) ?? "", /今 1\.4\.0 → 1\.5\.0/);
  assert.equal(t.calls.length, 1);
});
