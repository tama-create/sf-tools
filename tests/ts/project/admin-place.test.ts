// sft project の保守のコマンドを動かす場所（src/core/project/admin-place.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { adminPlace } from "../../../src/core/project/admin-place.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

const ROOT = "/home/u/sft-work";
const A = `${ROOT}/admin/force-a`;
const B = `${ROOT}/admin/force-b`;
const JOB = `${ROOT}/JOB-1/force-a`;

/** clones: フォルダ → origin の owner/repo（"" は origin なし。: を含めば、URL そのもの）。broken: .git が壊れていて、git が、上のフォルダのリポジトリを答えるもの */
function setup(clones: Record<string, string>, env: Record<string, string> = {}, broken: string[] = []) {
    const fake = fakeToolbox(
        ({ command, args }) => {
            const repo = command === "git" && args[0] === "-C" ? clones[args[1] ?? ""] : undefined;
            if (command === "git" && args.includes("--show-prefix"))
                return result({ stdout: broken.some((d) => d === args[1]) ? "admin/x/\n" : "\n" });
            const url = repo?.includes(":") ? repo : `https://github.com/${repo}.git`;
            return repo ? result({ stdout: `${url}\n` }) : result({ code: 2 });
        },
        [],
        env,
    );
    for (const dir of Object.keys(clones)) fake.files.set(`${dir}/.git`, "");
    const place = (cwd: string, ...args: string[]) => adminPlace(["project", ...args], fake.box, cwd, ROOT);
    return { fake, place };
}

/** 本物の GitHub Actions の環境（GITHUB_ACTIONS だけでは、本物とみなさない） */
const ACTIONS = {
    GITHUB_ACTIONS: "true",
    GITHUB_RUN_ID: "1",
    GITHUB_REPOSITORY: "o/force-a",
    GITHUB_WORKFLOW: "w",
    RUNNER_OS: "Linux",
};

const move = (dir: string, repo: string) => ({ kind: "move", folder: { dir, repo } });

test("force-* の外: 管理者用のフォルダが 1 つなら、そこへ移る（どの保守のコマンドも）", async () => {
    const s = setup({ [A]: "o/force-a", [JOB]: "o/force-a" });
    for (const sub of ["upgrade", "status", "verify", "reconnect", "add-tier", "remove-tier", "update-secret"])
        for (const cwd of ["/home/u/sf-tools", ROOT, `${ROOT}/admin`, "/"])
            assert.deepEqual(await s.place(cwd, sub), move(A, "o/force-a"), `${sub} ${cwd}`);
});

test("force-* の外: 複数なら、人が選ぶ。どのプロジェクトかは、フォルダの名前ではなく origin で決める。関係ないものは、並べない", async () => {
    const s = setup({
        [B]: "o/force-b",
        [`${ROOT}/admin/Force-A`]: "o/Force-A",
        [`${ROOT}/admin/x`]: "o/force-x",
        [`${ROOT}/admin/other`]: "o/other",
        [`${ROOT}/admin/none`]: "",
    });
    s.fake.files.set(`${ROOT}/admin/logs/file`, "");
    // ただのファイルは、名前が force- でも、フォルダではない
    s.fake.files.set(`${ROOT}/admin/force-notes.txt`, "");
    assert.deepEqual(await s.place("/home/u", "upgrade"), {
        kind: "choose",
        folders: [
            { dir: `${ROOT}/admin/Force-A`, repo: "o/Force-A" },
            { dir: B, repo: "o/force-b" },
            { dir: `${ROOT}/admin/x`, repo: "o/force-x" },
        ],
        unknown: [],
    });
});

test("force-* の外: どのプロジェクトか決められないフォルダがあれば、残りが 1 つでも、自動で移らない。残りがなければ、理由を出して止める", async () => {
    const cases: [string, string | null, RegExp][] = [
        ["Force-A", "", /origin）の URL を取得できません/],
        ["force-a", "git@github-work:o/force-a.git", /GitHub のリポジトリではありません: git@github-work:o\/force-a/],
        ["renamed", "git@github-work:o/force-a.git", /GitHub のリポジトリではありません/],
        ["force-a", "o/other", /中身は o\/other で、force-XXXX のプロジェクトではありません/],
        ["force-a", null, /Git のクローンではありません/],
    ];
    for (const [name, origin, reason] of cases) {
        const dir = `${ROOT}/admin/${name}`;
        const s = setup({ [B]: "o/force-b", ...(origin === null ? {} : { [dir]: origin }) });
        if (origin === null) s.fake.files.set(`${dir}/file`, "");
        const got = await s.place("/home/u", "upgrade");
        assert.ok(got.kind === "choose", name);
        assert.deepEqual(got.folders, [{ dir: B, repo: "o/force-b" }]);
        assert.equal(got.unknown.length, 1);
        assert.ok(got.unknown[0]?.startsWith(`${dir}: `));
        assert.match(got.unknown[0] ?? "", reason);

        const alone = setup(origin === null ? {} : { [dir]: origin });
        if (origin === null) alone.fake.files.set(`${dir}/file`, "");
        const stop = await alone.place("/home/u", "upgrade");
        assert.ok(stop.kind === "stopped", name);
        assert.match(stop.reason, reason);
    }
});

test("force-* の外: 管理者用のフォルダがなければ missing（どのプロジェクトかは、分からない）", async () => {
    const s = setup({ [JOB]: "o/force-a" });
    assert.deepEqual(await s.place("/home/u", "status"), { kind: "missing", repo: null });
});

test("管理者用のフォルダの中: そこで動かす。下のフォルダからは、一番上へ移る。ほかのプロジェクトがあっても、選ばせない", async () => {
    const s = setup({ [A]: "o/force-a", [B]: "o/force-b" });
    assert.deepEqual(await s.place(B, "upgrade"), move(B, "o/force-b"));
    // force-app は、名前が force- で始まるが、クローンではない
    assert.deepEqual(await s.place(`${B}/force-app/main`, "upgrade"), move(B, "o/force-b"));
    // 作業フォルダの決まりより前に作った、ほかの場所の admin も、管理者用とみなす
    const old = "/work/admin/force-old";
    const s2 = setup({ [old]: "o/force-old", [A]: "o/force-a" });
    assert.deepEqual(await s2.place(old, "upgrade"), move(old, "o/force-old"));
});

test("開発者の作業フォルダの中: 同じリポジトリの、管理者用のフォルダへ移る（大文字・小文字は区別しない）", async () => {
    const s = setup({ [A]: "O/Force-A", [B]: "o/force-b", [JOB]: "o/force-a" });
    for (const args of [["upgrade"], ["upgrade", "--rollback"], ["verify"], ["update-secret"], ["add-tier", "staging"]])
        assert.deepEqual(await s.place(JOB, ...args), move(A, "O/Force-A"), args.join(" "));
});

test("開発者の作業フォルダの中: 管理者用がなければ、変更するものは missing（別のプロジェクトへは移らない）", async () => {
    const s = setup({ [B]: "o/force-b", [JOB]: "o/force-a" });
    for (const args of [["upgrade"], ["upgrade", "--rollback"], ["verify"], ["reconnect", "main"], ["update-secret"]])
        assert.deepEqual(await s.place(JOB, ...args), { kind: "missing", repo: "o/force-a" }, args.join(" "));
});

test("開発者の作業フォルダの中: フォルダの名前を変えていても、origin で分かる。別のプロジェクトへは移らない", async () => {
    for (const name of ["Force-A", "renamed"]) {
        const dir = `${ROOT}/JOB-1/${name}`;
        const s = setup({ [B]: "o/force-b", [dir]: "o/force-a" });
        for (const cwd of [dir, `${dir}/force-app/main`])
            assert.deepEqual(await s.place(cwd, "upgrade"), { kind: "missing", repo: "o/force-a" }, cwd);
        const both = setup({ [A]: "o/force-a", [B]: "o/force-b", [dir]: "o/force-a" });
        assert.deepEqual(await both.place(dir, "upgrade"), move(A, "o/force-a"));
    }
    // 中に、ほかのリポジトリのクローンがあっても、外側のプロジェクト
    const s = setup({ [A]: "o/force-a", [B]: "o/force-b", [JOB]: "o/force-a", [`${JOB}/lib`]: "o/lib" });
    assert.deepEqual(await s.place(`${JOB}/lib`, "upgrade"), move(A, "o/force-a"));
});

test("どのプロジェクトか決められないフォルダの中: 変更するものは、理由を出して止める。読み取りだけなら、そのまま（理由は、コマンドが出す）", async () => {
    for (const [dir, origin, reason] of [
        [JOB, "", /origin）の URL を取得できません/],
        [JOB, "o/backup", /中身は o\/backup で/],
        [`${ROOT}/JOB-1/renamed`, "git@github-work:o/force-a.git", /GitHub のリポジトリではありません/],
        [A, "o/other", /中身は o\/other で/],
    ] as const) {
        const s = setup({ [B]: "o/force-b", [dir]: origin });
        for (const args of [["project", "upgrade"], ["metasync"]]) {
            const got = await adminPlace(args, s.fake.box, dir, ROOT);
            assert.ok(got.kind === "stopped", `${dir} ${args}`);
            assert.match(got.reason, reason);
        }
        assert.deepEqual(await s.place(dir, "status"), { kind: "stay" });
    }
});

test("壊れた .git のフォルダは、上のフォルダのプロジェクトと取り違えない", async () => {
    // 作業フォルダ自体が、別のプロジェクトのクローン。admin/force-a の .git は、途中で止まったクローンの残り
    const clones = { [ROOT]: "o/force-work", [A]: "o/force-work" };
    const s = setup(clones, {}, [A]);
    for (const cwd of [A, "/home/u"]) {
        const got = await s.place(cwd, "upgrade");
        assert.ok(got.kind === "stopped", cwd);
        assert.match(got.reason, /Git のクローンとして読めません/);
        // この状態で origin を直させると、上のフォルダのほうを書き換えてしまう
        assert.doesNotMatch(got.reason, /set-url/);
    }
    const two = await setup({ ...clones, [B]: "o/force-b" }, {}, [A]).place("/home/u", "upgrade");
    assert.ok(two.kind === "choose");
    assert.deepEqual(two.folders, [{ dir: B, repo: "o/force-b" }]);
    // プロジェクトらしくない名前のものは、関係ないものとして飛ばす（外側のプロジェクトで決める）
    const inner = `${JOB}/tmp`;
    const t = setup({ [A]: "o/force-a", [JOB]: "o/force-a", [inner]: "o/force-a" }, {}, [inner]);
    assert.deepEqual(await t.place(inner, "upgrade"), move(A, "o/force-a"));
});

test("sft metasync を手で動かすときも、管理者用のフォルダへ移る（計画の表示だけでも、main へ切り替えるため）。Actions では移らない", async () => {
    const clones = { [A]: "o/force-a", [JOB]: "o/force-a" };
    const s = setup(clones);
    for (const cwd of [JOB, "/home/u"])
        for (const args of [["metasync"], ["metasync", "-n", "-y"]])
            assert.deepEqual(await adminPlace(args, s.fake.box, cwd, ROOT), move(A, "o/force-a"));
    const actions = setup(clones, ACTIONS);
    assert.deepEqual(await adminPlace(["metasync"], actions.fake.box, JOB, ROOT), { kind: "stay" });
    // GITHUB_ACTIONS=true を手元で設定しただけでは、作業フォルダで動かさない
    const fakeActions = setup(clones, { GITHUB_ACTIONS: "true" });
    assert.deepEqual(await adminPlace(["metasync"], fakeActions.fake.box, JOB, ROOT), move(A, "o/force-a"));
});

test("使い方の表示（--help）では、移らない・作ろうとしない", async () => {
    const s = setup({});
    for (const args of [
        ["metasync", "--help"],
        ["project", "upgrade", "-h"],
    ])
        assert.deepEqual(await adminPlace(args, s.fake.box, "/home/u", ROOT), { kind: "stay" });
});

test("開発者の作業フォルダの中: 読み取りだけなら、そのまま動かす", async () => {
    const s = setup({ [A]: "o/force-a", [JOB]: "o/force-a" });
    for (const args of [["status"], ["upgrade", "--check"], ["verify", "--plan"]]) {
        assert.deepEqual(await s.place(JOB, ...args), move(JOB, "o/force-a"), args.join(" "));
        assert.deepEqual(await s.place(`${JOB}/sf-tools`, ...args), move(JOB, "o/force-a"), args.join(" "));
    }
});

test("対象にしないもの: create・update-workflows（作業用のブランチで動かす）・知らない名前・ほかのコマンド", async () => {
    const s = setup({ [A]: "o/force-a", [JOB]: "o/force-a" });
    for (const args of [
        ["create"],
        ["update-workflows"],
        ["update-workflows", "--check"],
        ["知らない"],
        [],
        ["--help"],
    ])
        for (const cwd of [JOB, "/home/u"]) assert.deepEqual(await s.place(cwd, ...args), { kind: "stay" });
    assert.deepEqual(await adminPlace(["status"], s.fake.box, "/home/u", ROOT), { kind: "stay" });
    assert.deepEqual(s.fake.calls, []);
});

test("GitHub Actions の上の update-secret は、チェックアウトした場所のまま。ほかは、Actions でも移る", async () => {
    const s = setup({ [A]: "o/force-a" }, ACTIONS);
    assert.deepEqual(await s.place("/runner/work", "update-secret"), { kind: "stay" });
    assert.deepEqual(await s.place("/runner/work", "status"), move(A, "o/force-a"));
    const fakeActions = setup({ [A]: "o/force-a", [JOB]: "o/force-a" }, { GITHUB_ACTIONS: "true" });
    assert.deepEqual(await fakeActions.place(JOB, "update-secret"), move(A, "o/force-a"));
});
