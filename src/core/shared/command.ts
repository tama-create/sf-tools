/**
 * サブコマンドの定義の形と、--help の文を作る関数（doc/design/architecture.md 3.1・3.3）。
 * 定義は 1 つの表にまとめ、--help・ランチャーのメニュー・文書のコマンド一覧を、そこから作る。
 * core は Node 専用の機能を使わない（3.4）
 *
 * @packageDocumentation
 */
import type { Toolbox } from "./toolbox.ts";

/** 使い手（3.2） */
export type User = "human" | "ai" | "actions";

/** コマンドのオプション 1 つの定義（名前の形・説明など）。--help と文書が、ここから作られる */
export type Option = {
    /** 例: "--check" */
    flag: string;
    summary: string;
};

/** コマンド固有の終了コードの説明（コードと要約） */
export type ExitCodeNote = {
    code: number;
    summary: string;
};

/** サブコマンド 1 つの定義（名前・説明・オプション・終了コード・ランチャーの項目など）。サブコマンドの表の 1 行 */
export type Command = {
    /** sft のあとに打つ名前 */
    name: string;
    /** --help に出す 1 行の説明 */
    summary: string;
    options: readonly Option[];
    users: readonly User[];
    /** 共通の 0・1・20・130 のほかに、意味のあるコード */
    exitCodes: readonly ExitCodeNote[];
    /**
     * 読み取りだけ（組織・Git・ファイルを何も変えず、確認も取らない）か。
     * true のものだけが、VS Code の拡張機能が「開いたとき・表示の更新」で呼んでよい（設計: doc/design/architecture.md 6.5）
     */
    readOnly?: boolean;
    /** AI 操作で答える、確認の質問の名前 */
    questions: readonly string[];
    /**
     * 画面（ランチャー・VS Code の拡張機能）に出すときの名前・順番・短い説明。出さないコマンドは省く（11.2）。
     * confirm は、押したあとに「実行しますか？」と確かめるか（組織を変える項目だけ: Dryrun・Deploy・SwitchOrg・Start。Check・Push & PR は付けない: Push & PR は、動かしたあとの質問で聞く）。
     * group は、線を引いて分ける組（0 = 取り込む・1 = 確かめる・リリースする・2 = 保存して PR を出す・3 = 組織の切り替えなど。VS Code の画面は、3 以上では switch-org だけを `--events` で動かす）
     */
    menu?: { label: string; order: number; description: string; group: number; confirm?: boolean };
    /** 外との出入りは、渡された道具の箱だけを使う（7.2） */
    run: (args: readonly string[], box: Toolbox) => Promise<number>;
};

/** 全体の --help */
export function helpText(version: string, commands: readonly Command[]): string {
    const width = Math.max(...commands.map((c) => c.name.length));
    return [
        `sft ${version}`,
        "",
        "使い方: sft <サブコマンド> [引数]",
        "",
        ...commands.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
        "",
        "  -h, --help     使い方を表示する",
        "  -v, --version  版を表示する",
    ].join("\n");
}

/** サブコマンドの --help */
export function commandHelpText(command: Command): string {
    const lines = [`使い方: sft ${command.name}`, "", command.summary];
    if (command.options.length > 0) {
        lines.push("", "オプション:", ...command.options.map((o) => `  ${o.flag}  ${o.summary}`));
    }
    if (command.exitCodes.length > 0) {
        lines.push(
            "",
            "終了コード（0 成功・1 失敗のほか）:",
            ...command.exitCodes.map((e) => `  ${e.code}  ${e.summary}`),
        );
    }
    return lines.join("\n");
}

/**
 * `--events`（画面とのやり取りの形）で動かしてよいコマンドか。読み取りだけのコマンドと、画面に出す毎日のコマンド（メニューの組が 3 未満）、
 * 組織の切り替え（switch-org。エイリアスの入力・ログイン元の選択は、画面のダイアログに出せる）。ほかの組 3 以上は、端末で動かす
 */
export function runsWithEvents(command: Command): boolean {
    return (
        command.readOnly === true ||
        (command.menu !== undefined && (command.menu.group < 3 || command.name === "switch-org"))
    );
}
