// 管理者用のフォルダがないパソコンで、確かめてから作る（src/core/project/admin-folder-make.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { type MakePrompts, makeAdminFolder } from "../../../src/core/project/admin-folder-make.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

const ADMIN = "/home/u/sft-work/admin";

type World = {
    user?: string;
    /** 組織 → 役割 */
    orgs?: Record<string, "admin" | "member">;
    /** オーナー → XXXX の一覧 */
    projects?: Record<string, string[]>;
    remoteAdmin?: boolean;
    cloneFails?: boolean;
    ffFails?: boolean;
};

function setup(w: World, answers: { choose?: number | "quit"; yes?: boolean } = {}) {
    const user = w.user ?? "me";
    const orgs = w.orgs ?? {};
    const fake = fakeToolbox(({ command, args }) => {
        const a = args.join(" ");
        if (command === "gh") {
            if (a.startsWith("api user --jq")) return user ? result({ stdout: `${user}\n` }) : result({ code: 1 });
            if (a.startsWith("api user/memberships/orgs --jq"))
                return result({
                    stdout: Object.keys(orgs)
                        .filter((o) => orgs[o] === "admin")
                        .join("\n"),
                });
            const org = /^api user\/memberships\/orgs\/(\S+)/.exec(a)?.[1];
            if (org) return orgs[org] ? result({ stdout: `${orgs[org]} active\n` }) : result({ code: 1 });
            if (a.startsWith("repo list")) return result({ stdout: (w.projects?.[args[2] ?? ""] ?? []).join("\n") });
        }
        if (command === "git") {
            if (args[0] === "clone") return result({ code: w.cloneFails ? 128 : 0 });
            if (a.includes("refs/remotes/origin/admin")) return result({ code: w.remoteAdmin ? 0 : 1 });
            if (a.includes("symbolic-ref")) return result({ stdout: "main\n" });
            if (a.includes("refs/heads/admin")) return result({ code: 1 });
            if (a.includes("--ff-only")) return result({ code: w.ffFails ? 1 : 0 });
        }
        return result();
    });
    const asked: string[] = [];
    const prompts: MakePrompts = {
        choose: async (title, items) => {
            asked.push(`${title} ${items.join(",")}`);
            return answers.choose ?? 0;
        },
        confirm: async (q) => {
            asked.push(q);
            return answers.yes ?? true;
        },
    };
    const git = () => fake.calls.filter((c) => c.command === "git").map((c) => c.args.join(" "));
    return { fake, asked, git, make: (repo: string | null) => makeAdminFolder(fake.box, ADMIN, repo, prompts) };
}

test("管理者なら、聞いてからクローンし、admin ブランチに main を取り込む。GitHub には書かない", async () => {
    const s = setup({ orgs: { acme: "admin" }, remoteAdmin: true });
    assert.deepEqual(await s.make("acme/force-a"), {
        kind: "made",
        folder: { dir: `${ADMIN}/force-a`, repo: "acme/force-a" },
    });
    assert.deepEqual(s.asked, ["GitHub から取ってきて、作りますか？"]);
    const [clone, ...rest] = s.git();
    assert.equal(clone, `clone -c core.longpaths=true https://github.com/acme/force-a.git ${ADMIN}/force-a`);
    assert.deepEqual(
        rest.filter((l) => !/ (rev-parse|symbolic-ref) /.test(l)),
        [
            `-C ${ADMIN}/force-a checkout --quiet -b admin --track origin/admin`,
            `-C ${ADMIN}/force-a merge --quiet --ff-only origin/main`,
        ],
    );
});

test("GitHub に admin ブランチがなければ、main のまま（手元だけの admin で、セットアップの完了と取り違えない）", async () => {
    const s = setup({ user: "me" });
    assert.equal((await s.make("me/force-a")).kind, "made");
    assert.deepEqual(
        s.git().filter((l) => / (checkout|branch|push) /.test(l)),
        [],
    );
});

test("main を取り込めないときは、知らせて続ける", async () => {
    const s = setup({ orgs: { acme: "admin" }, remoteAdmin: true, ffFails: true });
    assert.equal((await s.make("acme/force-a")).kind, "made");
    assert.match(s.fake.err.join("\n"), /\[WARNING\] .*main を取り込めませんでした.*直し方: /);
});

test("管理者でない・gh のユーザーを読めないときは、聞かず・作らずに止める", async () => {
    for (const w of [{ orgs: { acme: "member" as const } }, {}, { user: "" }]) {
        const s = setup(w);
        const got = await s.make("acme/force-a");
        assert.match(
            got.kind === "stopped" ? got.reason : "",
            /^管理者であることを確かめられないため、実行できません。/,
        );
        assert.deepEqual([s.asked, s.git()], [[], []]);
    }
});

test("作るのを断ったら、何もせずに止める。クローンの失敗も、止める", async () => {
    const no = setup({ user: "me" }, { yes: false });
    assert.deepEqual(await no.make("me/force-a"), { kind: "stopped", reason: "中断しました。" });
    assert.deepEqual(no.git(), []);
    const failed = setup({ user: "me", cloneFails: true });
    assert.deepEqual(await failed.make("me/force-a"), {
        kind: "stopped",
        reason: "クローンに失敗しました: me/force-a",
    });
    assert.equal(failed.git().length, 1);
});

test("同じ名前のフォルダが、すでにあれば（別のもの）、触らずに止める", async () => {
    const s = setup({ user: "me" });
    s.fake.files.set(`${ADMIN}/force-a`, "");
    const got = await s.make("me/force-a");
    assert.match(
        got.kind === "stopped" ? got.reason : "",
        /me\/force-a のクローンだと確かめられません.*\n {2}\S.*名前を変えるか移してください/,
    );
    assert.deepEqual([s.asked, s.git()], [[], []]);
});

test("どのプロジェクトか分からないとき: 自分が管理者のオーナーの force-* から選ぶ。1 つなら選ばせない。0 なら止める", async () => {
    const projects = { acme: ["a", "b"], other: ["x"], me: ["mine"] };
    const many = setup({ orgs: { acme: "admin", other: "member" }, projects }, { choose: 1 });
    const got = await many.make(null);
    assert.equal(got.kind === "made" ? got.folder.repo : "", "acme/force-b");
    assert.match(many.asked[0] ?? "", /どのプロジェクトですか？ acme\/force-a,acme\/force-b,me\/force-mine$/);

    const one = setup({ projects: { me: ["mine"] } });
    assert.equal((await one.make(null)).kind, "made");
    assert.deepEqual(one.asked, ["GitHub から取ってきて、作りますか？"]);

    const quit = setup({ orgs: { acme: "admin" }, projects }, { choose: "quit" });
    assert.deepEqual(await quit.make(null), { kind: "stopped", reason: "中断しました。" });

    const none = await setup({}).make(null);
    assert.match(
        none.kind === "stopped" ? none.reason : "",
        /あなたが管理者のプロジェクト（force-XXXX）が見つかりません/,
    );
});
