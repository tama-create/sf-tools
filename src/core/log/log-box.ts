/**
 * コマンドの記録をログファイルに残す道具の箱（シェル版の sf-project.log・verify.log の移し先。doc/design/rebuild-design.md 5.3）。
 *   - 始めに空にする（実行ごとに新しく書く。シェル版の LOG_MODE=NEW と同じ）。毎日のコマンド（commandLogged）だけは、前回までの記録を残して追記する
 *     （大きくなったら、新しい側の約半分だけ残す）
 *   - 画面（標準エラー）に出した行を、時刻と段階を付けて書く。[INFO] などの段階の印がない行は INFO として書く。
 *     空の行と、罫線だけの行は書かない
 *   - 外のコマンドは、[CMD] の行（引数）と、[OUT] の行（出力）と、終了コードを書く（画面には出さない）
 *   - 伏せ字: maskSecrets に加えて、--client-id の値（コンシューマーキー）を伏せる。標準入力に渡した値（Token など）は書かない
 *   - ログが書けなくても、コマンドは止めない（ログは補助）
 *   - 毎日のコマンド（check・dryrun・deploy・release・push・pr）は commandLogged で、sf-tools/logs/<サブコマンド>.log に残す。
 *     書くのは、画面に出した行（標準出力・標準エラー）と、[CMD] の行と、終了コードだけ。外のコマンドの出力は書かない
 *     （画面に出さない応答には、接続の確認の中身など、形の分からない秘密がありうるため）
 *     失敗したとき（終了コードが 0・20 以外、または例外）は、最後に [ENV] の行（道具の版だけ）を足す（不具合の再現のため）
 *
 * @packageDocumentation
 */

import type { Command } from "../shared/command.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { fileLine, type LogLevel, prefixLines, stripTermCodes, timestamp } from "../shared/log-format.ts";
import { maskSecrets } from "../shared/mask.ts";
import type { Toolbox } from "../shared/toolbox.ts";

const LEVEL_RE = /^\s*\[(HEADER|INFO|SUCCESS|WARNING|ERROR|FATAL)\]\s?(.*)$/;
const RULE_RE = /^[\s─═━╔╗╚╝║|=-]*$/;
const SECRET_ARGS = new Set(["--client-id"]);

/** 引数の並びを、ログに書く 1 行にする（秘密を入れる引数の値は伏せる） */
export function commandText(command: string, args: readonly string[]): string {
    // content=<base64> は、ファイルの本文（gh api の PUT）。本文は、記録に残さない
    const shown = args.map((a, i) =>
        i > 0 && SECRET_ARGS.has(args[i - 1] as string)
            ? "***masked***"
            : a.startsWith("content=")
              ? "content=***masked***"
              : a,
    );
    return maskSecrets([command, ...shown].join(" "));
}

/** 画面の 1 行を、ログの 1 件にする（書かない行は null） */
export function logEntry(ts: string, line: string): string | null {
    const clean = stripTermCodes(line);
    if (RULE_RE.test(clean)) return null;
    const m = LEVEL_RE.exec(clean);
    const level = (m?.[1] ?? "INFO") as LogLevel;
    const text = maskSecrets(m ? (m[2] ?? "") : clean.trim());
    return fileLine(ts, level, level === "HEADER" ? text.trim() : text);
}

/**
 * 実行のたびに sf-tools/logs/<サブコマンド>.log を書くコマンドにする。sf-tools/ のない場所と、pr --status（裏の判定）では書かない。
 * versions は、失敗したときに記録する、道具の版の 1 行（io/tool-versions.ts）
 */
export function commandLogged(command: Command, versions?: (box: Toolbox) => Promise<string>): Command {
    return {
        ...command,
        run: async (args, box) => {
            if (!box.files.isDir("sf-tools") || args.includes("--status")) return command.run(args, box);
            const file = `sf-tools/logs/${command.name}.log`;
            const logged = fileLoggedBox(box, file, `sft ${command.name}`, { screenOnly: true, keep: true });
            const writeVersions = async () => {
                if (!versions) return;
                // 版の確認にも、記録の書き込みにも失敗しうる。もとの結果は変えない
                try {
                    box.files.appendText(
                        file,
                        `[${timestamp(box.clock.now())}] [ENV] ${maskSecrets(await versions(box))}\n`,
                    );
                } catch {
                    // 記録は補助
                }
            };
            let code: number;
            try {
                code = await command.run(args, logged);
            } catch (e) {
                await writeVersions();
                throw e;
            }
            if (code !== 0 && code !== EXIT.needAnswer) await writeVersions();
            return code;
        },
    };
}

/** ログが、これ（文字数）を超えたら、新しい側の半分だけ残す */
const KEEP_MAX = 200_000;

/** 前回までの記録（keep のとき）。大きければ、新しい側の半分を、行の区切りから残す */
function previousLog(box: Toolbox, file: string): string {
    if (!box.files.exists(file)) return "";
    const text = box.files.readText(file);
    if (text.length <= KEEP_MAX) return text;
    const tail = text.slice(text.length - KEEP_MAX / 2);
    const cut = tail.indexOf("\n");
    return cut < 0 ? "" : tail.slice(cut + 1);
}

/** screenOnly: 標準出力の行も書き、外のコマンドの出力は書かない。keep: 始めに空にせず、前回までの記録に追記する */
export function fileLoggedBox(
    box: Toolbox,
    file: string,
    name: string,
    options: { screenOnly?: boolean; keep?: boolean } = {},
): Toolbox {
    let ok = true;
    const write = (text: string) => {
        if (!ok || text === "") return;
        try {
            box.files.appendText(file, text);
        } catch {
            ok = false; // 書けなくなったら、以後は書かない
        }
    };
    try {
        const folder = file.replace(/[^\\/]*$/, "");
        if (folder !== "") box.files.makeDir(folder);
        box.files.writeText(file, options.keep ? previousLog(box, file) : "");
    } catch {
        ok = false;
    }
    const now = () => timestamp(box.clock.now());
    write(`[${now()}] [INFO] ${name} を開始しました\n`);
    const record = (line: string) => {
        const ts = now();
        for (const l of line.split("\n")) write(logEntry(ts, l) ?? "");
    };
    return {
        ...box,
        output: {
            out: (line) => {
                box.output.out(line);
                if (options.screenOnly) record(line);
            },
            err: (line) => {
                box.output.err(line);
                record(line);
            },
        },
        run: async (command, args, runOptions) => {
            write(fileLine(now(), "CMD", `[${name}] ${commandText(command, args)}`));
            try {
                const r = await box.run(command, args, runOptions);
                const ts = now();
                // 出力に含まれうる、秘密を入れる引数の値（コンシューマーキー）も伏せる。Actions のログ全体（gh run view --log）は、大きいので記録しない
                const secrets = args.filter(
                    (_, i) => i > 0 && SECRET_ARGS.has(args[i - 1] as string) && (args[i] as string) !== "",
                );
                const quiet = args.includes("--log") || args.includes("--log-failed");
                let text = maskSecrets(stripTermCodes(r.output));
                for (const s of secrets) text = text.split(s).join("***masked***");
                if (!options.screenOnly)
                    write(
                        quiet
                            ? `[${ts}] [OUT] （Actions のログ全体は、記録しません）\n`
                            : prefixLines(`[${ts}] [OUT] `, text),
                    );
                if (r.code !== 0)
                    write(
                        `[${ts}] [OUT] （終了コード ${r.code}${r.timedOut ? "・時間切れ" : ""}${r.aborted ? "・中断" : ""}）\n`,
                    );
                return r;
            } catch (e) {
                write(
                    fileLine(
                        now(),
                        "ERROR",
                        maskSecrets(`起動できませんでした: ${e instanceof Error ? e.message : String(e)}`),
                    ),
                );
                throw e;
            }
        },
    };
}
