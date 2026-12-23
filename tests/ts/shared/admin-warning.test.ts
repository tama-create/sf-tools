// 管理者専用の警告（src/core/shared/admin-warning.ts）: 形と文面・赤い色・どのコマンドも、この部品だけを使うこと
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { adminWarning } from "../../../src/core/shared/admin-warning.ts";
import { colorLines } from "../../../src/core/shared/log-format.ts";
import { fakeToolbox } from "../fake-toolbox.ts";

const widthOf = (s: string) => [...s].reduce((w, c) => w + ((c.codePointAt(0) ?? 0) > 0x7e ? 2 : 1), 0);
/** 枠の線（═ など）は、幅 1 として数える */
const boxWidth = (s: string) => widthOf(s.replace(/[╔╗╚╝║═]/g, "|"));

test("枠の中に、管理者専用の文と、することを出す。長い行でも、右の線がそろう", () => {
    const fake = fakeToolbox();
    adminWarning(fake.box, ["短い行", `とても長い行${"あ".repeat(40)}`]);
    const lines = fake.err.filter((l) => l !== "");
    assert.match(lines[0] ?? "", /^╔═+╗$/);
    assert.match(lines.at(-1) ?? "", /^╚═+╝$/);
    assert.match(lines[1] ?? "", /!! {2}このコマンドは管理者専用です/);
    assert.match(lines[2] ?? "", /管理者以外は絶対に実行しないでください/);
    assert.match(lines.join("\n"), /短い行/);
    assert.equal(new Set(lines.map(boxWidth)).size, 1);
});

test("枠の行は、赤の太字で出す。色を出せないときは、そのまま。ほかの枠線（見出しなど）には付けない", () => {
    const fake = fakeToolbox();
    adminWarning(fake.box, ["x"]);
    const esc = String.fromCharCode(27);
    for (const l of fake.err.filter((l) => l !== "")) {
        assert.equal(colorLines(l, true), `${esc}[1;31m${l}${esc}[0m`);
        assert.equal(colorLines(l, false), l);
    }
    for (const l of ["════════", "────────", "文中の ║ は対象外"]) assert.equal(colorLines(l, true), l);
});

test("管理者専用のコマンドは、どれもこの部品で警告する（文面を、別に書かない）", () => {
    const src = fileURLToPath(new URL("../../../src/", import.meta.url));
    const files = (readdirSync(src, { recursive: true }) as string[])
        .map((f) => f.replaceAll("\\", "/"))
        .filter((f) => f.endsWith(".ts"));
    const has = (text: RegExp) => files.filter((f) => text.test(readFileSync(join(src, f), "utf8"))).sort();
    assert.deepEqual(has(/このコマンドは管理者専用です|管理者以外は/), ["core/shared/admin-warning.ts"]);
    assert.deepEqual(has(/^ +adminWarning\(/m), [
        "core/daily/test-types.ts",
        "core/project/admin-gate.ts",
        "core/project/project-create.ts",
        "core/project/update-secret.ts",
        "core/project/update-workflows.ts",
    ]);
    // 調べてから変更するコマンドは、始めの確認（admin-gate.ts）を通す（順番は admin-gate.test.ts）
    assert.deepEqual(has(/await adminGate\(/), [
        "core/daily/metasync-source.ts",
        "core/project/project-reconnect.ts",
        "core/project/project-tier.ts",
        "core/project/project-upgrade.ts",
        "core/project/project-verify.ts",
    ]);
});
