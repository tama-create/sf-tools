import assert from "node:assert/strict";
import { test } from "node:test";
import { indexMark, kvGet, kvSet, migrateOldMark, parseIndex, selectLogs } from "../../../src/core/log/log-select.ts";

const id = (n: number): string => `07L${String(n).padStart(12, "0")}`;
const row = (n: number, start: string): string => `x\t${id(n)}\t${start}\top`;
const idx = (...rows: string[]): string[] => parseIndex(rows.map((r) => `${r}\n`).join(""));

test("parseIndex: 書きかけの最後の行は除く", () => {
    assert.deepEqual(parseIndex("a\nb\nc"), ["a", "b"]);
    assert.deepEqual(parseIndex(""), []);
});

test("indexMark: 行数と最後の ID", () => {
    assert.deepEqual(indexMark([]), { line: 0, id: "" });
    assert.deepEqual(indexMark(idx(row(1, "2026-12-04T00:00:01Z"))), { line: 1, id: id(1) });
});

test("kvGet・kvSet", () => {
    assert.equal(kvGet("A=1\r\nB=2\n", "A"), "1");
    assert.equal(kvGet("A=1\n", "Z"), "");
    assert.equal(kvSet("A=1\nB=2\n", { B: "3", C: "4" }), "A=1\nB=3\nC=4\n");
});

const now = "2026-12-04T12:00:00Z";

test("しおりの行より後だけを選ぶ", () => {
    const lines = idx(row(1, "2026-12-04T00:00:01Z"), row(2, "2026-12-04T00:00:02Z"), row(3, "2026-12-04T00:00:03Z"));
    const s = selectLogs({ lines, lastReadLine: "1", lastReadId: id(1), sinceMin: null, now, max: 50 });
    assert.equal(s.mode, "line");
    assert.equal(s.entries.length, 2);
    assert.equal(s.advance, true);
});

test("行がずれていれば ID で探し直して警告する", () => {
    const lines = idx(row(9, "2026-12-04T00:00:00Z"), row(1, "2026-12-04T00:00:01Z"), row(2, "2026-12-04T00:00:02Z"));
    const s = selectLogs({ lines, lastReadLine: "1", lastReadId: id(1), sinceMin: null, now, max: 50 });
    assert.equal(s.entries.length, 1);
    assert.match(s.warnings[0] ?? "", /探し直しました（1 → 2 行目）/);
});

test("しおりが使えなければ直近 30 分（警告つき）", () => {
    const lines = idx(row(1, "2026-12-04T10:00:00Z"), row(2, "2026-12-04T11:45:00Z"));
    const s = selectLogs({ lines, lastReadLine: "5", lastReadId: id(7), sinceMin: null, now, max: 50 });
    assert.equal(s.mode, "time");
    assert.deepEqual(s.entries, [row(2, "2026-12-04T11:45:00Z")]);
    assert.equal(s.warnings.length, 1);
});

test("しおりが空なら警告なしで 30 分。0 と空なら全部", () => {
    const lines = idx(row(1, "2026-12-04T10:00:00Z"), row(2, "2026-12-04T11:45:00Z"));
    const a = selectLogs({ lines, lastReadLine: "", lastReadId: "", sinceMin: null, now, max: 50 });
    assert.equal(a.warnings.length, 0);
    assert.equal(a.entries.length, 1);
    const b = selectLogs({ lines, lastReadLine: "0", lastReadId: "", sinceMin: null, now, max: 50 });
    assert.equal(b.entries.length, 2);
});

test("--since はしおりを使わず、進めない", () => {
    const lines = idx(row(1, "2026-12-04T10:00:00Z"), row(2, "2026-12-04T11:45:00Z"));
    const s = selectLogs({ lines, lastReadLine: "2", lastReadId: id(2), sinceMin: 180, now, max: 50 });
    assert.equal(s.entries.length, 2);
    assert.equal(s.advance, false);
});

test("--max を超えたら新しいほうを残して注意する", () => {
    const lines = idx(row(1, "2026-12-04T00:00:01Z"), row(2, "2026-12-04T00:00:02Z"), row(3, "2026-12-04T00:00:03Z"));
    const s = selectLogs({ lines, lastReadLine: "0", lastReadId: "", sinceMin: null, now, max: 2 });
    assert.deepEqual(
        s.entries.map((l) => l.split("\t")[1]),
        [id(2), id(3)],
    );
    assert.match(s.notes[0] ?? "", /入れなかった古いログ: 1 本/);
});

test("migrateOldMark: 古い .state（LAST_READ・LAST_READ_IDS）を、目録の行のしおりに移す", () => {
    const t = "2026-12-04T00:00:02Z";
    const lines = idx(row(1, "2026-12-04T00:00:01Z"), row(2, t), row(3, t), row(4, "2026-12-04T00:00:03Z"));
    // 同じ秒の 2 は読んだ・3 はまだ → 2 行目までを読んだ
    assert.deepEqual(migrateOldMark(lines, t, `${id(2)}`), { line: 2, id: id(2) });
    assert.deepEqual(migrateOldMark(lines, t, ""), { line: 1, id: id(1) });
    assert.deepEqual(migrateOldMark(lines, "2026-12-04T00:00:00Z", ""), { line: 0, id: "" });
    assert.deepEqual(migrateOldMark(lines, "2026-12-05T00:00:00Z", ""), { line: 4, id: id(4) });
    assert.equal(migrateOldMark(lines, "", ""), null);
    assert.equal(migrateOldMark(lines, "2026-12-04 00:00:00", ""), null);
    const s = selectLogs({ lines, lastReadLine: "2", lastReadId: id(2), sinceMin: null, now, max: 50 });
    assert.deepEqual(s.entries, [lines[2], lines[3]]);
});
