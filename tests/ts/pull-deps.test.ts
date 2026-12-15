// src/io/pull-deps.ts の中身の印のテスト
import assert from "node:assert/strict";
import { test } from "node:test";
import { digest } from "../../src/io/pull-deps.ts";

const of = (text: string) => digest(Buffer.from(text));

test("中身の印: 改行コードと末尾の改行の違いは無視し、中身の違いとバイナリは区別する", () => {
    assert.equal(of("a\nb"), of("a\r\nb\r\n"));
    assert.equal(of("a\nb"), of("a\nb\n\n"));
    assert.notEqual(of("a\nb"), of("a\n\nb"));
    assert.notEqual(of("a\nb"), of("a\nb// c"));
    assert.notEqual(of("a\u0000"), of("a\u0000\n"));
});
