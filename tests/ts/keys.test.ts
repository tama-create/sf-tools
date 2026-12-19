// キー入力と確認のテスト（src/io/keys.ts・src/ui/confirm.ts）。
// 本物の端末のキーは自動で確かめられないので、偽の入力の流れで確かめる（実機は tests/ts/manual/key-check.ts）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { CTRL_C, terminalInput } from "../../src/io/keys.ts";
import { askYesNo } from "../../src/ui/confirm.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

const sink = () => {
    const written: string[] = [];
    return { written, write: (text: string) => written.push(text) };
};

test("端末でないとき: 1 行が 1 回分。まとめて届いた行も、1 行ずつ返す。終わりは null", async () => {
    const source = new PassThrough();
    const out = sink();
    const input = terminalInput(source, out);
    source.write("y\r\n  n \n最後");
    assert.equal(await input.readKey("a: "), "y");
    assert.equal(await input.readKey("b: "), "n");
    const last = input.readKey("c: ");
    source.end();
    assert.equal(await last, "最後");
    assert.equal(await input.readKey("d: "), null);
    assert.deepEqual(out.written, ["a: ", "b: ", "c: ", "d: "]);
});

test("端末のとき: 届いた分が 1 回分（Enter は要らない）。読み終えたら raw モードを戻して止める", async () => {
    const modes: boolean[] = [];
    const source = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (raw: boolean) => modes.push(raw) });
    const out = sink();
    const input = terminalInput(source, out);
    for (const key of ["y", CTRL_C, `${String.fromCharCode(27)}[A`]) {
        const waiting = input.readKey("? ");
        source.write(key);
        assert.equal(await waiting, key);
        assert.equal(source.isPaused(), true);
    }
    assert.deepEqual(modes, [true, false, true, false, true, false]);
    // 打った文字は画面に出す。制御のキーは出さずに改行だけ
    assert.deepEqual(out.written, ["? ", "y\n", "? ", "\n", "? ", "\n"]);
});

test("本物の標準入力（パイプ）で 2 回読めて、読み終えたらプロセスが終わる", async () => {
    const code = `const { terminalInput } = await import(${JSON.stringify(new URL("../../src/io/keys.ts", import.meta.url).href)});
const input = terminalInput();
const a = await input.readKey(""); const b = await input.readKey("");
process.stdout.write(JSON.stringify([a, b]));`;
    const result = await new Promise<string>((done, fail) => {
        const child = execFile(
            process.execPath,
            ["--input-type=module", "-e", code],
            { timeout: 20_000 },
            (error, stdout) => (error ? fail(error) : done(stdout)),
        );
        // 入力は閉じない（読み終えたら、閉じていなくても終われることを確かめる）
        child.stdin?.write("one\ntwo\n");
    });
    assert.deepEqual(JSON.parse(result), ["one", "two"]);
});

test("確認: y・n・q・Ctrl+C・入力の終わり。ほかのキーは聞き直す", async () => {
    const cases: [string[], string, number][] = [
        [["y"], "yes", 1],
        [["N"], "no", 1],
        [["q"], "quit", 1],
        [[CTRL_C], "interrupted", 1],
        [[], "quit", 1],
        [["", "x", "yes!", "Y"], "yes", 4],
    ];
    for (const [keys, expected, asked] of cases) {
        const fake = fakeToolbox(undefined, [...keys]);
        assert.equal(await askYesNo(fake.box.input, "入れますか？"), expected, keys.join(","));
        assert.equal(fake.prompts.length, asked);
        assert.equal(fake.prompts[0], "  入れますか？ [Y/N/q]: ");
    }
});

test("入力の流れが失敗したら null。改行のない読み残しは、答えにしない", async () => {
    const source = new PassThrough();
    const input = terminalInput(source, sink());
    const waiting = input.readKey("? ");
    source.write("y");
    await new Promise((done) => setImmediate(done));
    source.emit("error", new Error("壊れた"));
    assert.equal(await waiting, null);
    assert.equal(await input.readKey("? "), null);
});

test("入力が終わったことを覚えていて、次は待たずに null", async () => {
    const source = new PassThrough();
    // 終わったかを流れに聞けない場合でも、覚えていること
    Object.defineProperty(source, "readableEnded", { value: false });
    const input = terminalInput(source, sink());
    const waiting = input.readKey("? ");
    source.end();
    assert.equal(await waiting, null);
    assert.equal(await input.readKey("? "), null);
});

test("1 行の入力: 端末でも Enter までの 1 行（raw モードにしない）", async () => {
    const modes: boolean[] = [];
    const source = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (raw: boolean) => modes.push(raw) });
    const input = terminalInput(source, sink());
    const waiting = input.readLine("名前: ");
    source.write("JOB-1\n");
    assert.equal(await waiting, "JOB-1");
    assert.deepEqual(modes, []);
});

test("秘密の入力: * を出し、BS で消し、Enter まで raw のまま。値は画面に出さない", async () => {
    const modes: boolean[] = [];
    const source = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (raw: boolean) => modes.push(raw) });
    const out = sink();
    const input = terminalInput(source, out);
    const waiting = input.readSecret("Token: ");
    source.write("ab");
    source.write(`x${String.fromCharCode(127)}c\r`);
    assert.equal(await waiting, "abc");
    assert.deepEqual(modes, [true, false]);
    assert.equal(out.written.join("").includes("abc"), false);
    assert.equal(out.written.filter((w) => w === "*").length, 4);
});

test("秘密の入力: Ctrl+C は CTRL_C。端末でなければ受け付けない", async () => {
    const source = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    const input = terminalInput(source, sink());
    const waiting = input.readSecret("? ");
    source.write(`a${CTRL_C}`);
    assert.equal(await waiting, CTRL_C);
    const pipe = terminalInput(new PassThrough(), sink());
    assert.equal(await pipe.readSecret("? "), "no-tty");
});

test("秘密の入力: 矢印キーなどの制御シーケンスは、最後まで読み捨てる（値に入れない）", async () => {
    const source = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    const out = sink();
    const input = terminalInput(source, out);
    const waiting = input.readSecret("Token: ");
    source.write("a\u001b[A"); // ↑
    source.write("b\u001b");
    source.write("[1;5Cc\u001bOPd\r"); // 途中で切れた ESC [ 1;5 C（Ctrl+→）・ESC O P（F1）
    assert.equal(await waiting, "abcd");
    assert.equal(out.written.filter((w) => w === "*").length, 4);
});

test("秘密の入力: SFT_SECRET_STDIN の印があるときだけ、端末でなくても、標準入力の 1 行を受け取る（値は画面に出さない）", async () => {
    const source = new PassThrough();
    const out = sink();
    const input = terminalInput(source, out, { stdinSecret: true });
    const waiting = input.readSecret("Token: ");
    source.write("ghp_secret\r\nnext\n");
    assert.equal(await waiting, "ghp_secret");
    assert.equal(out.written.join("").includes("ghp_secret"), false);
    assert.equal(await input.readLine("? "), "next");
    assert.equal(await terminalInput(new PassThrough(), sink(), { stdinSecret: false }).readSecret("? "), "no-tty");
});

test("選択肢への答え（readChoice）: 端末でも Enter まで待つ。打った文字を出し、BS で打ち直せる。空の Enter は空文字・Ctrl+C は 1 文字", async () => {
    const modes: boolean[] = [];
    const source = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (raw: boolean) => modes.push(raw) });
    const out = sink();
    const input = terminalInput(source, out);
    const first = input.readChoice("? ");
    let done = false;
    void first.then(() => {
        done = true;
    });
    source.write("n");
    await new Promise((r) => setImmediate(r));
    assert.equal(done, false); // Enter を押すまで、進まない
    source.write("\b");
    source.write("y");
    source.write("\r");
    assert.equal(await first, "y");
    assert.deepEqual(out.written, ["? ", "n", "\b \b", "y", "\n"]);
    const empty = input.readChoice("? ");
    source.write("\r");
    assert.equal(await empty, "");
    const stop = input.readChoice("? ");
    source.write(CTRL_C);
    assert.equal(await stop, CTRL_C);
    assert.equal(modes.at(-1), false);
});

test("確認（askYesNo）: 空の Enter と y・n・q 以外は聞き直す", async () => {
    const t = fakeToolbox(undefined, ["", "x", "y"]);
    assert.equal(await askYesNo(t.box.input, "よいですか？"), "yes");
    assert.equal(t.prompts.length, 3);
});
