/**
 * リポジトリの検証（sft project verify）の部品: GitHub での PR・ワークフローの実行の待ちと読み取り・API でのブランチとファイルの操作・Hello World の Apex の本文。
 * どのリポジトリを操作してよいかの安全ガードは、呼ぶ側が行う。gh の失敗は、戻り値（null・false・空）で返す（例外にしない）。
 * 環境変数（任意）:
 *   VERIFY_GH_TIMEOUT（gh 1 回の上限の秒。120）・VERIFY_POLL_SEC（間隔の秒。5）・VERIFY_WF_TIMEOUT（完了を待つ上限の秒。1200）・
 *   VERIFY_RUN_FIND_TRIES（起動を待つ回数。24）・VERIFY_CONCLUSION_TRIES（結果の読み直しの回数。6）・VERIFY_LOG_TRIES（ログの読み直し。12）・
 *   VERIFY_DISPATCH_TRIES（手動起動・その実行の検索の回数。12）。E2E_ の名前（DISPATCH 以外）も読む
 *
 * @packageDocumentation
 */
import type { Toolbox } from "../shared/toolbox.ts";

/** 検証に使う Hello World の Apex クラスの名前 */
export const VERIFY_APEX_HELLO = "SfToolsE2eHello";
/** 検証に使う Hello World のテストクラスの名前 */
export const VERIFY_APEX_HELLO_TEST = "SfToolsE2eHelloTest";

/** 検証に使うもの（Hello World・パターン別のサンプル）。段階: stage1 / stage2 / all */
export type VerifySet = {
    /** 確認でログに出ていることを見る名前 */
    marker: string;
    paths: (stage: "stage1" | "stage2" | "all") => string[];
    content: (path: string) => string | null;
    deployTarget: () => string;
    removeTarget: (stage: "stage1" | "stage2") => string;
};

/** UTF-8 の文字列を base64 に（改行なし） */
export function base64(text: string): string {
    let bin = "";
    for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
    return btoa(bin);
}

const lines = (...l: string[]) => `${l.join("\n")}\n`;
const CLASSES = "force-app/main/default/classes";

/** Apex クラスのメタデータ（.cls-meta.xml）の本文 */
export const APEX_META = lines(
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">',
    "    <apiVersion>64.0</apiVersion>",
    "    <status>Active</status>",
    "</ApexClass>",
);
/** 何も指定しないデプロイ対象ファイル（[files]・[members] だけ）の本文 */
export const EMPTY_TARGET = lines("[files]", "", "[members]");

/** Hello World（SfToolsE2eHello と、そのテストクラス） */
export const HELLO_SET: VerifySet = {
    marker: VERIFY_APEX_HELLO,
    paths: () => [
        `${CLASSES}/${VERIFY_APEX_HELLO}.cls`,
        `${CLASSES}/${VERIFY_APEX_HELLO}.cls-meta.xml`,
        `${CLASSES}/${VERIFY_APEX_HELLO_TEST}.cls`,
        `${CLASSES}/${VERIFY_APEX_HELLO_TEST}.cls-meta.xml`,
    ],
    content: (path) => {
        if (path.endsWith(`/${VERIFY_APEX_HELLO_TEST}.cls`))
            return lines(
                "@isTest",
                `private class ${VERIFY_APEX_HELLO_TEST} {`,
                "    @isTest",
                "    static void helloReturnsGreeting() {",
                `        System.assertEquals('Hello, World!', ${VERIFY_APEX_HELLO}.hello());`,
                "    }",
                "}",
            );
        if (path.endsWith(`/${VERIFY_APEX_HELLO}.cls`))
            return lines(
                `public with sharing class ${VERIFY_APEX_HELLO} {`,
                "    public static String hello() {",
                "        return 'Hello, World!';",
                "    }",
                "}",
            );
        if (path.endsWith(".cls-meta.xml")) return APEX_META;
        return null;
    },
    deployTarget: () =>
        lines(
            "[files]",
            `${CLASSES}/${VERIFY_APEX_HELLO}.cls`,
            `${CLASSES}/${VERIFY_APEX_HELLO_TEST}.cls`,
            "",
            "[members]",
        ),
    removeTarget: () =>
        lines("[files]", "", "[members]", `ApexClass:${VERIFY_APEX_HELLO_TEST}`, `ApexClass:${VERIFY_APEX_HELLO}`),
};

/** 間隔・回数などの設定 */
export type VerifyTiming = {
    ghTimeoutMs: number;
    pollMs: number;
    wfTimeoutMs: number;
    findTries: number;
    conclusionTries: number;
    logTries: number;
    dispatchTries: number;
};

/** 待ちの上限・間隔・やり直しの回数を、環境変数から読む（なければ既定値） */
export function verifyTiming(box: Toolbox): VerifyTiming {
    const num = (names: string[], def: number, min = 0) => {
        for (const n of names) {
            const v = box.env(n) ?? "";
            if (/^[0-9]+$/.test(v) && Number(v) >= min) return Number(v);
        }
        return def;
    };
    return {
        ghTimeoutMs: num(["VERIFY_GH_TIMEOUT", "E2E_GH_TIMEOUT"], 120, 1) * 1000,
        pollMs: num(["VERIFY_POLL_SEC", "E2E_POLL_SEC"], 5) * 1000,
        wfTimeoutMs: num(["VERIFY_WF_TIMEOUT", "E2E_WF_TIMEOUT"], 1200) * 1000,
        findTries: num(["VERIFY_RUN_FIND_TRIES", "E2E_RUN_FIND_TRIES"], 24, 1),
        conclusionTries: num(["VERIFY_CONCLUSION_TRIES", "E2E_CONCLUSION_TRIES"], 6, 1),
        logTries: num(["VERIFY_LOG_TRIES", "E2E_LOG_TRIES"], 12, 1),
        dispatchTries: num(["VERIFY_DISPATCH_TRIES"], 12, 1),
    };
}

/** gh を、時間の上限つきで動かす。動かせない・時間切れは null */
export type Gh = (args: string[], input?: string) => Promise<{ code: number; stdout: string } | null>;

/** 検証のための gh の操作（PR・ワークフローの実行の待ちと読み取り・API でのブランチとファイルの操作）。失敗は戻り値で返す */
export class VerifyGh {
    readonly box: Toolbox;
    readonly repo: string;
    readonly t: VerifyTiming;
    constructor(box: Toolbox, repo: string, timing: VerifyTiming = verifyTiming(box)) {
        this.box = box;
        this.repo = repo;
        this.t = timing;
    }

    /** gh を動かし、成功なら標準出力（末尾の改行・CR を除く）。失敗は null */
    async gh(args: string[], input?: string): Promise<string | null> {
        const r = await this.box
            .run("gh", args, { timeoutMs: this.t.ghTimeoutMs, ...(input !== undefined ? { input } : {}) })
            .catch(() => null);
        if (r === null || r.code !== 0) return null;
        return r.stdout.replace(/\r/g, "").replace(/\n+$/, "");
    }

    private sleep(): Promise<void> {
        return this.box.clock.sleep(this.t.pollMs);
    }

    // ---- PR ----

    /** PR を作り、番号を返す（出力の URL の末尾の数字）。失敗・番号が取れなければ null */
    async prCreate(head: string, title: string, body: string, base: string): Promise<string | null> {
        const out = await this.gh([
            "pr",
            "create",
            "-R",
            this.repo,
            "--base",
            base,
            "--head",
            head,
            "--title",
            title,
            "--body",
            body,
        ]);
        const m = out === null ? null : /([0-9]+)\s*$/.exec(out);
        return m ? (m[1] as string) : null;
    }
    /** PR の先端のコミット。読めなければ null */
    async prHead(n: string): Promise<string | null> {
        const sha = await this.gh(["pr", "view", n, "-R", this.repo, "--json", "headRefOid", "--jq", ".headRefOid"]);
        return sha !== null && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
    }
    /** 検証したコミット（head）が先端のままのときだけ、マージする */
    async prMerge(n: string, head: string): Promise<boolean> {
        return (await this.gh(["pr", "merge", n, "-R", this.repo, "--merge", "--match-head-commit", head])) !== null;
    }
    async prClose(n: string): Promise<boolean> {
        return (await this.gh(["pr", "close", n, "-R", this.repo])) !== null;
    }

    // ---- ワークフローの実行 ----

    private async latest(wf: string, branch: string | null, event: string, commit?: string): Promise<number | null> {
        const args = ["run", "list", "-R", this.repo, "--workflow", wf];
        if (branch !== null) args.push("--branch", branch);
        if (commit !== undefined) args.push("--commit", commit);
        args.push("--event", event, "--limit", "1", "--json", "databaseId", "--jq", ".[0].databaseId // 0");
        // gh の一時的な失敗を「実行がない（0）」と取り違えると、基準の ID が 0 になり、前の実行を今回の実行と誤る。数回やり直す
        for (let i = 0; i < 3; i++) {
            const out = await this.gh(args);
            if (out !== null && /^[0-9]+$/.test(out)) return Number(out);
        }
        return null; // 読めないときは、判断できない（0 にしない）
    }

    /** PR のイベントで起動した、最新の実行の ID（なければ 0・読めなければ null）。同じブランチの前の実行と取り違えないための基準 */
    latestPrRun(wf: string, branch: string): Promise<number | null> {
        return this.latest(wf, branch, "pull_request");
    }

    /** PR のイベントで起動し、ジョブが動いた（skipped でない）最新の実行の ID。マージせずに閉じた PR の実行を、リリースと取り違えないため（なければ 0・読めなければ null） */
    async latestRanPrRun(wf: string, branch: string): Promise<number | null> {
        const out = await this.gh([
            "run",
            "list",
            "-R",
            this.repo,
            "--workflow",
            wf,
            "--branch",
            branch,
            "--event",
            "pull_request",
            "--limit",
            "20",
            "--json",
            "databaseId,conclusion",
            "--jq",
            '[.[] | select(.conclusion != "skipped")][0].databaseId // 0',
        ]);
        return out !== null && /^[0-9]+$/.test(out) ? Number(out) : null;
    }

    private async status(id: number, field: "status" | "conclusion" | "attempt"): Promise<string> {
        return (
            (await this.gh(["run", "view", String(id), "-R", this.repo, "--json", field, "--jq", `.${field}`])) ?? ""
        );
    }

    /** 実行の完了を待つ（上限 VERIFY_WF_TIMEOUT）。完了 = true */
    async waitRun(id: number): Promise<boolean> {
        const step = Math.max(this.t.pollMs, 1000);
        for (let waited = 0; waited < this.t.wfTimeoutMs; waited += step) {
            if ((await this.status(id, "status")) === "completed") return true;
            await this.sleep();
        }
        return false;
    }

    /** PR のイベントで起動した実行（after より新しく、head を指定すれば PR の先端がそのコミットのもの）の完了を待ち、その ID。見つからない・完了しなければ null */
    async waitPrRun(wf: string, branch: string, after: number | null, head?: string): Promise<number | null> {
        if (after === null) return null; // 基準が読めなかった
        let id = 0;
        for (let i = 1; i <= this.t.findTries; i++) {
            const n = await this.latest(wf, branch, "pull_request", head);
            if (n !== null && n > after) {
                id = n;
                break;
            }
            await this.sleep();
        }
        if (id === 0) return null;
        return (await this.waitRun(id)) ? id : null;
    }

    /** 実行の結果（success / failure など）。空のときだけ読み直す */
    async conclusion(id: number): Promise<string> {
        let out = "";
        for (let i = 1; i <= this.t.conclusionTries; i++) {
            out = await this.status(id, "conclusion");
            if (out !== "") break;
            if (i < this.t.conclusionTries) await this.sleep();
        }
        return out;
    }

    /** 失敗した実行が、始まってもいないか（GitHub Actions の無料枠の使い切り・支払いの問題。ジョブの注記で分かる。ログは出ない） */
    async notStarted(id: number): Promise<boolean> {
        const out = await this.gh(["run", "view", String(id), "-R", this.repo]);
        return out?.includes("The job was not started because") ?? false;
    }

    /** 実行の中のステップの結果（同じ名前が複数あれば最初のもの）。見つからなければ空。tries を省くと VERIFY_CONCLUSION_TRIES 回 */
    async stepConclusion(id: number, step: string, tries = this.t.conclusionTries): Promise<string> {
        let out = "";
        for (let i = 1; i <= tries; i++) {
            const r = await this.gh([
                "run",
                "view",
                String(id),
                "-R",
                this.repo,
                "--json",
                "jobs",
                "--jq",
                `.jobs[].steps[] | select(.name==${JSON.stringify(step)}) | .conclusion`,
            ]);
            out = (r ?? "").split("\n")[0] ?? "";
            if (out !== "") break;
            if (i < tries) await this.sleep();
        }
        return out;
    }

    /** 失敗したジョブだけを 1 回再実行し、完了（試行番号が増えて完了）を待つ。待てたら true */
    async rerunAndWait(id: number): Promise<boolean> {
        const a0 = await this.status(id, "attempt");
        if (!/^[0-9]+$/.test(a0)) return false;
        if ((await this.gh(["run", "rerun", String(id), "-R", this.repo, "--failed"])) === null) return false;
        const step = Math.max(this.t.pollMs, 1000);
        for (let waited = 0; waited < this.t.wfTimeoutMs; waited += step) {
            const a = await this.status(id, "attempt");
            if (/^[0-9]+$/.test(a) && Number(a) > Number(a0) && (await this.status(id, "status")) === "completed")
                return true;
            await this.sleep();
        }
        return false;
    }

    /** ワークフローを手動で起動し、起動した実行の ID（完了は待たない）。起動できない・見つからなければ null */
    async dispatch(wf: string, ref: string): Promise<number | null> {
        const before = await this.latest(wf, null, "workflow_dispatch");
        if (before === null) return null;
        let ok = false;
        for (let i = 1; i <= this.t.dispatchTries; i++) {
            if ((await this.gh(["workflow", "run", wf, "-R", this.repo, "--ref", ref])) !== null) {
                ok = true;
                break;
            }
            await this.sleep();
        }
        if (!ok) return null;
        for (let i = 1; i <= this.t.dispatchTries; i++) {
            const id = await this.latest(wf, null, "workflow_dispatch");
            if (id !== null && id > before) return id;
            await this.sleep();
        }
        return null;
    }

    /** 実行のログに、文字列が含まれるか（完了の直後は、ログ全体がまだ返らないことがあるため、読み直す）。ログは画面に出さない */
    async logHas(id: number, text: string): Promise<boolean> {
        for (let i = 1; i <= this.t.logTries; i++) {
            const out = await this.gh(["run", "view", String(id), "-R", this.repo, "--log"]);
            if (out?.includes(text)) return true;
            if (i < this.t.logTries) await this.sleep();
        }
        return false;
    }

    /** 失敗したステップのログ（末尾 n 行） */
    async failedLogTail(id: number, n: number): Promise<string[]> {
        const out = await this.gh(["run", "view", String(id), "-R", this.repo, "--log-failed"]);
        return (out ?? "").split("\n").slice(-n);
    }

    /** ログ全体（Slack の応答を読む） */
    log(id: number): Promise<string | null> {
        return this.gh(["run", "view", String(id), "-R", this.repo, "--log"]);
    }

    // ---- API（ブランチ・ファイル） ----

    branchSha(branch: string): Promise<string | null> {
        return this.gh(["api", `repos/${this.repo}/git/ref/heads/${branch}`, "--jq", ".object.sha"]);
    }
    async branchCreate(branch: string, sha: string): Promise<boolean> {
        return (
            (await this.gh([
                "api",
                "-X",
                "POST",
                `repos/${this.repo}/git/refs`,
                "-f",
                `ref=refs/heads/${branch}`,
                "-f",
                `sha=${sha}`,
            ])) !== null
        );
    }
    async branchDelete(branch: string): Promise<boolean> {
        return (await this.gh(["api", "-X", "DELETE", `repos/${this.repo}/git/refs/heads/${branch}`])) !== null;
    }
    /** そのブランチを head とする、開いている PR があるか。確かめられなければ、ある（安全側） */
    async branchHasOpenPr(branch: string): Promise<boolean> {
        const n = await this.gh([
            "pr",
            "list",
            "-R",
            this.repo,
            "--head",
            branch,
            "--state",
            "open",
            "--json",
            "number",
            "--jq",
            "length",
        ]);
        return n !== "0";
    }
    /** ブランチの名前の一覧。取れなければ null */
    async branches(): Promise<string[] | null> {
        const out = await this.gh(["api", `repos/${this.repo}/branches`, "--paginate", "--jq", ".[].name"]);
        return out === null ? null : out.split("\n").filter(Boolean);
    }
    /** Variable の値（なければ空） */
    async variable(name: string): Promise<string> {
        return (await this.gh(["variable", "get", name, "-R", this.repo])) ?? "";
    }

    /** contents API のパス（% と空白を符号にする） */
    static urlPath(path: string): string {
        return path.replace(/%/g, "%25").replace(/ /g, "%20");
    }
    /** ファイルの SHA（ブランチ上）。なければ null */
    async fileSha(branch: string, path: string): Promise<string | null> {
        // gh の一時的な失敗を「ファイルなし」と取り違えないよう、失敗は数回やり直す（404 も失敗なので、なければ数回の後に null）
        for (let i = 0; i < 3; i++) {
            const s = await this.gh([
                "api",
                `repos/${this.repo}/contents/${VerifyGh.urlPath(path)}?ref=${branch}`,
                "--jq",
                ".sha",
            ]);
            if (s !== null) return s === "" ? null : s;
        }
        return null;
    }
    /** ファイルの中身（ブランチ上）。なければ null */
    fileText(branch: string, path: string): Promise<string | null> {
        return this.gh([
            "api",
            `repos/${this.repo}/contents/${VerifyGh.urlPath(path)}?ref=${branch}`,
            "--jq",
            ".content | @base64d",
        ]);
    }
    /** ファイルを追加・更新する（あれば SHA を付けて更新）。本文の base64 は、画面・ログに出さない */
    async filePut(branch: string, path: string, text: string, message: string): Promise<boolean> {
        const sha = await this.fileSha(branch, path);
        const args = [
            "api",
            "-X",
            "PUT",
            `repos/${this.repo}/contents/${VerifyGh.urlPath(path)}`,
            "-f",
            `message=${message}`,
        ];
        args.push("-f", `content=${base64(text)}`, "-f", `branch=${branch}`);
        if (sha !== null) args.push("-f", `sha=${sha}`);
        return (await this.gh(args)) !== null;
    }
    /**
     * ファイルが、ブランチにあるか。あれば "present"・404（なし）なら "absent"・通信の失敗など、判断できないときは "unknown"。
     * 「なし」と「判断できない」を分ける（失敗を「なし」と取り違えて、あるものを消したり、消せていないものを消したことにしないため）
     */
    async fileProbe(branch: string, path: string): Promise<"present" | "absent" | "unknown"> {
        for (let i = 0; i < 3; i++) {
            const r = await this.box
                .run(
                    "gh",
                    ["api", `repos/${this.repo}/contents/${VerifyGh.urlPath(path)}?ref=${branch}`, "--jq", ".sha"],
                    {
                        timeoutMs: this.t.ghTimeoutMs,
                    },
                )
                .catch(() => null);
            if (r === null) continue;
            if (r.code === 0) return r.stdout.trim() === "" ? "unknown" : "present";
            if (/HTTP 404|Not Found/i.test(`${r.stdout} ${r.stderr}`)) return "absent";
        }
        return "unknown";
    }
    /** ファイルを削除する。もとからない（404）なら、何もせず成功。あるかどうか判断できないときは、失敗 */
    async fileDelete(branch: string, path: string, message: string): Promise<boolean> {
        const state = await this.fileProbe(branch, path);
        if (state === "absent") return true;
        if (state === "unknown") return false;
        const sha = await this.fileSha(branch, path);
        if (sha === null) return false;
        const args = [
            "api",
            "-X",
            "DELETE",
            `repos/${this.repo}/contents/${VerifyGh.urlPath(path)}`,
            "-f",
            `message=${message}`,
        ];
        args.push("-f", `sha=${sha}`, "-f", `branch=${branch}`);
        return (await this.gh(args)) !== null;
    }
}
