/**
 * sft menu: 画面（ランチャー・VS Code の拡張機能）に出す項目の表を出す。読み取りだけ（何も変えない）。
 *
 * 【使い方】
 *   sft menu --json
 *
 * 【出力】
 *   標準出力に 1 つの JSON: `{"v":1,"items":[{"name","label","description","order","group","readOnly","confirm","events"}, ...]}`。
 *   項目は、サブコマンドの表（`menu` を持つもの）から作り、`order` の順に並べる。`name` は、`sft` のあとに打つ名前。
 *   `group` は、線で分ける組（0 = 取り込む、1 = 確かめる・リリースする、2 = 保存して PR を出す、3 以上 = 組織の切り替えなど。
 *   VS Code の画面は、`events` が true の項目だけを出す）。`v` は形の版（凍結。項目の追加はよいが、意味の変更・削除はしない）。
 *
 * 【補足】
 *   - `readOnly` が true のサブコマンドだけが、拡張機能が「開いたとき・表示の更新」で呼んでよいもの（設計: doc/design/architecture.md 6.5）
 *   - 引数は `--json` だけ。ほかは、エラー（終了コード 1）
 *
 * @packageDocumentation
 */
import { type Command, runsWithEvents } from "../core/shared/command.ts";
import { EXIT } from "../core/shared/exit-codes.ts";

/** 画面の項目 1 つ（出力の形の版 1） */
export type MenuItem = {
    name: string;
    label: string;
    description: string;
    order: number;
    group: number;
    readOnly: boolean;
    /** 押したあとに、「実行しますか？」と確かめるか（形の版 1 への追加） */
    confirm: boolean;
    /** 画面（VS Code のサイドバー）で、`--events` で動かせるか。動かせない項目は、画面に出さない（形の版 1 への追加） */
    events: boolean;
};

/** サブコマンドの表から、画面の項目を作る（`order` の順） */
export function menuItems(commands: readonly Command[]): MenuItem[] {
    return commands
        .flatMap((c) =>
            c.menu
                ? [
                      {
                          name: c.name,
                          label: c.menu.label,
                          description: c.menu.description,
                          order: c.menu.order,
                          group: c.menu.group,
                          readOnly: c.readOnly === true,
                          confirm: c.menu.confirm === true,
                          events: runsWithEvents(c),
                      },
                  ]
                : [],
        )
        .sort((a, b) => a.order - b.order);
}

/** 表を渡して作る（表の中に自分も入るため、渡し方で循環を避ける） */
export function menuCommand(table: () => readonly Command[]): Command {
    return {
        name: "menu",
        summary: "画面（ランチャー・VS Code の拡張機能）に出す項目の表を、JSON で出す（読み取りだけ）",
        options: [{ flag: "--json", summary: "JSON で出す（必須。いまは、この形だけ）" }],
        audience: "auto",
        users: ["human", "ai"],
        exitCodes: [],
        questions: [],
        readOnly: true,
        run: async (args, { output }) => {
            if (args.length !== 1 || args[0] !== "--json") {
                output.err("[ERROR] 使い方: sft menu --json");
                return EXIT.failure;
            }
            output.out(JSON.stringify({ v: 1, items: menuItems(table()) }));
            return EXIT.ok;
        },
    };
}
