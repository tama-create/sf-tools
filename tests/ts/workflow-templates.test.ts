// templates/.github/workflows/（force-* に置くワークフローの雛形）の静的な検査。
// 実際に動かせるのは、sft が npm に公開されたあと（force-test-ts）。それまでの間、書き間違いを、ここで防ぐ
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { requiredStatusCheckNames } from "../../src/core/shared/branches.ts";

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

test("古い道具（SF-TOOLS の clone・sf-*.sh・SF_TOOLS_BRANCH）を使わない", () => {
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
        // ジョブ全体の定義（2 字下げ）のほか、PR の先端の SF-TOOLS を使うステップが、自分の env に持つ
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

test("必須チェックのジョブ名を変えない（Ruleset が、名前で照合する）。ジョブは 1 本に 1 つ（料金はジョブごとに 1 分単位）", () => {
    const names = (f: string) => [...body(f).matchAll(/^ {4}name: (.+)$/gm)].map((m) => m[1]);
    assert.deepEqual(names("wf-validate.yml"), ["デプロイ検証"]);
    assert.deepEqual(names("wf-sequence.yml"), ["順序チェック"]);
    // wf-release は、必須チェックと、重ならない名前
    assert.deepEqual(names("wf-release.yml"), ["リリース実行"]);
    assert.deepEqual(names("wf-metasync.yml"), ["メタデータ同期"]);
    assert.deepEqual([...names("wf-validate.yml"), ...names("wf-sequence.yml")], requiredStatusCheckNames());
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

test("working-directory を持つステップは、そのフォルダの SF-TOOLS に入れた sft を使う（固定した版が入っていないと止まるため）", () => {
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

/** ジョブの手順の一覧（"- " ごと） */
const stepsOf = (jobText: string): string[] => jobText.split(/^ {6}- /m).slice(1);
/** 手順の if:（なければ空） */
const ifOf = (step: string): string => /^ {8}if: (.+)$/m.exec(step)?.[1] ?? "";
const SKIP = "steps.check.outputs.skip != 'true'";
const ALWAYS = "always() && steps.check.outputs.skip == 'false'";
const MARK = "steps.check.outputs.skip == 'true' && steps.check.outputs.mark_only == 'true'";
const EITHER = "steps.check.outputs.skip != 'true' || steps.check.outputs.mark_only == 'true'";

/** 判定の手順より後ろ */
const afterCheck = (f: string, j: string): string[] => {
    const steps = stepsOf(job(f, j));
    const i = steps.findIndex((s) => /^ {8}id: check$/m.test(s));
    assert.ok(i >= 0, `${f}: 判定の手順がない`);
    return steps.slice(i + 1);
};

test("判定のあとの手順は、すべて条件つき（対象がないのに、組織にログインしたり、書き込んだりしない）", () => {
    for (const [f, j] of [
        ["wf-validate.yml", "validate"],
        ["wf-sequence.yml", "check-promotion-order"],
    ] as const)
        for (const s of afterCheck(f, j)) {
            const c = ifOf(s);
            assert.ok(c === SKIP || c === ALWAYS || c.startsWith(`${ALWAYS} && (`), `${f}: ${s.split("\n")[0]}: ${c}`);
        }
    for (const s of afterCheck("wf-release.yml", "release")) {
        const c = ifOf(s);
        assert.ok([SKIP, ALWAYS, MARK, EITHER].includes(c), `${s.split("\n")[0]}: ${c}`);
        if (/ci (select-org|login|release-run)|salesforce\/cli/.test(s)) assert.equal(c, SKIP, s.split("\n")[0]);
        if (c === MARK || c === EITHER) assert.doesNotMatch(s, /secrets\./, "印だけの手順は、秘密を受け取らない");
    }
});

test("wf-release: 一方通行の確認 → リリース → 印の順。マージした PR だけが動く。印だけのときも、確認してから付ける", () => {
    const r = job("wf-release.yml", "release");
    assert.match(r, /^ {4}if: github\.event\.pull_request\.merged == true$/m);
    assert.match(r, /statuses: write/);
    const steps = stepsOf(r);
    for (const [cond, order] of [
        [SKIP, [/ci promote-check/, /ci release-run/, /ci release-mark/]],
        [MARK, [/ci promote-check --pr "\$PR_NUMBER" --tooling/, /ci release-mark/]],
    ] as const) {
        let last = -1;
        for (const re of order) {
            const i = steps.findIndex((s) => ifOf(s) === cond && re.test(s));
            assert.ok(i > last, `${cond}: ${re} がないか、順番が違う`);
            last = i;
            // 前の失敗で止まる（if に always()・failure() がなく、continue-on-error もない）
            assert.doesNotMatch(steps[i] ?? "", /continue-on-error|always\(\)|failure\(\)/, String(re));
        }
    }
    for (const s of steps.filter((x) => /ci promote-check/.test(x))) assert.doesNotMatch(s, /--only/);
    const mark = steps.filter((s) => ifOf(s) === MARK).join("");
    assert.match(mark, /MARK_ONLY: 'true'/);
    assert.doesNotMatch(mark, /ci login|ci release-run|ci select-org/);
});

test("wf-validate: validate-stack → validate-release。コメントと判定は、失敗したあとも動く", () => {
    const b = body("wf-validate.yml");
    assert.ok(at(b, /ci validate-stack/, "validate-stack") < at(b, /ci validate-release/, "validate-release"));
    for (const s of ["validate-comment", "validate-gate"]) {
        const step = stepsOf(job("wf-validate.yml", "validate")).find((x) => x.includes(`ci ${s}`)) ?? "";
        assert.equal(ifOf(step), ALWAYS, `${s} が常に動かない`);
    }
});

/** ステップ全体（"- name:" から、次の "- name:" またはジョブの終わりまで）。run の行が含まれるものを返す */
const stepOf = (jobText: string, runRe: RegExp): string => {
    const steps = jobText.split(/^ {6}- /m);
    const s = steps.find((x) => runRe.test(x));
    assert.ok(s, `ステップがない: ${runRe}`);
    return s;
};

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

test("wf-release: リリースの取得はマージのコミット・印は PR の先端（印だけのときも）", () => {
    const r = job("wf-release.yml", "release");
    assert.equal(r.match(/HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/g)?.length, 2);
    const checkout = stepOf(r, /ref: \$\{\{ github\.event\.pull_request\.merge_commit_sha \}\}/);
    assert.match(checkout, /fetch-depth: 0/);
});

test("wf-validate・wf-sequence・wf-release: 判定に要る値と、必要な権限", () => {
    for (const [f, j, perms] of [
        ["wf-validate.yml", "validate", ["actions: read", "statuses: read", "pull-requests: write"]],
        ["wf-sequence.yml", "check-promotion-order", ["actions: read", "statuses: read", "pull-requests: write"]],
        ["wf-release.yml", "release", ["actions: read", "statuses: write", "pull-requests: read"]],
    ] as const) {
        const t = job(f, j);
        for (const p of perms) assert.ok(t.includes(p), `${f}: ${p} がない`);
        const check = stepOf(t, /^ {8}id: check$/m);
        assert.match(check, /HEAD_REF:/, f);
        // 版・ワークフローの変更の確認には、PR を読むための値が要る（validate は使わない）
        if (f !== "wf-validate.yml")
            for (const v of ["REPOSITORY:", "GH_TOKEN:", "PR_NUMBER:"]) assert.ok(check.includes(v), `${f}: ${v}`);
    }
});

test("wf-sequence: 判定の手順より後ろは、force-promote-check の中の sft を指す自分の SFT を持つ", () => {
    const steps = afterCheck("wf-sequence.yml", "check-promotion-order").filter((x) => /\$SFT /.test(x));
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
    assert.match(job("wf-release.yml", "release"), new RegExp(g));
    assert.match(body("wf-metasync.yml"), /group: metasync\n\s+cancel-in-progress: false/);
    for (const f of files) assert.doesNotMatch(body(f), /cancel-in-progress: true/, f);
});

test("権限: statuses: write は wf-release だけ。contents: write は metasync だけ", () => {
    for (const f of files) {
        const b = body(f);
        if (f !== "wf-metasync.yml") assert.doesNotMatch(b, /contents: write/, f);
        if (f !== "wf-release.yml") assert.doesNotMatch(b, /statuses: write/, f);
    }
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
