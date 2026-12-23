// テスト用の偽物の道具の箱（doc/design/architecture.md 7.2）: コマンドの応答を決めて、画面・ファイル・呼び出しを集める
import type { RunOptions, RunResult, Toolbox } from "../../src/core/shared/toolbox.ts";

export type Call = { command: string; args: readonly string[]; options: RunOptions | undefined };

export function result(partial: Partial<RunResult> = {}): RunResult {
    const stdout = partial.stdout ?? "";
    const stderr = partial.stderr ?? "";
    return { code: 0, timedOut: false, aborted: false, output: stdout + stderr, ...partial, stdout, stderr };
}

/** origin だけを url に替えた箱（プロジェクトのクローンの外で動かしたときのため） */
export const withOrigin = (box: Toolbox, url: string): Toolbox => ({
    ...box,
    run: async (command, args, options) =>
        command === "git" && args.includes("get-url")
            ? result({ stdout: `${url}\n` })
            : box.run(command, args, options),
});

/** sf data query（組織の種類）の応答 */
export function orgInfo(kind: "developer" | "production"): RunResult {
    const OrganizationType = kind === "developer" ? "Developer Edition" : "Enterprise Edition";
    const records = [{ Id: "00D1", Name: "x", IsSandbox: false, OrganizationType, TrialExpirationDate: null }];
    return result({ stdout: JSON.stringify({ status: 0, result: { records } }) });
}

/** keys: 順に返す入力。なくなったら null（入力の終わり） */
export function fakeToolbox(
    respond: (call: Call) => RunResult = () => result(),
    keys: string[] = [],
    env: Record<string, string> = {},
) {
    const prompts: string[] = [];
    const calls: Call[] = [];
    const files = new Map<string, string>();
    const out: string[] = [];
    const err: string[] = [];
    const box: Toolbox = {
        env: (name) => env[name],
        run: async (command, args, options) => {
            const call = { command, args, options };
            calls.push(call);
            const response = respond(call);
            if (response.output !== "") options?.onChunk?.(response.output, "stdout");
            return response;
        },
        files: {
            readText: (path) => {
                const text = files.get(path);
                if (text === undefined) throw new Error(`ファイルがない: ${path}`);
                return text;
            },
            writeText: (path, text) => {
                files.set(path, text);
            },
            appendText: (path, text) => {
                files.set(path, (files.get(path) ?? "") + text);
            },
            exists: (path) => files.has(path),
            makeDir: () => {},
            removeFile: (path) => {
                files.delete(path);
            },
            isDir: (path) => [...files.keys()].some((k) => k.startsWith(`${path.replace(/\/$/, "")}/`)),
            walkFiles: (root) =>
                root === "."
                    ? [...files.keys()].sort()
                    : [...files.keys()]
                          .filter((k) => k.startsWith(`${root}/`))
                          .map((k) => k.slice(root.length + 1))
                          .sort(),
            listDir: (path) => {
                const prefix = `${path}/`;
                const names = new Set<string>();
                for (const key of files.keys())
                    if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split("/")[0] as string);
                return [...names];
            },
        },
        clock: { now: () => new Date(2026, 11, 1, 9, 5, 7), sleep: async () => {} },
        output: { out: (line) => out.push(line), err: (line) => err.push(line) },
        input: {
            readKey: async (prompt) => {
                prompts.push(prompt);
                return keys.shift() ?? null;
            },
            readChoice: async (prompt) => {
                prompts.push(prompt);
                return keys.shift() ?? null;
            },
            readLine: async (prompt) => {
                prompts.push(prompt);
                return keys.shift() ?? null;
            },
            // 秘密の入力も、同じ列から順に返す（"no-tty" を入れると、端末でないときを試せる）
            readSecret: async (prompt) => {
                prompts.push(prompt);
                return keys.shift() ?? null;
            },
        },
    };
    return { box, calls, files, out, err, prompts };
}
