// src/core/ の判定のテスト: 伏せ字・ログの形・Windows の起動ファイルの読み取り
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLineWriter } from "../../src/core/shared/lines.ts";
import { fileLine, prefixLines, screenLines, stripTermCodes, timestamp } from "../../src/core/shared/log-format.ts";
import { createLineMasker, hasSecret, maskSecrets } from "../../src/core/shared/mask.ts";
import { isUnsafeForCmd, parseNodeShim } from "../../src/core/shared/windows-shim.ts";

test("伏せ字: GitHub・Slack・Salesforce のトークンを伏せる。ほかの文は変えない", () => {
    // テスト用の偽物の値は、秘密の検査に本物と見なされないように、組み立てて作る
    const github = `ghp_${"a1".repeat(10)}`;
    const fine = `github_pat_${"B2_".repeat(8)}`;
    const slack = `xoxb-${"1234-"}abcd`;
    const salesforce = `00D${"x".repeat(12)}!${"AQEA.abc_def".repeat(3)}`;
    const masked = maskSecrets(`a ${github} b ${fine} c ${slack} d ${salesforce} e`);
    assert.equal(
        masked,
        `a ghp_***masked*** b github_pat_***masked*** c xoxb-***masked*** d 00D${"x".repeat(12)}!***masked*** e`,
    );
    assert.equal(maskSecrets("git push origin development"), "git push origin development");
});

test("ログの 1 行の形", () => {
    const ts = timestamp(new Date(2026, 0, 2, 3, 4, 5));
    assert.equal(ts, "2026-01-02 03:04:05");
    assert.equal(fileLine(ts, "INFO", "開始"), "[2026-01-02 03:04:05] [INFO] 開始\n");
    assert.equal(fileLine(ts, "HEADER", "題"), "\n[2026-01-02 03:04:05] [=== 題 ===]\n");
    assert.equal(
        fileLine(ts, "CMD", "[sft x] git status"),
        "[2026-01-02 03:04:05] [CMD] Command: [sft x] git status\n",
    );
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
    // Salesforce CLI の sf.cmd の、起動の行（手元で確認した形）
    const sf = [
        "@ECHO off",
        "CALL :find_dp0",
        '  SET "_prog=node"',
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" --no-deprecation "%dp0%\\node_modules\\@salesforce\\cli\\bin\\run.js" %*',
    ].join("\r\n");
    assert.deepEqual(parseNodeShim(sf), {
        nodeFlags: ["--no-deprecation"],
        script: "node_modules\\@salesforce\\cli\\bin\\run.js",
    });
    const plain = 'SET "_prog=node"\r\n"%_prog%"  "%~dp0\\node_modules\\x\\cli.js" %*';
    assert.deepEqual(parseNodeShim(plain), { nodeFlags: [], script: "node_modules\\x\\cli.js" });
    // npm が sh 用に作る起動ファイル（_prog が node でない）は、Node の起動ファイルと見なさない
    const shell = 'SET "_prog=sh"\r\n"%_prog%"  "%dp0%\\node_modules\\x\\run.sh" %*';
    assert.equal(parseNodeShim(shell), null);
});

test("npm の形でない .cmd は、起動ファイルと見なさない", () => {
    const code = '@echo off\r\n"%~dp0..\\Code.exe" "%~dp0..\\resources\\app\\out\\cli.js" %*';
    assert.equal(parseNodeShim(code), null);
});

test("cmd.exe に渡せない文字を見分ける", () => {
    for (const bad of ["a&b", "a|b", "<x", ">x", "a^b", "%PATH%", "!x!", 'a"b', "a\nb", "C:\\", "folder\\"]) {
        assert.ok(isUnsafeForCmd(bad), bad);
    }
    for (const good of [".", "--new-window", "C:\\work\\force-x", "日本語 の フォルダ #1"])
        assert.ok(!isUnsafeForCmd(good), good);
});

test("伏せ字: そのほかの秘密の形も伏せる", () => {
    // 偽物の値は、秘密の検査に本物と見なされないように、組み立てて作る
    const body = "Ab12".repeat(10);
    const cases = [
        `force://PlatformCLI::${body}@example.my.salesforce.com`,
        `{"refreshToken": "${body}"}`,
        `{"accessToken":"${body}"}`,
        `https://x-access-token:${body}@github.com/o/r.git`,
        `https://${body}@github.com/o/r.git`,
        `AUTHORIZATION: basic ${body}`,
        `Authorization: Bearer ${body}`,
        `https://hooks.slack.com/services/T000/B000/${body}`,
        `xapp-1-${body}`,
        `npm_${body}`,
        `eyJ${body}.eyJ${body}.${body}`,
        `-----BEGIN ${"RSA PRIVATE"} KEY-----\n${body}\n-----END ${"RSA PRIVATE"} KEY-----`,
    ];
    for (const text of cases) {
        const masked = maskSecrets(`前 ${text} 後`);
        assert.ok(!masked.includes(body), masked);
        assert.ok(masked.startsWith("前 ") && masked.endsWith(" 後"), masked);
    }
    assert.equal(maskSecrets("https://github.com/o/r.git a@example.com"), "https://github.com/o/r.git a@example.com");
    // ドットで区切られていないものは、JWT と見なさない
    const noDots = `eyJ${body}-eyJ${body}-${body}`;
    assert.equal(maskSecrets(noDots), noDots);
    // 直前に英数字や _ - が続いていても、JWT は伏せる
    const jwt = `eyJ${body}.eyJ${body}.${body}`;
    for (const before of ["assertion%3D", "line\\n", "x_", "y-", "abc"]) {
        assert.equal(maskSecrets(`${before}${jwt} 後`), `${before}***masked*** 後`, before);
    }
    assert.equal(maskSecrets(`a.b.${jwt}`), "a.b.***masked***");
});

test("伏せ字: 記号の多い長い文でも、時間がかからない", () => {
    const long = [
        "a.".repeat(100_000),
        "a+".repeat(100_000),
        `x://${"b".repeat(200_000)}`,
        "eyJ".repeat(30_000),
        "abc".repeat(70_000),
        `${"eyJabcdefgh.".repeat(15_000)}`,
    ];
    const begin = Date.now();
    for (const text of long) maskSecrets(text);
    assert.ok(Date.now() - begin < 3_000, `${Date.now() - begin}ms`);
});

test("伏せ字: とても長い 1 つの並び（大きな base64 など）でも、例外にならない", () => {
    const size = 16 * 1024 * 1024;
    for (const text of ["A".repeat(size), `${"A".repeat(size)}.eyJ${"b".repeat(20)}`, "eyJ.".repeat(size / 16)]) {
        assert.equal(maskSecrets(text).length, text.length);
    }
    // 長い並びの後ろの JWT も伏せる
    const body = "Ab12".repeat(10);
    const masked = maskSecrets(`${"A".repeat(size)}eyJ${body}.eyJ${body}.${body} 後`);
    assert.ok(masked.endsWith("A***masked*** 後"));
});

test("行ごとの出力: 分かれて届いた秘密も伏せる。何行もある秘密鍵は、終わりの行まで出さない", () => {
    const body = "Cd34".repeat(10);
    const lines: string[] = [];
    const writer = createLineWriter((line) => lines.push(line));
    writer.push(`token ghp_${body.slice(0, 8)}`);
    writer.push(`${body.slice(8)}\r\n-----BEGIN ${"PRIVATE"} KEY-----\n${body}\n`);
    writer.push(`${body}\n-----END ${"PRIVATE"} KEY-----\nおわり`);
    writer.flush();
    assert.deepEqual(lines, ["token ghp_***masked***", "***masked***", "おわり"]);
});

test("行ごとの伏せ字: PGP の秘密鍵（BLOCK つき）も、本体を出さない", () => {
    const body = "Ef56".repeat(10);
    const head = `-----BEGIN ${"PGP PRIVATE"} KEY BLOCK-----`;
    const tail = `-----END ${"PGP PRIVATE"} KEY BLOCK-----`;
    assert.ok(!maskSecrets(`${head}\n${body}\n${tail}`).includes(body));
    const mask = createLineMasker();
    assert.equal(mask(head), "***masked***");
    assert.equal(mask(body), null);
    assert.equal(mask(tail), null);
    assert.equal(mask("おわり"), "おわり");
});

test("行ごとの伏せ字: 終わりの行が来なくても、200 行を超えたら、通常の出力に戻る（以後の出力を失わない）", () => {
    const body = "Gh78".repeat(10);
    const mask = createLineMasker();
    mask(`-----BEGIN ${"PRIVATE"} KEY-----`);
    for (let i = 0; i < 200; i += 1) assert.equal(mask(body), null, `${i + 1} 行目は、まだ伏せる`);
    assert.equal(mask("[ERROR] 失敗しました"), "[ERROR] 失敗しました");
    assert.equal(mask("次"), "次");
    // 戻ったあとも、新しい鍵は伏せる
    assert.equal(mask(`-----BEGIN ${"PRIVATE"} KEY-----`), "***masked***");
    assert.equal(mask(body), null);
});

test("hasSecret: 伏せる対象の秘密が残っていれば true。すでに伏せた文・ふつうの文は false（gh CLI・Actions のトークンも対象）", () => {
    assert.equal(hasSecret(`token=gho_${"a".repeat(36)}`), true);
    assert.equal(hasSecret(`GITHUB_TOKEN=ghs_${"b".repeat(36)}`), true);
    assert.equal(hasSecret("https://hooks.slack.com/services/T000/B000/abcdef"), true);
    assert.equal(hasSecret(maskSecrets(`token=gho_${"a".repeat(36)}`)), false);
    assert.equal(hasSecret("[INFO] 同期しました"), false);
});
