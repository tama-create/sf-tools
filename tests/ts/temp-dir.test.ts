import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { removeTree } from "../../src/io/temp-dir.ts";

test("removeTree: 中身ごと消す。ないフォルダでも止めない", () => {
  const dir = mkdtempSync(join(tmpdir(), "sft-rt-"));
  writeFileSync(join(dir, "a.txt"), "x");
  removeTree(dir);
  assert.equal(existsSync(dir), false);
  removeTree(dir);
});
