// src/core/ の判定のテスト: 伏せ字・ログの形・Windows の起動ファイルの読み取り
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileLine, prefixLines, screenLines, stripTermCodes, timestamp } from "../../src/core/log-format.ts";
import { maskSecrets } from "../../src/core/mask.ts";
import { isUnsafeForCmd, parseNodeShim } from "../../src/core/windows-shim.ts";

test("伏せ字: GitHub・Slack・Salesforce のトークンを伏せる。ほかの文は変えない", () => {
  // テスト用の偽物の値は、秘密の検査に本物と見なされないように、組み立てて作る
  const github = `ghp_${"a1".repeat(10)}`;
  const fine = `github_pat_${"B2_".repeat(8)}`;
  const slack = `xoxb-${"1234-"}abcd`;
  const salesforce = `00D${"x".repeat(12)}!${"AQEA.abc_def".repeat(3)}`;
  const masked = maskSecrets(`a ${github} b ${fine} c ${slack} d ${salesforce} e`);
  assert.equal(masked, `a ghp_***masked*** b github_pat_***masked*** c xoxb-***masked*** d 00D${"x".repeat(12)}!***masked*** e`);
  assert.equal(maskSecrets("git push origin development"), "git push origin development");
});

test("ログの 1 行は、シェル版と同じ形", () => {
  const ts = timestamp(new Date(2026, 0, 2, 3, 4, 5));
  assert.equal(ts, "2026-01-02 03:04:05");
  assert.equal(fileLine(ts, "INFO", "開始"), "[2026-01-02 03:04:05] [INFO] 開始\n");
  assert.equal(fileLine(ts, "HEADER", "題"), "\n[2026-01-02 03:04:05] [=== 題 ===]\n");
  assert.equal(fileLine(ts, "CMD", "[sft x] git status"), "[2026-01-02 03:04:05] [CMD] Command: [sft x] git status\n");
});

test("画面の行: 色を付けないときは、制御の文字がない", () => {
  assert.deepEqual(screenLines("ERROR", "失敗", false), ["[ERROR] 失敗"]);
  assert.deepEqual(screenLines("CMD", "git status", false), ["> Command: git status"]);
  assert.equal(screenLines("HEADER", "題", false).length, 3);
  assert.ok(screenLines("ERROR", "失敗", true)[0]?.startsWith(String.fromCharCode(27)));
});

test("端末の制御と絵文字を除く。日本語は残る", () => {
  const esc = String.fromCharCode(27);
  assert.equal(stripTermCodes(`${esc}[32m成功${esc}[0m 🚀✔️ 日本語（全角）`), "成功  日本語（全角）");
});

test("行の接頭辞: 空行には付けない。最後の改行を補う。CRLF は LF にする", () => {
  assert.equal(prefixLines("> ", "a\r\n\r\nb"), "> a\n\n> b\n");
  assert.equal(prefixLines("> ", "a\n"), "> a\n");
  assert.equal(prefixLines("> ", ""), "");
});

test("npm の起動ファイル: Node への旗と、中の JavaScript の場所を読む", () => {
  // Salesforce CLI の sf.cmd の、起動の行（2026-12-01 に手元で確認した形）
  const sf = [
    "@ECHO off",
    "CALL :find_dp0",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" --no-deprecation "%dp0%\\node_modules\\@salesforce\\cli\\bin\\run.js" %*',
  ].join("\r\n");
  assert.deepEqual(parseNodeShim(sf), { nodeFlags: ["--no-deprecation"], script: "node_modules\\@salesforce\\cli\\bin\\run.js" });
  const plain = '"%_prog%"  "%~dp0\\node_modules\\x\\cli.js" %*';
  assert.deepEqual(parseNodeShim(plain), { nodeFlags: [], script: "node_modules\\x\\cli.js" });
});

test("npm の形でない .cmd は、起動ファイルと見なさない", () => {
  const code = '@echo off\r\n"%~dp0..\\Code.exe" "%~dp0..\\resources\\app\\out\\cli.js" %*';
  assert.equal(parseNodeShim(code), null);
});

test("cmd.exe に渡せない文字を見分ける", () => {
  for (const bad of ["a&b", "a|b", "<x", ">x", "a^b", "%PATH%", "!x!", 'a"b', "a\nb"]) assert.ok(isUnsafeForCmd(bad), bad);
  for (const good of [".", "--new-window", "C:\\work\\force-x", "日本語 の フォルダ #1"]) assert.ok(!isUnsafeForCmd(good), good);
});
