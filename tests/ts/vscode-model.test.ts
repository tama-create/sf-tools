// vscode/src/menu-model.ts のテスト（VS Code に依存しない部分: sft menu の出力の読み取り・項目の選び方・端末に打つ命令）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { commands } from "../../src/commands/index.ts";
import { menuItems } from "../../src/commands/menu.ts";
import { loginOrg } from "../../src/core/daily/start.ts";
import { encodeEvent, parseAnswerLine, questionEvent } from "../../src/core/shared/events.ts";
import {
    answerLine,
    cancelledMessage,
    cancelPattern,
    checkAnswer,
    checkItems,
    confirmMessage,
    confirmTarget,
    descendantsOf,
    eventsArgs,
    formAnswers,
    isSafeName,
    LOG_STATUS_RELATIVE,
    mcpArgs,
    numberedOptions,
    orgFormHtml,
    PENDING_RELATIVE,
    PENDING_TTL_MS,
    PROJECT_RELATIVE,
    parseEventLine,
    parseMenu,
    parsePending,
    parseProcessList,
    parseStatus,
    pendingText,
    projectFolders,
    shortPath,
    statusLines,
    validateOrgForm,
    visibleItems,
} from "../../vscode/src/menu-model.ts";
import { fakeToolbox, orgInfo, result } from "./fake-toolbox.ts";

const item = (name: string, order: number, group: number) => ({
    name,
    label: name.toUpperCase(),
    description: "d",
    order,
    group,
    readOnly: false,
    confirm: false,
    events: true,
});

test("sft menu の出力を読む: 正しい形・形の版が違う・壊れた JSON・項目の欠け", () => {
    const ok = parseMenu(JSON.stringify({ v: 1, items: [item("check", 1, 0)] }));
    assert.deepEqual("items" in ok ? ok.items : null, [item("check", 1, 0)]);
    assert.match(
        "error" in parseMenu('{"v":2,"items":[]}') ? (parseMenu('{"v":2,"items":[]}') as { error: string }).error : "",
        /版が違います/,
    );
    assert.ok("error" in parseMenu("not json"));
    assert.ok("error" in parseMenu('{"v":1}'));
    assert.ok("error" in parseMenu('{"v":1,"items":[{"name":"x"}]}'));
});

test("画面に出す項目: events が true のものだけ（組 2 の switch-org も、動かせる sft なら出す）。order の順", () => {
    const names = visibleItems([item("switch-org", 7, 2), item("push", 4, 1), item("check", 1, 0)]).map((i) => i.name);
    assert.deepEqual(names, ["check", "push", "switch-org"]);
    const old = { ...item("switch-org", 7, 2), events: false };
    assert.deepEqual(
        visibleItems([old, item("check", 1, 0)]).map((i) => i.name),
        ["check"],
    );
});

test("events を出さない古い sft: 組 2 以上（switch-org）は、動かせないものとして出さない", () => {
    const parsed = parseMenu(
        JSON.stringify({
            v: 1,
            items: [
                { name: "check", label: "Check", description: "d", order: 1, group: 0 },
                { name: "switch-org", label: "SwitchOrg", description: "d", order: 7, group: 2 },
            ],
        }),
    );
    assert.deepEqual(
        visibleItems("items" in parsed ? parsed.items : []).map((i) => i.name),
        ["check"],
    );
});

test("項目の名前: 英小文字・数字・- だけ（画面に出す項目の名前に、勝手な文字を入れさせない）", () => {
    assert.equal(isSafeName("switch-org"), true);
    for (const bad of ["", "Check", "a b", "a;b", "$(x)", "--x", "a/b"]) assert.equal(isSafeName(bad), false, bad);
});

test("本物の表: sft menu の出力を、拡張機能が読める（形がずれていない）", () => {
    const parsed = parseMenu(JSON.stringify({ v: 1, items: menuItems(commands) }));
    assert.ok("items" in parsed);
    assert.deepEqual(
        visibleItems("items" in parsed ? parsed.items : []).map((i) => i.label),
        ["Pull", "Check", "Dryrun", "Deploy", "Push & PR", "SwitchOrg"],
    );
});

test("sft status の出力を読んで、表示の行にする: 正しい形・版が違う・ないものは出さない", () => {
    const ok = parseStatus('{"v":1,"branch":"feature/x","org":"dev1","changes":3,"logState":"on","logWarning":""}');
    assert.ok("status" in ok);
    assert.deepEqual("status" in ok ? statusLines(ok.status) : [], [
        "ブランチ: feature/x",
        "組織: dev1",
        "変更: 3 件",
        "デバッグログ: on",
    ]);
    const none = parseStatus('{"v":1,"branch":"","org":"","changes":0}');
    assert.deepEqual("status" in none ? statusLines(none.status) : [], [
        "（ブランチの上にいません）",
        "組織: （接続していません）",
        "変更: 0 件",
    ]);
    // プロジェクトで動いている SF-TOOLS の版（1.4.8 から）は、先頭に出す。形がおかしければ、出さない
    const version = (v: unknown) => {
        const r = parseStatus(JSON.stringify({ v: 1, version: v, branch: "b", org: "o", changes: 0 }));
        return "status" in r ? statusLines(r.status)[0] : "";
    };
    assert.equal(version("1.4.8"), "SF-TOOLS: v1.4.8");
    assert.equal(version("1.4.8-dev.1"), "SF-TOOLS: v1.4.8-dev.1");
    for (const v of ["", "1 2", "<b>", "x".repeat(41), 1, null]) assert.equal(version(v), "ブランチ: b", String(v));
    // ログの詳細とブランチの段階の行（新しい sft）。ログは詳細があれば状態の代わりに出し、段階の行は最後に足す
    const rich = parseStatus(
        '{"v":1,"branch":"b","org":"o","changes":0,"logState":"collecting","logText":"取得中 (20:37/13本)","branchLine":"Branch: ✓ develop ⇒ ▸ staging (次のPR)","wantCheck":true}',
    );
    assert.ok("status" in rich);
    assert.deepEqual("status" in rich ? statusLines(rich.status) : [], [
        "ブランチ: b",
        "組織: o",
        "変更: 0 件",
        "デバッグログ: 取得中 (20:37/13本)",
        "リリースの段階: ✓ develop ⇒ ▸ staging (次のPR)",
    ]);
    assert.equal("status" in rich && rich.status.wantCheck, true);
    assert.equal("status" in ok && ok.status.wantCheck, false, "古い sft（項目なし）は、判定を頼まない");
    assert.ok("error" in parseStatus('{"v":2}'));
    assert.ok("error" in parseStatus("x"));
    assert.ok("error" in parseStatus('{"v":1,"branch":1}'));
});

test("events の行を読む: log・question・result。知らない種類・版違い・壊れた行は null。答えの行は answer か cancel", () => {
    assert.deepEqual(parseEventLine('{"v":1,"type":"log","level":"INFO","text":"a"}'), {
        type: "log",
        level: "INFO",
        text: "a",
    });
    assert.deepEqual(parseEventLine('{"v":1,"type":"result","code":0}'), { type: "result", code: 0 });
    assert.deepEqual(parseEventLine('{"v":1,"type":"question","id":1,"kind":"key","prompt":"p","choices":["y","n"]}'), {
        type: "question",
        id: 1,
        kind: "key",
        prompt: "p",
        choices: ["y", "n"],
    });
    for (const bad of [
        '{"v":2,"type":"log","level":"INFO","text":"a"}',
        '{"v":1,"type":"progress"}',
        "x",
        "[]",
        '{"v":1,"type":"question","id":1,"kind":"zzz","prompt":"p"}',
    ])
        assert.equal(parseEventLine(bad), null, bad);
    assert.equal(answerLine(2, "y"), '{"type":"answer","id":2,"value":"y"}');
    assert.equal(answerLine(2), '{"type":"cancel","id":2}');
    assert.deepEqual(eventsArgs("/p/sft.js", "check"), ["/p/sft.js", "check", "--events"]);
    assert.throws(() => eventsArgs("/p/sft.js", "a;b"), /使えない名前/);
});

test("sft 側の出す行を、拡張機能の読み取りが読める（形がずれていない）", () => {
    assert.deepEqual(parseEventLine(encodeEvent({ v: 1, type: "log", level: "WARNING", text: "x" })), {
        type: "log",
        level: "WARNING",
        text: "x",
    });
    const q = parseEventLine(encodeEvent(questionEvent(3, "key", "続けますか？ [Y/N/q]: ")));
    assert.deepEqual(q, {
        type: "question",
        id: 3,
        kind: "key",
        prompt: "続けますか？ [Y/N/q]: ",
        choices: ["y", "n", "q"],
    });
    assert.deepEqual(parseEventLine(encodeEvent({ v: 1, type: "result", code: 20 })), { type: "result", code: 20 });
    // 受ける側（sft）が、拡張機能の答えの行を読める
    assert.deepEqual(parseAnswerLine(answerLine(3, "y")), { ok: true, answer: { type: "answer", id: 3, value: "y" } });
    assert.deepEqual(parseAnswerLine(answerLine(3)), { ok: true, answer: { type: "cancel", id: 3 } });
});

test("MCP サーバーの起動の引数: 固定された sft の場所と mcp。使えない文字は拒否", () => {
    assert.deepEqual(mcpArgs("/p/sft.js"), ["/p/sft.js", "mcp"]);
    assert.throws(() => mcpArgs("a\0b"), /使えない文字/);
});

const NOW = Date.parse("2026-12-11T10:00:00.000Z");
const pend = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
        v: 1,
        tool: "sft_deploy",
        sub: "deploy",
        question: "deploy.force",
        at: "2026-12-11T09:55:00.000Z",
        ...over,
    });

test("依頼の読み取り: 正しい deploy・push。メッセージの形・サブコマンド・版・時刻・期限を検査する（ファイルは信用しない）", () => {
    const d = parsePending(pend(), NOW);
    assert.ok("pending" in d && d.pending.sub === "deploy" && d.pending.question === "deploy.force");
    const p = parsePending(pend({ tool: "sft_push", sub: "push", message: "修正しました" }), NOW);
    assert.ok("pending" in p && p.pending.message === "修正しました");
    const bad: Record<string, unknown>[] = [
        { v: 2 },
        { sub: "release" },
        { tool: "sft_push" },
        { sub: "push", tool: "sft_push" },
        { sub: "push", tool: "sft_push", message: "a\nb" },
        { sub: "push", tool: "sft_push", message: "a".repeat(201) },
        { message: "deploy にメッセージはない" },
        { question: "Bad Name" },
        { at: "壊れた" },
        { at: "2026-12-11T09:44:00.000Z" },
        { at: "2026-12-11T11:00:00.000Z" },
    ];
    for (const o of bad) assert.ok("ignore" in parsePending(pend(o), NOW), JSON.stringify(o));
    assert.ok("ignore" in parsePending("壊れた", NOW));
    assert.ok("ignore" in parsePending("[]", NOW));
    assert.equal(PENDING_TTL_MS, 15 * 60_000);
    assert.equal(PENDING_RELATIVE, "sf-tools/logs/mcp-pending.json");
    assert.equal(LOG_STATUS_RELATIVE, "logs/apex/.status"); // 取得役が書く状態ファイル（ランチャーが読むものと同じ）
});

test("通知の文: 何を頼まれたかを全部出す（push はメッセージの全文）。eventsArgs の追加の引数は -m <ファイル> だけ", () => {
    assert.match(pendingText({ tool: "sft_deploy", sub: "deploy", question: "", at: "x" }), /sft deploy/);
    assert.match(
        pendingText({ tool: "sft_push", sub: "push", message: "全文です", question: "", at: "x" }),
        /「全文です」/,
    );
    assert.deepEqual(eventsArgs("/p/sft.js", "push", ["-m", "/tmp/m.txt"]), [
        "/p/sft.js",
        "push",
        "--events",
        "-m",
        "/tmp/m.txt",
    ]);
    for (const extra of [["-m"], ["--force"], ["-m", "--x"], ["-m", ""], ["-m", "a", "b"], ["-x", "a"]])
        assert.throws(() => eventsArgs("/p/sft.js", "push", extra), /-m <ファイル>/, JSON.stringify(extra));
});

test("押したあとの確認の文: 「<名前>」を実行しますか？ に、説明を添える（説明がなければ、名前だけ）", () => {
    assert.equal(
        confirmMessage("Deploy", "現在接続中の組織へリリース"),
        "「Deploy」を実行しますか？\n現在接続中の組織へリリース",
    );
    assert.equal(confirmMessage("Check", "  "), "「Check」を実行しますか？");
});

test("番号つきの選択肢: 質問の文から、選択肢と質問の文を取り出す。2 つ未満や、番号のない質問は null", () => {
    const prompt = [
        "",
        "  ▶ 組織 dev（main）には、どこからログインしますか？",
        "      [1] https://login.salesforce.com   本番・Developer Edition など",
        "      [2] https://test.salesforce.com    Sandbox   ← 安全なおすすめ",
        "      [3] 組織の URL を入力する   My Domain",
        "  ▶ 番号を選んでください [Enter=2 / 1 / 3 / q=中断]: ",
    ].join("\n");
    const r = numberedOptions(prompt);
    assert.deepEqual(
        r?.options.map((o) => o.value),
        ["1", "2", "3"],
    );
    assert.equal(r?.title, "組織 dev（main）には、どこからログインしますか？");
    assert.match(r?.options[1]?.label ?? "", /^https:\/\/test\.salesforce\.com {2}Sandbox/);
    assert.equal(numberedOptions("名前を入力してください: "), null);
    assert.equal(numberedOptions("  [1] だけ\n番号を選んでください"), null);
});

test("確認を付ける項目: sft menu の confirm に従う。confirm を出さない古い sft は、dryrun・deploy・switch-org だけ", () => {
    const withConfirm = parseMenu(JSON.stringify({ v: 1, items: menuItems(commands) }));
    assert.ok("items" in withConfirm);
    const byName = (items: { name: string; confirm: boolean }[]) =>
        Object.fromEntries(items.map((i) => [i.name, i.confirm]));
    assert.deepEqual(byName("items" in withConfirm ? withConfirm.items : []), {
        check: false,
        dryrun: true,
        deploy: true,
        push: false,
        pull: false,
        "switch-org": true,
    });
    const old = parseMenu(
        JSON.stringify({
            v: 1,
            items: ["check", "dryrun", "deploy", "push", "switch-org"].map((name, order) => ({
                name,
                label: name,
                description: "d",
                order,
                group: 0,
                readOnly: false,
            })),
        }),
    );
    assert.deepEqual(byName("items" in old ? old.items : []), {
        check: false,
        dryrun: true,
        deploy: true,
        push: false,
        "switch-org": true,
    });
});

test("SwitchOrg の入力画面: 入力の検査（空・空白・q・ログイン元・組織の URL の形）", () => {
    assert.equal(validateOrgForm({ alias: " ", login: "2" }).ok, false);
    assert.equal(validateOrgForm({ alias: "a b", login: "2" }).ok, false);
    assert.equal(validateOrgForm({ alias: "q", login: "2" }).ok, false);
    assert.equal(validateOrgForm({ alias: "dev", login: "9" }).ok, false);
    assert.equal(validateOrgForm({ alias: "dev", login: "3", url: "http://x.my.salesforce.com" }).ok, false);
    assert.equal(validateOrgForm({ alias: "dev", login: "3", url: "https://evil.example.com" }).ok, false);
    assert.deepEqual(validateOrgForm({ alias: " dev ", login: "2", url: "ignored" }), {
        ok: true,
        form: { alias: "dev", login: "2", url: "" },
    });
    assert.deepEqual(validateOrgForm({ alias: "dev", login: "3", url: "https://a.my.salesforce.com/" }), {
        ok: true,
        form: { alias: "dev", login: "3", url: "https://a.my.salesforce.com" },
    });
});

test("SwitchOrg の入力画面: フォームの内容で、sft の 3 つの質問に 1 回ずつ答える。2 回目・知らない質問は任せる", () => {
    const answer = formAnswers({ alias: "dev", login: "3", url: "https://a.my.salesforce.com" });
    assert.equal(answer("接続する組織のエイリアスを入力してください [q で中断]: "), "dev");
    assert.equal(answer("接続する組織のエイリアスを入力してください [q で中断]: "), undefined);
    assert.equal(answer("  ▶ 組織 dev（main）には、どこからログインしますか？\n [1] a [2] b [3] c"), "3");
    assert.equal(answer("  組織の URL（q で中断）: "), "https://a.my.salesforce.com");
    assert.equal(answer("  組織の URL（q で中断）: "), undefined);
    assert.equal(answer("別の質問"), undefined);
});

test("SwitchOrg の入力画面: HTML は、初期値を退避し、nonce 付きの CSP で、外部を読まない", () => {
    const html = orgFormHtml("abc123", "vscode-resource:", `"><script>x</script>`);
    assert.ok(!html.includes("<script>x</script>"));
    assert.match(html, /nonce-abc123/);
    assert.match(html, /default-src 'none'/);
    assert.match(html, /name="login" value="2" checked/);
});

test("中断: プロセス一覧を読み（Windows の JSON・ps の行）、子孫から、ログインのプロセスだけを選ぶ", () => {
    const win = parseProcessList(
        JSON.stringify([
            { ProcessId: 10, ParentProcessId: 1, CommandLine: "node sft.js switch-org --events" },
            { ProcessId: 11, ParentProcessId: 10, CommandLine: "cmd.exe /c sf.cmd org login web --set-default" },
            { ProcessId: 12, ParentProcessId: 11, CommandLine: "node sf.js org login web --set-default" },
            { ProcessId: 20, ParentProcessId: 1, CommandLine: "node other org login web" },
            { ProcessId: 30, ParentProcessId: 10, CommandLine: null },
        ]),
        true,
    );
    assert.equal(win.length, 5);
    assert.deepEqual(descendantsOf(win, 10, cancelPattern("switch-org")), [11, 12]);
    assert.deepEqual(
        descendantsOf(win, 10).sort((a, b) => a - b),
        [11, 12, 30],
    );
    assert.deepEqual(descendantsOf(win, 99, cancelPattern("switch-org")), []);
    assert.equal(cancelPattern("deploy"), undefined);
    const ps = parseProcessList("  10     1 node sft.js\n  11    10 sf org login web\nごみ\n", false);
    assert.deepEqual(ps, [
        { pid: 10, ppid: 1, command: "node sft.js" },
        { pid: 11, ppid: 10, command: "sf org login web" },
    ]);
    assert.deepEqual(parseProcessList("壊れた", true), []);
    assert.deepEqual(parseProcessList('{"ProcessId":5,"ParentProcessId":1,"CommandLine":"x"}', true), [
        { pid: 5, ppid: 1, command: "x" },
    ]);
});

test("中断: 親が一覧にないもの・親より先に作られたもの（番号の使い回し）は、子にしない", () => {
    const win = parseProcessList(
        JSON.stringify([
            { ProcessId: 10, ParentProcessId: 1, CommandLine: "node sft.js deploy", Started: 100 },
            { ProcessId: 11, ParentProcessId: 10, CommandLine: "node sf.js", Started: 101 },
            { ProcessId: 12, ParentProcessId: 10, CommandLine: "editor.exe", Started: 50 },
            { ProcessId: 13, ParentProcessId: 12, CommandLine: "editor child", Started: 60 },
        ]),
        true,
    );
    assert.deepEqual(descendantsOf(win, 10), [11]);
    assert.deepEqual(descendantsOf(win, 99), []);
});

test("中断の知らせ: Deploy は、組織側の反映が続くことがあると添える。ほかは、中断だけ", () => {
    assert.match(cancelledMessage("deploy"), /中断しました。組織への反映は、続いている場合があります/);
    assert.equal(cancelledMessage("check"), "sft check: 中断しました");
});

test("実行前の確認は、読み込んだ項目で決める。読み込んでいない・知らない名前は、確かめる", () => {
    const item = {
        name: "check",
        label: "Check",
        description: "d",
        order: 1,
        group: 0,
        confirm: false,
        events: true,
        readOnly: false,
    };
    assert.equal(confirmTarget([item], "check"), null);
    assert.deepEqual(confirmTarget([{ ...item, confirm: true }], "check"), { label: "Check", description: "d" });
    assert.deepEqual(confirmTarget([], "deploy"), { label: "deploy", description: "" });
});

test("SwitchOrg の入力画面: 本物の loginOrg の質問の文に、フォームの内容で答えられる（文言を変えたら、ここが落ちる）", async () => {
    const answer = formAnswers({ alias: "dev", login: "3", url: "https://a.my.salesforce.com" });
    const asked: string[] = [];
    const t = fakeToolbox((c) => (c.args[0] === "data" ? orgInfo("developer") : result()), [], {});
    const alias = await loginOrg(t.box, {
        prompts: {
            text: async (q) => {
                asked.push(q);
                return answer(q) ?? "quit";
            },
            line: async (q) => {
                asked.push(q);
                return answer(q) ?? null;
            },
        },
    });
    assert.equal(alias, "dev");
    const login = t.calls.find((c) => c.args[1] === "login");
    assert.equal(login?.args.at(-1), "https://a.my.salesforce.com");
    assert.equal(asked.length, 3);
    assert.deepEqual(
        numberedOptions(asked[1] ?? "")?.options.map((o) => o.value),
        ["1", "2", "3"],
    );
});

test("チェックボックスの質問: 題・番号・選択中・名前・日時を読む。項目がなければ null。答えは =番号の全部", () => {
    const spec = checkItems(
        "取り込む部品にチェックを入れてください（2 件）\n1. [x] ApexClass:A  2026-12-14 11:48\n2. [ ] Flow:F  2026-12-15 15:22",
    );
    assert.deepEqual(spec, {
        title: "取り込む部品にチェックを入れてください（2 件）",
        items: [
            { n: 1, label: "ApexClass:A", detail: "2026-12-14 11:48", checked: true },
            { n: 2, label: "Flow:F", detail: "2026-12-15 15:22", checked: false },
        ],
    });
    assert.equal(checkItems("続けますか？ [Y/N]"), null);
    assert.equal(checkItems("[1] a\n[2] b\n番号を選んでください"), null);
    assert.equal(checkAnswer([1, 3]), "=1,3");
    assert.equal(checkAnswer([]), "=");
});

test("チェックボックスの質問は、sft が出す行（questionEvent・encodeEvent）を通しても、拡張機能が読める（改行が消えない）", () => {
    const prompt =
        "取り込む部品にチェックを入れてください（2 件）\n1. [x] ApexClass:A  2026-12-14 11:48\n2. [ ] Flow:F  2026-12-15 15:22";
    const ev = parseEventLine(encodeEvent(questionEvent(1, "line", prompt)));
    assert.ok(ev?.type === "question");
    const spec = checkItems(ev.prompt);
    assert.deepEqual(
        spec?.items.map((i) => [i.n, i.label, i.checked]),
        [
            [1, "ApexClass:A", true],
            [2, "Flow:F", false],
        ],
    );
});

test("sft status の段階: 形の合う行だけを読み、並びがあれば横 1 行の内容は出さない", () => {
    const base = { v: 1, branch: "b", org: "o", changes: 0, branchLine: "Branch: ▸ develop", stageNote: "（更新中…）" };
    const stage = { name: "develop", state: "next", note: "次の PR 先" };
    const read = (stages: unknown) => {
        const r = parseStatus(JSON.stringify({ ...base, stages }));
        assert.ok("status" in r);
        return r.status;
    };
    const full = read([stage, { name: "x", state: "other", note: "" }, null]);
    assert.deepEqual(full.stages, [stage]);
    assert.equal(full.stageNote, "（更新中…）");
    assert.ok(!statusLines(full).some((l) => l.includes("develop")));
    assert.equal(statusLines(read(undefined)).at(-1), "リリースの段階: ▸ develop");
});

test("複数のフォルダを開いているとき、SF-TOOLS のプロジェクトだけを、並びのまま選ぶ。目印は、起動の条件と同じファイル", () => {
    const has = new Set(["b", "c"]);
    assert.deepEqual(
        projectFolders(["a", "b", "c"], (f) => has.has(f)),
        ["b", "c"],
    );
    assert.deepEqual(
        projectFolders(["a"], (f) => has.has(f)),
        [],
    );
    assert.equal(shortPath("C:\\work\\JOB-1\\force-acme"), "JOB-1/force-acme");
    assert.equal(shortPath("/work/JOB-2/force-acme/"), "JOB-2/force-acme");
    const pkg = JSON.parse(readFileSync(new URL("../../vscode/package.json", import.meta.url), "utf8"));
    assert.deepEqual(pkg.activationEvents, [`workspaceContains:${PROJECT_RELATIVE}`]);
});

test("拡張機能は、最初のフォルダを直に使わない・実行の引数を、実行中の印より先に作る", () => {
    const src = readFileSync(new URL("../../vscode/src/extension.ts", import.meta.url), "utf8");
    assert.equal(src.split("workspaceFolders?.[0]").length - 1, 1, "projectRoot の中だけ");
    assert.match(
        src,
        /onDidChangeWorkspaceFolders\(\(\) => \{\s*watch\(\);\s*mcpChanged\.fire\(\);\s*void provider\.load\(\);/,
    );
    const run = src.slice(src.indexOf("function runWithEvents("));
    assert.ok(run.indexOf("eventsArgs(") < run.indexOf("activeRun = name"));
});
