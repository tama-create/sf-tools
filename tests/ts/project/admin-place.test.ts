// sft project の保守のコマンドを動かす場所（src/core/project/admin-place.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { adminPlace } from "../../../src/core/project/admin-place.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

const ROOT = "/home/u/sft-work";
const A = `${ROOT}/admin/force-a`;
const B = `${ROOT}/admin/force-b`;
const JOB = `${ROOT}/JOB-1/force-a`;

/** clones: フォルダ → origin の owner/repo（"" は origin なし） */
function setup(clones: Record<string, string>, env: Record<string, string> = {}) {
    const fake = fakeToolbox(
        ({ command, args }) => {
            const repo = command === "git" && args[0] === "-C" ? clones[args[1] ?? ""] : undefined;
            return repo ? result({ stdout: `https://github.com/${repo}.git\n` }) : result({ code: 2 });
        },
        [],
        env,
    );
    for (const dir of Object.keys(clones)) fake.files.set(`${dir}/.git`, "");
    const place = (cwd: string, ...args: string[]) => adminPlace(["project", ...args], fake.box, cwd, ROOT);
    return { fake, place };
}

const move = (dir: string, repo: string) => ({ kind: "move", folder: { dir, repo } });

test("force-* の外: 管理者用のフォルダが 1 つなら、そこへ移る（どの保守のコマンドも）", async () => {
    const s = setup({ [A]: "o/force-a", [JOB]: "o/force-a" });
    for (const sub of ["upgrade", "status", "verify", "reconnect", "add-tier", "remove-tier", "update-secret"])
        for (const cwd of ["/home/u/sf-tools", ROOT, `${ROOT}/admin`, "/"])
            assert.deepEqual(await s.place(cwd, sub), move(A, "o/force-a"), `${sub} ${cwd}`);
});

test("force-* の外: 複数なら、人が選ぶ。クローンでないもの・GitHub でないものは、並べない", async () => {
    const s = setup({
        [B]: "o/force-b",
        [A]: "o/force-a",
        [`${ROOT}/admin/force-c`]: "",
        [`${ROOT}/admin/x`]: "o/force-x",
    });
    s.fake.files.set(`${ROOT}/admin/force-d/file`, "");
    assert.deepEqual(await s.place("/home/u", "upgrade"), {
        kind: "choose",
        folders: [
            { dir: A, repo: "o/force-a" },
            { dir: B, repo: "o/force-b" },
        ],
    });
});

test("force-* の外: 管理者用のフォルダがなければ missing（どのプロジェクトかは、分からない）", async () => {
    const s = setup({ [JOB]: "o/force-a" });
    assert.deepEqual(await s.place("/home/u", "status"), { kind: "missing", repo: null });
});

test("管理者用のフォルダの中: そのまま。下のフォルダからは、一番上へ移る。ほかのプロジェクトがあっても、選ばせない", async () => {
    const s = setup({ [A]: "o/force-a", [B]: "o/force-b" });
    assert.deepEqual(await s.place(B, "upgrade"), { kind: "stay" });
    // force-app は、名前が force- で始まるが、クローンではない
    assert.deepEqual(await s.place(`${B}/force-app/main`, "upgrade"), move(B, "o/force-b"));
    // 作業フォルダの決まりより前に作った、ほかの場所の admin も、管理者用とみなす
    const old = "/work/admin/force-old";
    assert.deepEqual(await setup({ [old]: "o/force-old", [A]: "o/force-a" }).place(old, "upgrade"), { kind: "stay" });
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

test("sft metasync を手で動かすときも、管理者用のフォルダへ移る（計画の表示だけでも、main へ切り替えるため）。Actions では移らない", async () => {
    const clones = { [A]: "o/force-a", [JOB]: "o/force-a" };
    const s = setup(clones);
    for (const cwd of [JOB, "/home/u"])
        for (const args of [["metasync"], ["metasync", "-n", "-y"]])
            assert.deepEqual(await adminPlace(args, s.fake.box, cwd, ROOT), move(A, "o/force-a"));
    const actions = setup(clones, { GITHUB_ACTIONS: "true" });
    assert.deepEqual(await adminPlace(["metasync"], actions.fake.box, JOB, ROOT), { kind: "stay" });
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
        assert.deepEqual(await s.place(JOB, ...args), { kind: "stay" }, args.join(" "));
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
    const s = setup({ [A]: "o/force-a" }, { GITHUB_ACTIONS: "true" });
    assert.deepEqual(await s.place("/runner/work", "update-secret"), { kind: "stay" });
    assert.deepEqual(await s.place("/runner/work", "status"), move(A, "o/force-a"));
});

test("origin を読めない force-* の中では、移らない（理由は、コマンドが出す）", async () => {
    const s = setup({ [A]: "o/force-a", [JOB]: "" });
    assert.deepEqual(await s.place(JOB, "upgrade"), { kind: "stay" });
});
