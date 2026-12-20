// src/core/daily/pull.ts のテスト（組織・git・中身の印は偽物）
import assert from "node:assert/strict";
import { test } from "node:test";
import { type PullDeps, parseSince, runPull } from "../../../src/core/daily/pull.ts";
import type { Answer } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, orgInfo, result } from "../fake-toolbox.ts";

const ME = "005000000000001AAA";
const DIR = "force-app/main/default";
const CLS = `${DIR}/classes/A.cls`;
const PS = `${DIR}/permissionsets/P.permissionset-meta.xml`;
const TARGET = "sf-tools/release/JOB-1/deploy-target.txt";

type Org = { type: string; fullName: string; files: Record<string, string> };

type World = {
    org?: Org[];
    /** 手元の作業ツリー */
    local?: Record<string, string>;
    /** 開始時のコミット・HEAD・origin/main の中身（同じとする） */
    committed?: Record<string, string>;
    /** HEAD だけが違うとき（main を取り込んだあと） */
    head?: Record<string, string>;
    /** origin/main だけが違うとき */
    main?: Record<string, string>;
    branch?: string;
    record?: boolean;
    suspects?: string[];
    retrieveFails?: boolean;
    keys?: string[];
    env?: Record<string, string>;
    answer?: Answer | "need";
    /** 組織の種類（既定は Developer Edition） */
    kind?: "developer" | "production" | "unknown";
};

function world(w: World) {
    const org = w.org ?? [{ type: "ApexClass", fullName: "A", files: { [CLS]: "from org" } }];
    const committed = w.committed ?? {};
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args;
            if (c.command === "git") {
                if (a[0] === "rev-parse" && a[1] === "--abbrev-ref")
                    return result({ stdout: `${w.branch ?? "JOB-1"}\n` });
                if (a[0] === "config") {
                    if (w.record === false) return result({ code: 1 });
                    return result({
                        stdout: a[2]?.endsWith("sftStarted") ? "2026-12-01T00:00:00.000Z\n" : "c0ffee\n",
                    });
                }
                if (a[0] === "merge-base") return result({ stdout: "c0ffee\n" });
                if (a[0] === "ls-files") return result({ stdout: Object.keys(w.local ?? {}).join("\0") });
                if (a[0] === "ls-tree") {
                    const prefix = a.at(-1) as string;
                    return result({
                        stdout: Object.keys(committed)
                            .filter((p) => p.startsWith(prefix))
                            .join("\0"),
                    });
                }
                return result();
            }
            if (c.command === "node" && a[1] === "list") {
                t.files.set(
                    a[a.indexOf("--out") + 1] as string,
                    JSON.stringify({
                        userId: ME,
                        entries: org.map((o) => ({
                            type: o.type,
                            fullName: o.fullName,
                            by: ME,
                            createdBy: ME,
                            createdDate: "2026-12-02T00:00:00.000Z",
                            date: "2026-12-02T00:00:00.000Z",
                            state: "unmanaged",
                        })),
                        unavailable: [],
                        failed: [],
                    }),
                );
                return result();
            }
            if (c.command === "node" && a[1] === "scan") {
                if (!w.suspects) return result();
                t.files.set(
                    a[a.indexOf("--out-report") + 1] as string,
                    w.suspects.map((p) => `known-token\t${p}\t1\t`).join("\n"),
                );
                return result({ code: 10, stdout: "[WARNING] 秘密の疑い" });
            }
            if (c.command === "sf" && a[0] === "data")
                return w.kind === "unknown" ? result({ code: 1 }) : orgInfo(w.kind ?? "developer");
            if (c.command === "sf") {
                if (w.retrieveFails) return result({ code: 1, stdout: '{"status":1,"message":"x"}' });
                const files = org.flatMap((o) =>
                    Object.entries(o.files).map(([path, text]) => {
                        t.files.set(`${c.options?.cwd}/${path}`, text);
                        const filePath = `C:\\tmp\\W\\project\\${path.replaceAll("/", "\\")}`;
                        return { type: o.type, fullName: o.fullName, state: "Created", filePath };
                    }),
                );
                return result({ stdout: JSON.stringify({ status: 0, result: { files } }) });
            }
            return result();
        },
        [...(w.keys ?? [""])],
        { SF_TARGET_ORG: "dev", ...w.env },
    );
    t.files.set("sfdx-project.json", '{"packageDirectories":[{"path":"force-app","default":true}]}');
    t.files.set("sf-tools/config/metadata.txt", "ApexClass\nPermissionSet\n");
    t.files.set("cfg/pull-children.txt", "");
    t.files.set("cfg/metadata-dirs.txt", "ApexClass classes\n");
    for (const [p, text] of Object.entries(w.local ?? {})) t.files.set(p, text);
    const removed: string[] = [];
    const deps: PullDeps = {
        makeTempDir: () => "W",
        removeDir: (p) => removed.push(p),
        metasyncJs: "metasync.js",
        configDir: "cfg",
        digestFile: (p) => t.files.get(p) ?? null,
        digestBlob: async (ref, p) => {
            const at = ref === "HEAD" ? w.head : ref === "origin/main" ? w.main : undefined;
            return (at ?? committed)[p] ?? null;
        },
        copyFile: (from, to) => t.files.set(to, t.files.get(from) as string),
        ask: async () => w.answer ?? "yes",
        capability: () => null,
    };
    const run = (args: string[] = []) => runPull(args, t.box, deps);
    return { ...t, run, removed, text: () => [...t.out, ...t.err].join("\n") };
}

test("新しい部品を取り込み、deploy-target.txt に追記して、一時フォルダを消す", async () => {
    const t = world({});
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(CLS), "from org");
    assert.equal(t.files.get(TARGET), `[files]\n${CLS}\n\n[members]\n`);
    assert.match(t.files.get("sf-tools/logs/pull-state.json") ?? "", /ApexClass:A/);
    assert.deepEqual(t.removed, ["W"]);
});

test("本番の組織・種類を確認できない組織からは、取り込まない（一覧も取らない）", async () => {
    for (const [kind, want] of [
        ["production", /本番組織のため、取り込みません/],
        ["unknown", /種類を確認できないため、取り込みません/],
    ] as const) {
        const t = world({ kind });
        assert.equal(await t.run(), 1);
        assert.match(t.text(), want);
        assert.ok(!t.calls.some((c) => c.command === "node"));
        assert.equal(t.files.get(CLS), undefined);
    }
});

const STATE = "sf-tools/logs/pull-state.json";
const BACKUP = "sf-tools/logs/pull-backup/20261201-090507";

test("手元で直したファイルも、組織の内容で上書きする。未コミットの直しは控えを残し、置き換えたことを知らせる", async () => {
    const t = world({ local: { [CLS]: "mine" }, committed: { [CLS]: "old" } });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(CLS), "from org");
    assert.equal(t.files.get(`${BACKUP}/${CLS}`), "mine");
    assert.match(t.files.get(TARGET) ?? "", /A\.cls/);
    assert.match(t.text(), /手元の直しを、組織の内容で置き換えました.*ApexClass:A/);
    assert.match(t.text(), /控えを残しました（1 ファイル）/);
    // コミット済みなら、Git で戻せるので、控えは作らない
    const done = world({ local: { [CLS]: "mine" }, committed: { [CLS]: "old" }, head: { [CLS]: "mine" } });
    assert.equal(await done.run(), 0);
    assert.equal(done.files.get(CLS), "from org");
    assert.ok(![...done.files.keys()].some((f) => f.includes("pull-backup")));
    assert.match(done.text(), /置き換えました/);
});

test("繰り返し: 直してデプロイ → 画面で直す → 取り込む、を 2 周できる。組織が変わっていなければ、手元の直しを残す", async () => {
    let files: Record<string, string> = {};
    const pull = async (org: string, local: string) => {
        const t = world({
            org: [{ type: "ApexClass", fullName: "A", files: { [CLS]: org } }],
            local: { ...files, [CLS]: local },
            committed: { [CLS]: "old" },
        });
        assert.equal(await t.run(), 0);
        files = { [STATE]: t.files.get(STATE) ?? "{}", [TARGET]: t.files.get(TARGET) ?? "" };
        return t;
    };
    assert.equal((await pull("ui 1", "edit 1")).files.get(CLS), "ui 1");
    const kept = await pull("ui 1", "edit 2（まだデプロイしていない）");
    assert.equal(kept.files.get(CLS), "edit 2（まだデプロイしていない）");
    assert.match(kept.text(), /手元の直しを残しました/);
    // デプロイした直後の取り込み（手元と同じ）も、次の見分けのために記録する
    assert.equal((await pull("edit 2", "edit 2")).files.get(CLS), "edit 2");
    assert.equal((await pull("edit 2", "edit 3")).files.get(CLS), "edit 3");
    assert.equal((await pull("ui 2", "edit 3")).files.get(CLS), "ui 2");
});

test("手元で消した部品は、取り込まず、6 で終わる", async () => {
    const t = world({ committed: { [CLS]: "old" } });
    assert.equal(await t.run(), 6);
    assert.equal(t.files.get(CLS), undefined);
    assert.equal(t.files.get(TARGET), undefined);
    assert.match(t.text(), /衝突 ApexClass:A: 手元で消した部品/);
});

test("前回の pull で書いた内容のままなら、組織で直したものを取り込み直せる", async () => {
    const t = world({});
    assert.equal(await t.run(), 0);
    const again = world({
        org: [{ type: "ApexClass", fullName: "A", files: { [CLS]: "fixed in org" } }],
        local: {
            [CLS]: "from org",
            "sf-tools/logs/pull-state.json": t.files.get("sf-tools/logs/pull-state.json") as string,
        },
    });
    assert.equal(await again.run(), 0);
    assert.equal(again.files.get(CLS), "fixed in org");
});

test("main と同じ内容は、対象外", async () => {
    const t = world({ local: { [CLS]: "from org" }, committed: { [CLS]: "from org" } });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(TARGET), undefined);
    assert.match(t.text(), /対象外）: 1 件/);
});

test("既にある権限セットは取り込まず、差分を表示する", async () => {
    const t = world({
        org: [{ type: "PermissionSet", fullName: "P", files: { [PS]: "a\nnew line\n" } }],
        local: { [PS]: "a\n" },
        committed: { [PS]: "a\n" },
    });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(PS), "a\n");
    assert.match(t.text(), /\+ new line/);
});

test("秘密の疑いがある部品は、コピーも追記もしない", async () => {
    const t = world({ suspects: [CLS] });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(CLS), undefined);
    assert.equal(t.files.get(TARGET), undefined);
    assert.match(t.text(), /秘密の疑いがあります/);
});

test("--dry-run と q は、手元を変えない", async () => {
    const dry = world({});
    assert.equal(await dry.run(["--dry-run"]), 0);
    assert.equal(dry.files.get(CLS), undefined);
    assert.equal(
        dry.calls.some((c) => c.command === "sf" && c.args[0] !== "data"),
        false,
    );
    const quit = world({ keys: ["q"] });
    assert.equal(await quit.run(), 1);
    assert.equal(quit.files.get(CLS), undefined);
});

test("端末: 番号 = その番号だけ取り込む（選択の切り替えではない）", async () => {
    const t = world({ keys: ["1"] });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(CLS), "from org");
});

test("AI 操作: 答えがなければ 20。y なら取り込む", async () => {
    const env = { SF_TOOLS_AI: "1" };
    assert.equal(await world({ env, answer: "need" }).run(), 20);
    const t = world({ env, answer: "yes" });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(CLS), "from org");
});

test("開始の記録がないとき、人には日付を聞かず、直近 3 日分で進む。AI 操作は聞かずに止まる", async () => {
    const t = world({ record: false, keys: [""] });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(CLS), "from org");
    assert.deepEqual(
        t.prompts.filter((p) => p.includes("期間の始まり")),
        [],
    );
    assert.match(t.text(), /直近 3 日分（2026-11-28 00:00 以降）/);
    const ai = world({ record: false, env: { SF_TOOLS_AI: "1" } });
    assert.equal(await ai.run(), 1);
    assert.match(ai.text(), /--since/);
    assert.deepEqual(ai.prompts, []);
});

test("選択の問い文: 端末は Enter = 全部・番号 = その番号だけ。VS Code（--events）は、チェックボックスの形の問い文", async () => {
    const term = world({ keys: [""] });
    assert.equal(await term.run(), 0);
    const termPrompt = term.prompts.find((p) => p.includes("Enter = ")) ?? "";
    assert.match(termPrompt, /Enter = 全部を取り込む \/ 番号 = その番号だけ取り込む/);
    assert.match(termPrompt, /複数は 1,3 のように/);
    assert.ok(!termPrompt.includes("[x]"), termPrompt);
    const ev = world({ keys: ["=1"], env: { SFT_EVENTS_BOX: "1" } });
    assert.equal(await ev.run(), 0);
    const prompt = ev.prompts.find((p) => p.includes("[x]")) ?? "";
    assert.match(prompt, /^取り込む部品にチェックを入れてください（1 件）\n1\. \[x\] ApexClass:A {2}/);
});

test("選択: 画面の答え（=番号）と端末の番号は、選んだ番号だけを取り込む。空は何も選ばない（画面）", async () => {
    const two: Org[] = [
        { type: "ApexClass", fullName: "A", files: { [CLS]: "from org" } },
        { type: "ApexClass", fullName: "B", files: { [`${DIR}/classes/B.cls`]: "b" } },
    ];
    const B = `${DIR}/classes/B.cls`;
    const only2 = world({ org: two, keys: ["=2"], env: { SFT_EVENTS_BOX: "1" } });
    assert.equal(await only2.run(), 0);
    assert.equal(only2.files.get(CLS), undefined);
    assert.equal(only2.files.get(B), "b");
    const none = world({ org: two, keys: ["="], env: { SFT_EVENTS_BOX: "1" } });
    assert.equal(await none.run(), 0);
    assert.equal(none.files.get(CLS), undefined);
    assert.equal(none.files.get(B), undefined);
    const bad = world({ org: two, keys: ["=9", "=1,2"], env: { SFT_EVENTS_BOX: "1" } });
    assert.equal(await bad.run(), 0);
    assert.match(bad.text(), /1〜2 の番号を、カンマか空白で区切って入れてください: =9/);
    const all = world({ org: two, keys: [""] });
    assert.equal(await all.run(), 0);
    assert.equal(all.files.get(CLS), "from org");
    assert.equal(all.files.get(B), "b");
    for (const key of ["2", "1,2", "2 1"]) {
        const t = world({ org: two, keys: [key] });
        assert.equal(await t.run(), 0);
        assert.equal(t.files.get(CLS) !== undefined, key !== "2", key);
        assert.equal(t.files.get(B), "b", key);
    }
    const typo = world({ org: two, keys: ["x", "1"] });
    assert.equal(await typo.run(), 0);
    assert.equal(typo.files.get(CLS), "from org");
    assert.equal(typo.files.get(B), undefined);
});

test("段階のブランチ・記録も --since もない・取得の失敗では、何も書かずに 1", async () => {
    assert.equal(await world({ branch: "develop" }).run(), 1);
    const noRecord = world({ record: false, env: { SF_TOOLS_AI: "1" } });
    assert.equal(await noRecord.run(), 1);
    assert.match(noRecord.text(), /--since/);
    const failed = world({ retrieveFails: true });
    assert.equal(await failed.run(), 1);
    assert.equal(failed.files.get(TARGET), undefined);
    assert.deepEqual(failed.removed, ["W"]);
});

test("parseSince: 日付だけは手元の 0 時。読めなければ NaN", () => {
    assert.equal(parseSince("2026-12-01"), new Date(2026, 11, 1).getTime());
    assert.ok(Number.isNaN(parseSince("きのう")));
});

const CARD = `${DIR}/lwc/card`;
const lwc = (files: Record<string, string>): Org => ({ type: "LightningComponentBundle", fullName: "card", files });

test("LWC: __tests__ は判定にも削除にも入れない。main と同じなら、何もしない", async () => {
    const kept = { [`${CARD}/card.js`]: "js", [`${CARD}/__tests__/card.test.js`]: "test" };
    const t = world({ org: [lwc({ [`${CARD}/card.js`]: "js" })], local: kept, committed: kept });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(`${CARD}/__tests__/card.test.js`), "test");
    assert.equal(t.files.get(TARGET), undefined);
});

test("LWC: 組織で消したファイルは手元でも消し、フォルダを追記する", async () => {
    const old = { [`${CARD}/card.js`]: "js", [`${CARD}/old.css`]: "css", [`${CARD}/__tests__/card.test.js`]: "test" };
    const t = world({ org: [lwc({ [`${CARD}/card.js`]: "new js" })], local: old, committed: old });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(`${CARD}/old.css`), undefined);
    assert.equal(t.files.get(`${CARD}/__tests__/card.test.js`), "test");
    assert.equal(t.files.get(TARGET), `[files]\n${CARD}\n\n[members]\n`);
});

test("展開した静的リソース: 応答の先頭が meta でも、フォルダとして扱う", async () => {
    const meta = `${DIR}/staticresources/r.resource-meta.xml`;
    const inner = `${DIR}/staticresources/r/a.js`;
    const gone = `${DIR}/staticresources/r/gone.js`;
    const old = { [meta]: "meta", [inner]: "a", [gone]: "g" };
    const t = world({
        org: [{ type: "StaticResource", fullName: "r", files: { [meta]: "meta", [inner]: "a2" } }],
        local: old,
        committed: old,
    });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(gone), undefined);
    assert.equal(t.files.get(TARGET), `[files]\n${meta}\n\n[members]\n`);
});

test("main から来た変更を置き換えるときは、ほかの人の変更が消えていないか確かめるよう知らせる", async () => {
    const t = world({
        local: { [CLS]: "from main" },
        committed: { [CLS]: "old" },
        head: { [CLS]: "from main" },
        main: { [CLS]: "from main" },
    });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(CLS), "from org");
    assert.match(t.text(), /main でも変わっている部品です.*ApexClass:A/);
    assert.doesNotMatch(t.text(), /手元の直しを、組織の内容で置き換えました/);
});

test("手元では別の場所にある部品は、衝突にして、二重に作らない", async () => {
    const t = world({ local: { "force-app/main/default/extra/classes/A.cls": "mine" } });
    assert.equal(await t.run(), 6);
    assert.equal(t.files.get(CLS), undefined);
    assert.match(t.text(), /別の場所/);
});

test("既にあるオブジェクトの本体は、取り込まない", async () => {
    const body = `${DIR}/objects/O__c/O__c.object-meta.xml`;
    const t = world({
        org: [{ type: "CustomObject", fullName: "O__c", files: { [body]: "new" } }],
        local: { [body]: "old" },
        committed: { [body]: "old" },
    });
    assert.equal(await t.run(), 0);
    assert.equal(t.files.get(body), "old");
    assert.equal(t.files.get(TARGET), undefined);
});

test("下書きのフローは、取り込んで警告する", async () => {
    const flow = `${DIR}/flows/F.flow-meta.xml`;
    const t = world({ org: [{ type: "Flow", fullName: "F", files: { [flow]: "<status>Draft</status>" } }] });
    assert.equal(await t.run(), 0);
    assert.match(t.text(), /Draft の版を取り込みます/);
});

test("パッケージのフォルダが 2 つ以上なら、理由を出して止める", async () => {
    const t = world({});
    t.files.set("sfdx-project.json", '{"packageDirectories":[{"path":"a","default":true},{"path":"b"}]}');
    assert.equal(await t.run(), 1);
    assert.match(t.text(), /2 つ以上/);
});

test("一部のファイルを取得できなかった部品は、丸ごと取り込まない（手元のファイルを消さない）", async () => {
    const old = { [`${CARD}/card.js`]: "js", [`${CARD}/old.css`]: "css" };
    const t = world({ org: [lwc({ [`${CARD}/card.js`]: "new js" })], local: old, committed: old });
    const run = t.box.run;
    t.box.run = async (command, args, options) => {
        const r = await run(command, args, options);
        if (command !== "sf") return r;
        const json = JSON.parse(r.stdout) as { result: { files: object[] } };
        json.result.files.push({ type: "LightningComponentBundle", fullName: "card", state: "Failed" });
        return { ...r, stdout: JSON.stringify(json) };
    };
    await t.run();
    assert.equal(t.files.get(`${CARD}/old.css`), "css");
    assert.equal(t.files.get(`${CARD}/card.js`), "js");
});

test("秘密の検査: コミットしていない手元のファイルは、同じ内容でも「新しく入る分」（A）として全部調べる", async () => {
    const t = world({ local: { [CLS]: "from org" } });
    let plan = "";
    const run = t.box.run;
    t.box.run = async (command, args, options) => {
        if (command === "node" && args[1] === "scan")
            plan = t.files.get(String(args[args.indexOf("--plan") + 1])) ?? "";
        return run(command, args, options);
    };
    await t.run();
    assert.match(plan, new RegExp(`^A\\t${CLS}\\t`, "m"));
});
