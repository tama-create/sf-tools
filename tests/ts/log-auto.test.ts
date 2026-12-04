import assert from "node:assert/strict";
import { test } from "node:test";
import { CONSENT_VERSION, runLogAuto } from "../../src/core/log-auto.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

const UID = "005000000000001AAA";
const OID = "00D000000000001AAA";
const LOCK = { lock: { take: async () => true, drop: () => {} } };

const ok = () => fakeToolbox(() => result({ stdout: JSON.stringify({ result: { id: UID, orgId: OID } }) }), [], { SF_TARGET_ORG: "dev" });

test("auto on: .consent に答えを書く（ほかの行は残す）", async () => {
  const t = ok();
  t.files.set("logs/apex/.consent", "AUTO=off\nEXTRA=1\n");
  assert.equal(await runLogAuto(["on"], t.box, LOCK), 0);
  const c = t.files.get("logs/apex/.consent") ?? "";
  assert.match(c, /^AUTO=on$/m);
  assert.match(c, /^ORG=dev$/m);
  assert.match(c, new RegExp(`^ORG_ID=${OID}$`, "m"));
  assert.match(c, new RegExp(`^VERSION=${CONSENT_VERSION}$`, "m"));
  assert.match(c, /^EXTRA=1$/m);
});

test("CONSENT_VERSION はシェル版と同じ", async () => {
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync("bin/sf-log.sh", "utf8"), new RegExp(`CONSENT_VERSION="${CONSENT_VERSION}"`));
});

test("on/off 以外・ユーザーを読めないときは 1 で、書かない", async () => {
  const t = ok();
  assert.equal(await runLogAuto(["yes"], t.box, LOCK), 1);
  const bad = fakeToolbox(() => result({ code: 1, stdout: JSON.stringify({ name: "NoAuth" }) }), [], { SF_TARGET_ORG: "dev" });
  assert.equal(await runLogAuto(["off"], bad.box, LOCK), 1);
  assert.equal(bad.files.has("logs/apex/.consent"), false);
  assert.match(bad.err.join("\n"), /NoAuth/);
});

test("別の環境（シェル版など）が扱っていれば止める。ロックが取れなければ書かない", async () => {
  const NOW = Math.floor(new Date(2026, 11, 1, 9, 5, 7).getTime() / 1000);
  const t = ok();
  t.files.set("logs/apex/.claim", `RUNTIME=gitbash\nAT=${NOW - 60}\n`);
  assert.equal(await runLogAuto(["on"], t.box, LOCK), 1);
  assert.match(t.err.join("\n"), /別の環境（gitbash）で、デバッグログを取っています/);
  assert.equal(t.files.has("logs/apex/.consent"), false);
  const u = ok();
  assert.equal(await runLogAuto(["on"], u.box, { lock: { take: async () => false, drop: () => {} } }), 1);
  assert.equal(u.files.has("logs/apex/.consent"), false);
  assert.match(u.err.join("\n"), /答えを書けませんでした/);
});
