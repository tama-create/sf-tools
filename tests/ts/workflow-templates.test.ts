// templates/.github/workflows/（force-* に置くワークフローの雛形）の静的な検査。
// 実際に動かせるのは、sft が npm に公開されたあと（force-test-ts）。それまでの間、書き間違いを、ここで防ぐ
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const DIR = join(import.meta.dirname, "..", "..", "templates", ".github", "workflows");
const files = readdirSync(DIR).filter((f) => f.endsWith(".yml"));
const read = (f: string): string => readFileSync(join(DIR, f), "utf8");
/** 本体（冒頭の # のコメントを除く） */
const body = (f: string): string =>
    read(f)
        .split("\n")
        .filter((l) => !l.startsWith("#"))
        .join("\n");

const ciSource = readFileSync(join(import.meta.dirname, "..", "..", "src", "commands", "ci.ts"), "utf8");
const STEPS = [...(/const STEPS = \[([^\]]+)\]/.exec(ciSource)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);

test("4 本の雛形がある", () => {
    assert.deepEqual(files.sort(), ["wf-metasync.yml", "wf-release.yml", "wf-sequence.yml", "wf-validate.yml"]);
    assert.ok(STEPS.length > 10, "sft ci の手順の一覧を読めない");
});

test("呼ぶ sft ci の手順は、すべて実在する", () => {
    for (const f of files) {
        for (const m of body(f).matchAll(/\$SFT ci ([a-z-]+)/g)) {
            assert.ok(STEPS.includes(m[1] as string), `${f}: 知らない手順 ${m[1]}`);
        }
    }
});

test("シェル版の道具（sf-tools の clone・sf-*.sh・SF_TOOLS_BRANCH）を使わない", () => {
    for (const f of files) {
        const b = body(f);
        assert.doesNotMatch(b, /git clone/, f);
        assert.doesNotMatch(b, /sf-[a-z-]+\.sh/, f);
        assert.doesNotMatch(b, /SF_TOOLS_BRANCH/, f);
        assert.doesNotMatch(b, /~\/sf-tools|\$HOME\/sf-tools/, f);
    }
});

test("sft の入口は、1 か所（SFT）に書き、凍結した場所を指す", () => {
    for (const f of files) {
        // ジョブ全体の定義（2 字下げ）のほか、PR の先端の sf-tools を使うステップが、自分の env に持つ
        const defs = body(f).match(/^ +SFT: node .*$/gm) ?? [];
        assert.ok(defs.length >= 1, `${f}: SFT の定義がない`);
        for (const d of defs) assert.match(d, /sf-tools\/node_modules\/@tama-create\/sf-tools\/bin\/sft\.js$/, f);
        assert.doesNotMatch(
            body(f).replace(/^ +SFT: .*$/gm, ""),
            /bin\/sft\.js/,
            `${f}: 入口を、SFT 以外にも書いている`,
        );
    }
});

const UNSAFE_IN_RUN =
    /\$\{\{ *(secrets|vars)\.|github\.event\.pull_request\.(head\.ref|title|base\.ref)|github\.head_ref|steps\.[^}]*outputs|needs\.[^}]*outputs/;

test("Secrets・利用者が決める値を、run の中に直接埋め込まない（環境変数で受け取る）", () => {
    for (const f of files) {
        const lines = body(f).split("\n");
        lines.forEach((l, i) => {
            if (/^\s*run:/.test(l)) {
                assert.doesNotMatch(l, /\$\{\{ *(secrets|vars)\./, `${f}:${i + 1}`);
                assert.doesNotMatch(l, UNSAFE_IN_RUN, `${f}:${i + 1}`);
            }
        });
        // 複数行の run（| で始まる）の中も
        for (const m of body(f).matchAll(/run: \|\n((?: {10}.*\n?)+)/g)) {
            assert.doesNotMatch(m[1] as string, UNSAFE_IN_RUN, f);
        }
    }
});

test("必須チェックのジョブ名を変えない（Ruleset が、名前で照合する）", () => {
    const names = (f: string) => [...body(f).matchAll(/^ {4}name: (.+)$/gm)].map((m) => m[1]);
    assert.deepEqual(names("wf-validate.yml"), ["対象ファイル確認", "デプロイ検証"]);
    assert.deepEqual(names("wf-sequence.yml"), ["対象ファイル確認", "順序チェック"]);
    // wf-release の最初のジョブは、必須チェックと、わざと別の名前
    assert.deepEqual(names("wf-release.yml"), ["リリース対象確認", "リリース実行", "印だけ付ける"]);
    assert.deepEqual(names("wf-metasync.yml"), ["メタデータ同期"]);
});

test("npm の自動キャッシュは、鍵を明示する（LWC の部品のロックファイルを鍵にしない）", () => {
    for (const f of files) {
        for (const m of body(f).matchAll(/cache: npm\n\s+cache-dependency-path: (\S+)/g)) {
            assert.match(m[1] as string, /^(force-promote-check\/)?sf-tools\/package-lock\.json$/, f);
        }
        assert.equal(
            (body(f).match(/cache: npm/g) ?? []).length,
            (body(f).match(/cache-dependency-path:/g) ?? []).length,
            f,
        );
    }
});

test("リリースの印だけ付けるジョブは、組織へのログイン・リリースをしない", () => {
    const b = body("wf-release.yml");
    const mark = b.slice(b.indexOf("  mark-only:"));
    assert.match(mark, /release-mark/);
    assert.doesNotMatch(mark, /ci login|ci release-run|ci select-org/);
    assert.match(mark, /statuses: write/);
    // 印を付ける前に、一方通行の確認（R0〜R3）を行う（確かめずに印を与えない）
    assert.ok(
        mark.indexOf("ci promote-check --pr") > 0 &&
            mark.indexOf("ci promote-check --pr") < mark.indexOf("ci release-mark"),
    );
    assert.doesNotMatch(mark, /promote-check --pr "\$PR_NUMBER" --only/);
});

test("wf-release の check-branch は、版・ワークフローの変更の確認のため、PR を読む権限を持つ（sequence も同じ）", () => {
    for (const f of ["wf-release.yml", "wf-sequence.yml"]) {
        const b = body(f);
        const job = b.slice(b.indexOf("  check-branch:"), b.indexOf("\n\n", b.indexOf("  check-branch:")));
        assert.match(job, /pull-requests: read/, f);
        assert.match(job, /REPOSITORY:/, f);
        assert.match(job, /GH_TOKEN:/, f);
        assert.match(job, /PR_NUMBER:/, f);
    }
});

test("Node の版は、sft の engines（package.json）を満たす", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "package.json"), "utf8")) as {
        engines: { node: string };
    };
    const min = Number(/>=\s*(\d+)/.exec(pkg.engines.node)?.[1]);
    assert.ok(min >= 20, `engines.node を読めない: ${pkg.engines.node}`);
    for (const f of files) {
        const versions = [...body(f).matchAll(/node-version: '?(\d+)'?/g)].map((m) => Number(m[1]));
        assert.ok(versions.length >= 1, f);
        for (const v of versions) assert.ok(v >= min, `${f}: Node ${v} は、sft が要る ${min} 未満`);
    }
});

test("working-directory を持つステップは、そのフォルダの sf-tools に入れた sft を使う（固定した版が入っていないと止まるため）", () => {
    for (const f of files) {
        const b = body(f);
        // ステップごとに切る
        const steps = b.split(/\n {6}- /);
        for (const st of steps) {
            const wd = /working-directory: (\S+)/.exec(st)?.[1];
            if (wd === undefined) continue;
            assert.match(
                st,
                new RegExp(`SFT: node \\$\\{\\{ github\\.workspace \\}\\}/${wd}/sf-tools/node_modules/`),
                `${f}: ${wd} のステップが、外の sft を使っている`,
            );
            assert.match(b, new RegExp(`npm ci --prefix ${wd}/sf-tools`), `${f}: ${wd}/sf-tools に npm ci していない`);
        }
    }
});

test("npm ci は、インストールのスクリプトを動かさない（--ignore-scripts。PR が足した依存のコードを、ログイン済みの環境で動かさない）", () => {
    for (const f of files) {
        const runs = [...body(f).matchAll(/run: (npm ci .*)$/gm)].map((m) => m[1] as string);
        assert.ok(runs.length >= 1, f);
        for (const r of runs) assert.match(r, /--ignore-scripts/, `${f}: ${r}`);
    }
});

/** ジョブの本文（"  <job>:" から次のジョブまで） */
const job = (f: string, name: string): string => {
    const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z-]+:\\n|(?![\\s\\S]))`, "m").exec(body(f));
    assert.ok(m, `${f}: ジョブ ${name} がない`);
    return m[1] as string;
};
const at = (text: string, re: RegExp, what: string): number => {
    const i = text.search(re);
    assert.ok(i >= 0, `${what} がない`);
    return i;
};

test("wf-release: 一方通行の確認 → リリース → 印の順。マージした PR だけが動く", () => {
    const r = job("wf-release.yml", "release");
    assert.ok(at(r, /ci promote-check/, "promote-check") < at(r, /ci release-run/, "release-run"));
    assert.ok(at(r, /ci release-run/, "release-run") < at(r, /ci release-mark/, "release-mark"));
    assert.match(r, /if: github\.event\.pull_request\.merged == true/);
    assert.match(r, /statuses: write/);
    const m = job("wf-release.yml", "mark-only");
    assert.ok(at(m, /ci promote-check/, "promote-check") < at(m, /ci release-mark/, "release-mark"));
    assert.match(m, /ci promote-check --pr "\$PR_NUMBER" --tooling/, "マージ後は差分が空になるため、--tooling が要る");
    assert.match(m, /if: github\.event\.pull_request\.merged == true/);
});

test("wf-validate: validate-stack → validate-release。コメントと判定は、常に動く", () => {
    const b = body("wf-validate.yml");
    assert.ok(at(b, /ci validate-stack/, "validate-stack") < at(b, /ci validate-release/, "validate-release"));
    for (const s of ["validate-comment", "validate-gate"]) {
        const i = at(b, new RegExp(`ci ${s}`), s);
        const head = b.slice(Math.max(0, b.lastIndexOf("- name:", i)), i);
        assert.match(head, /if: always\(\)/, `${s} が常に動かない`);
    }
});

test("wf-release: リリースのジョブは、スキップの判定を見て、一方通行の確認を絞らず・止められる形で呼ぶ。印だけのジョブは、スキップのときだけ", () => {
    const r = job("wf-release.yml", "release");
    assert.match(r, /if: github\.event\.pull_request\.merged == true && needs\.check-branch\.outputs\.skip != 'true'/);
    const m = job("wf-release.yml", "mark-only");
    assert.match(
        m,
        /needs\.check-branch\.outputs\.skip == 'true' && needs\.check-branch\.outputs\.mark_only == 'true'/,
    );
    for (const [name, text] of [
        ["release", r],
        ["mark-only", m],
    ] as const) {
        const line = text.split("\n").find((l) => l.includes("ci promote-check")) ?? "";
        assert.doesNotMatch(line, /--only/, `${name}: promote-check を絞っている`);
        const i = text.indexOf(line);
        const step = text.slice(text.lastIndexOf("- name:", i), i);
        assert.doesNotMatch(step, /continue-on-error/, `${name}: promote-check の失敗を許している`);
    }
});

/** ステップ全体（"- name:" から、次の "- name:" またはジョブの終わりまで）。run の行が含まれるものを返す */
const stepOf = (jobText: string, runRe: RegExp): string => {
    const steps = jobText.split(/^ {6}- /m);
    const s = steps.find((x) => runRe.test(x));
    assert.ok(s, `ステップがない: ${runRe}`);
    return s;
};

test("wf-release: 確認・リリース・印のステップは、前の失敗で止まる（if・continue-on-error を持たない）", () => {
    for (const [j, res] of [
        ["release", [/ci promote-check/, /ci release-run/, /ci release-mark/]],
        ["mark-only", [/ci promote-check/, /ci release-mark/]],
    ] as const) {
        const text = job("wf-release.yml", j);
        for (const re of res) {
            const step = stepOf(text, re);
            assert.doesNotMatch(
                step,
                /continue-on-error|^\s+if:/m,
                `${j}: ${re} のステップが、前の失敗でも動く形になっている`,
            );
        }
    }
});

test("一方通行の安全の約束: 手動起動・pull_request_target・wf-propagate がない。印は PR の先端に付け、リリースは merge_commit_sha で行う", () => {
    for (const f of ["wf-release.yml", "wf-validate.yml", "wf-sequence.yml"]) {
        assert.doesNotMatch(body(f), /workflow_dispatch:/, `${f}: 手動の起動がある`);
    }
    for (const f of files)
        assert.doesNotMatch(body(f), /pull_request_target/, `${f}: pull_request_target を使っている`);
    assert.ok(!files.includes("wf-propagate.yml"), "wf-propagate.yml がある（下りの伝播はしない）");
    const rel = body("wf-release.yml");
    assert.match(rel, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
    assert.match(rel, /ref: \$\{\{ github\.event\.pull_request\.merge_commit_sha \}\}/);
    assert.match(rel, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
    assert.match(body("wf-validate.yml"), /statuses: read/);
});

test("wf-release: リリースの取得はマージのコミット・印は PR の先端。ジョブごとに確かめる", () => {
    for (const j of ["release", "mark-only"]) {
        const t = job("wf-release.yml", j);
        assert.match(t, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/, `${j}: HEAD_SHA`);
    }
    const r = job("wf-release.yml", "release");
    const checkout = stepOf(r, /ref: \$\{\{ github\.event\.pull_request\.merge_commit_sha \}\}/);
    assert.match(checkout, /fetch-depth: 0/);
});

test("wf-validate・wf-sequence: 対象がないときのスキップと、必要な権限", () => {
    for (const [f, j, perms] of [
        ["wf-validate.yml", "validate", ["actions: read", "statuses: read"]],
        ["wf-sequence.yml", "check-promotion-order", ["actions: read", "statuses: read", "pull-requests: write"]],
    ] as const) {
        const t = job(f, j);
        assert.match(t, /needs: check-branch/, f);
        assert.match(t, /if: needs\.check-branch\.outputs\.skip != 'true'/, f);
        for (const p of perms) assert.ok(t.includes(p), `${f}: ${p} がない`);
    }
});

test("wf-sequence: 判定のステップは、force-promote-check の中の sft を指す自分の SFT を持つ", () => {
    const t = job("wf-sequence.yml", "check-promotion-order");
    const steps = t.split(/^ {6}- /m).filter((x) => /\$SFT /.test(x));
    assert.ok(steps.length >= 1);
    for (const s of steps) assert.match(s, /SFT: node .*\/force-promote-check\/sf-tools\/node_modules\//);
});

test("wf-metasync: --full を付ける cron は、on.schedule に実在する", () => {
    const b = body("wf-metasync.yml");
    const crons = [...b.matchAll(/- cron: "([^"]+)"/g)].map((m) => m[1]);
    const used = /github\.event\.schedule == '([^']+)'/.exec(b)?.[1];
    assert.ok(used && crons.includes(used), `${used} が cron にない`);
});

test("接続先の組織: select-org の BASE_REF は PR のマージ先。リリースの別名は main→prod・staging→staging・ほか→develop。validate の別名は 2 か所で一致", () => {
    for (const f of files) {
        for (const s of body(f)
            .split(/^ {6}- /m)
            .filter((x) => /ci select-org/.test(x))) {
            if (f === "wf-metasync.yml") assert.match(s, /BASE_REF: main/);
            else
                assert.match(
                    s,
                    /BASE_REF: \$\{\{ github\.event\.pull_request\.base\.ref( \|\| github\.ref_name)? \}\}/,
                    f,
                );
        }
    }
    assert.match(
        body("wf-release.yml"),
        /ORG_ALIAS: \$\{\{ github\.event\.pull_request\.base\.ref == 'main' && 'prod' \|\| github\.event\.pull_request\.base\.ref == 'staging' && 'staging' \|\| 'develop' \}\}/,
    );
    const v = body("wf-validate.yml");
    assert.match(v, /ORG_ALIAS: ci-org/);
    assert.match(v, /SF_TARGET_ORG: ci-org/);
});

test("同時実行: リリースと印だけは、マージ先ごとに同じグループで、取り消さない。metasync も取り消さない", () => {
    const g =
        "group: release-\\$\\{\\{ github\\.event\\.pull_request\\.base\\.ref \\}\\}\\n\\s+cancel-in-progress: false";
    for (const j of ["release", "mark-only"]) assert.match(job("wf-release.yml", j), new RegExp(g), j);
    assert.match(body("wf-metasync.yml"), /group: metasync\n\s+cancel-in-progress: false/);
    for (const f of files) assert.doesNotMatch(body(f), /cancel-in-progress: true/, f);
});

test("権限: statuses: write は release と mark-only だけ。contents: write は metasync だけ", () => {
    for (const f of files) {
        const b = body(f);
        if (f !== "wf-metasync.yml") assert.doesNotMatch(b, /contents: write/, f);
        if (f !== "wf-release.yml") assert.doesNotMatch(b, /statuses: write/, f);
    }
    assert.doesNotMatch(job("wf-release.yml", "check-branch"), /statuses: write|contents: write/);
});

test("PR の先端の取得（force-promote-check）は、全履歴で取る", () => {
    for (const f of files) {
        for (const m of body(f).matchAll(
            /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}\n((?: {10}.*\n?)*)/g,
        )) {
            assert.match(m[1] as string, /path: force-promote-check/, f);
            assert.match(m[1] as string, /fetch-depth: 0/, f);
        }
    }
});

test("PR の先端の sft は、組織にログインする前に動かす（release のジョブ・validate のジョブ）", () => {
    for (const [f, mustRun] of [
        ["wf-validate.yml", /\$SFT ci validate-stack/],
        ["wf-release.yml", /\$SFT ci promote-check --pr/],
    ] as const) {
        const b = body(f);
        const login = b.indexOf("$SFT ci login");
        const tip = b.search(mustRun);
        assert.ok(login > 0 && tip > 0, `${f}: ログインか PR の先端の確認が見つからない`);
        assert.ok(tip < login, `${f}: PR の先端の sft が、組織のログインより後ろで動く`);
    }
});

test("起動条件: release は closed のみ・main/staging/develop のみ。validate は opened・synchronize・reopened・edited", () => {
    const rel = /(?:^|\n)on:\n([\s\S]*?)\n\S/.exec(body("wf-release.yml"))?.[1] ?? "";
    assert.match(rel, /types: \[closed\]/);
    const branches = [...(/branches:\n((?: {6}- .*\n?)+)/.exec(rel)?.[1] ?? "").matchAll(/- (\S+)/g)].map((m) =>
        m[1]?.replace(/['"]/g, ""),
    );
    assert.ok(
        branches.length >= 1 && branches.every((x) => ["main", "staging", "develop"].includes(x ?? "")),
        String(branches),
    );
    assert.match(body("wf-validate.yml"), /types: \[opened, synchronize, reopened, edited\]/);
});

test("複数行の run の検査が、空振りしていない（一致が 1 件以上ある）", () => {
    const n = files.reduce((a, f) => a + [...body(f).matchAll(/run: \|\n((?: {10}.*\n?)+)/g)].length, 0);
    assert.ok(n >= 1, "インデントが変わり、検査の対象が 0 件になった");
});

test("PR の検証は、マージ先の変更（edited）でも動く。edited をジョブの条件で絞らない（スキップは成功の扱いになるため）", () => {
    for (const f of ["wf-validate.yml", "wf-sequence.yml"]) {
        const b = body(f);
        assert.match(b, /^ +types: \[opened, synchronize, reopened, edited\]$/m, f);
        assert.doesNotMatch(b, /github\.event\.(action|changes)/, f);
    }
});
