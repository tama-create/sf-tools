import assert from "node:assert/strict";
import { test } from "node:test";
import { CreateStop, parseKv } from "../../../src/core/project/create-state.ts";
import { parseCreateArgs, recommendReview, runProjectCreate } from "../../../src/core/project/project-create.ts";
import { ADMIN, makeCtx, REPO, type W } from "../create-fixture.ts";
import { result } from "../fake-toolbox.ts";

const PROGRESS = `${ADMIN}/.sf-init-shop.progress`;
const ENV = `${ADMIN}/.sf-init-shop.env`;
const LOCK = `${ADMIN}/.sf-init-shop.lock/pid`;
const ID = ["--owner", "acme", "--project", "shop"];

function setup(w: W = {}, keys: string[] = [], lines: (string | null)[] = []) {
    const s = makeCtx(w, keys);
    const queue = [...lines];
    const opened: string[] = [];
    const openBrowser = async (url: string) => {
        opened.push(url);
    };
    const deps = { ...s.ctx.deps, workflowTemplateDir: "/tpl/.github/workflows", openBrowser };
    deps.prompts = { ...deps.prompts, line: async () => (queue.length > 0 ? (queue.shift() as string | null) : null) };
    const run = (args: string[]) => runProjectCreate(args, s.t.box, deps, s.ctx.ask);
    return { ...s, deps, run, opened, text: () => s.t.err.join("\n") };
}

test("引数: --only・--resume は 1〜10 の整数だけ。不明なオプション・値のない --owner は止める", () => {
    assert.deepEqual(parseCreateArgs(["--owner", "acme", "--only", "10"]), {
        owner: "acme",
        project: "",
        only: 10,
        resume: 1,
    });
    assert.equal(parseCreateArgs(["--resume", "3", "-v"]).resume, 3);
    assert.throws(() => parseCreateArgs(["--only", "11"]), /1〜10 の整数/);
    assert.throws(() => parseCreateArgs(["--resume"]), /（指定なし）/);
    assert.throws(() => parseCreateArgs(["--owner"]), CreateStop);
    assert.throws(() => parseCreateArgs(["--force"]), /不明なオプション/);
});

test("admin・force-* の中では動かさない。プロジェクト名・オーナー名が正しくなければ止める", async () => {
    let s = setup();
    s.deps.cwd = "/w/force-shop";
    assert.equal(await s.run(ID), 1);
    assert.match(s.text(), /クローン（force-\*）の中では実行できません/);
    s = setup();
    s.deps.cwd = "/w/admin";
    assert.equal(await s.run(ID), 1);
    s = setup();
    assert.equal(await s.run(["--project", "-bad"]), 1);
    assert.match(s.text(), /プロジェクト名.*正しくありません/);
    s = setup();
    assert.equal(await s.run(["--owner", "a_b", "--project", "shop"]), 1);
    assert.match(s.text(), /オーナー名が正しくありません/);
});

test("途中のセットアップがあれば、最初に続けるかを聞き、選ぶと名前を聞かずに進む", async () => {
    const s = setup();
    s.t.files.set(PROGRESS, 'SF_INIT_DONE_PHASE="7"\n');
    s.t.files.set(ENV, 'REPO_FULL_NAME="acme/force-shop"\n');
    const asked: string[][] = [];
    s.deps.prompts.choose = async (_title, items) => {
        asked.push([...items]);
        return 0;
    };
    s.deps.cwd = ADMIN.replace(/\/admin$/, "");
    assert.equal(await s.run([]), 1); // 開始画面の Enter に答えないので、そこで中断する
    assert.deepEqual(asked, [["acme/force-shop の続き", "別のプロジェクトを、新しく作る"]]);
    assert.match(s.text(), /作るもの {3}: acme\/force-shop/);
});

test("--only 1: 確認のあと Phase 1 だけを動かし、進捗は書かない。ロックに PID を書く", async () => {
    const s = setup();
    assert.equal(await s.run([...ID, "--only", "1"]), 0);
    assert.match(s.text(), /管理者専用/);
    assert.match(s.text(), /実行フェーズ: Phase 1 〜 Phase 1/);
    assert.equal(s.t.files.has(PROGRESS), false);
    assert.equal(s.t.files.get(LOCK), "100\n");
    assert.doesNotMatch(s.text(), /ステップ 1 \/ 9/);
    // admin/ を作ってからの表示とコマンドは、admin/logs/project-create.log にも残る
    const log = s.t.files.get(`${ADMIN}/logs/project-create.log`) ?? "";
    assert.match(log, /\[INFO\] 実行フェーズ: Phase 1/);
    assert.match(log, /\[CMD\] Command: \[sft project create\] gh auth status/);
});

test("同じプロジェクトを実行中（PID が生きている）なら止める。いなければ引き継ぐ", async () => {
    let s = setup();
    s.t.files.set(LOCK, "999\n");
    s.deps.pidAlive = () => true;
    assert.equal(await s.run([...ID, "--only", "1"]), 1);
    assert.match(s.text(), /すでに実行中です（PID 999/);
    s = setup();
    s.t.files.set(LOCK, "999\n");
    assert.equal(await s.run([...ID, "--only", "1"]), 0);
    assert.match(s.text(), /古いロックを引き継ぎます/);
});

test("--resume 2: 成功した Phase ごとに、進捗（Phase・日時・sft の版）を書く。失敗したら、続きをやる案内を出して止める", async () => {
    // 偽物の clone はファイルを作らないので、クローン先と .git を作る（Phase 4 以降は、クローンにだけ書く）
    const s: ReturnType<typeof setup> = setup({
        extra: (c) => {
            if (c.args.includes("clone")) for (const p of [REPO, `${REPO}/.git`]) s.t.files.set(p, "");
            return undefined;
        },
    });
    assert.equal(await s.run([...ID, "--resume", "2"]), 1);
    const p = parseKv(s.t.files.get(PROGRESS) ?? "");
    assert.deepEqual(p, { SF_INIT_DONE_PHASE: "4", SF_INIT_DONE_AT: "2026-12-01 09:05", SF_INIT_SFT_VERSION: "0.1.0" });
    assert.match(s.text(), /ステップ 4 \/ 9: ブランチの構成/);
    assert.match(s.text(), /「ブランチの構成」の最初から、再開します/);
    assert.equal(parseKv(s.t.files.get(ENV) ?? "").REPO_DIR, REPO);
});

test("通しの実行: 前回の進捗があれば「続きをやる / 最初から / 中断」。版が違えば止める。続きは Phase 1 を足す", async () => {
    const state = `REPO_FULL_NAME="acme/force-shop"\nREPO_DIR="${REPO}"\n`;
    const prog = (v: string) =>
        `SF_INIT_DONE_PHASE=3\nSF_INIT_DONE_AT="2026-12-01 08:00"\nSF_INIT_SFT_VERSION="${v}"\n`;
    let s = setup({}, ["q"], [""]);
    s.t.files.set(ENV, state);
    s.t.files.set(PROGRESS, prog("0.1.0"));
    assert.equal(await s.run(ID), 1);
    assert.match(s.text(), /「リポジトリの作成」まで完了しています（2026-12-01 08:00）/);
    assert.match(s.text(), /「設定ファイルの作成」から、続きをやる/);
    s = setup({}, [], [""]);
    s.t.files.set(ENV, state);
    s.t.files.set(PROGRESS, prog("0.0.9"));
    assert.equal(await s.run(ID), 1);
    assert.match(s.text(), /別の版の sft（0.0.9）/);
    s = setup({ missing: "sf" }, ["1"], [""]);
    s.t.files.set(ENV, state);
    s.t.files.set(PROGRESS, prog("0.1.0"));
    assert.equal(await s.run(ID), 1);
    assert.match(s.text(), /ステップ 1 \/ 9: 準備の確認/);
    assert.match(s.text(), /最初から、始まります/);
    assert.equal(s.t.files.get(PROGRESS), prog("0.1.0"));
});

test("開始画面で q なら止める。完了済みなら選ばせ、--resume・--only は止める", async () => {
    let s = setup({}, [], ["q"]);
    assert.equal(await s.run(ID), 1);
    assert.match(s.text(), /中断しました/);
    const done: W = {
        extra: (c) => {
            const a = c.args.join(" ");
            if (a.endsWith("config --get sf-tools.setup-complete")) return result({ stdout: "1\n" });
            return undefined;
        },
    };
    s = setup(done, ["q"], [""]);
    s.t.files.set(REPO, "");
    s.t.files.set(`${REPO}/.git`, "");
    assert.equal(await s.run(ID), 0);
    assert.match(s.text(), /セットアップが、すでに完了しています/);
    s = setup(done);
    s.t.files.set(REPO, "");
    s.t.files.set(`${REPO}/.git`, "");
    assert.equal(await s.run([...ID, "--only", "3"]), 1);
    assert.match(s.text(), /--resume \/ --only は使えません/);
});

test("古いロックの引き継ぎ: 別の実行が引き継ぎ中なら、止める（古いロックは消さない）", async () => {
    const s = setup();
    s.t.files.set(LOCK, "999\n");
    s.deps.createExclusive = (path) => !path.endsWith("takeover");
    assert.equal(await s.run([...ID, "--only", "1"]), 1);
    assert.match(s.text(), /別の実行が引き継いでいます/);
    assert.match(s.text(), /takeover を消してください/);
    assert.equal(s.t.files.get(LOCK), "999\n");
});

test("最後のおすすめ: 手順書の場所を出し、Enter で開く・s なら開かない・端末でなければ聞かない", async () => {
    for (const [interactive, key, opens] of [
        [true, "", 1],
        [true, "s", 0],
        [false, "", 0],
    ] as const) {
        const s = setup({}, [], [key]);
        await recommendReview(s.t.box, { ...s.deps, interactive });
        assert.match(s.text(), /admin\/setup\.html#review-required/);
        assert.equal(s.opened.length, opens, `${interactive} ${key}`);
    }
});
