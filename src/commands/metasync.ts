/**
 * sft metasync: main の組織のメタデータを、main ブランチへ同期する（Actions の wf-metasync が、決まった時刻に呼ぶ）。
 * 手で動かすのは管理者だけ。どこで実行しても、管理者用のフォルダへ移ってから、ここに来る（src/launch.ts・src/core/project/admin-place.ts）。
 * 本体は src/core/daily/metasync.ts（計画・反映などの Node の部品は lib/metasync.js）
 *
 * @packageDocumentation
 */

import { runMetasync } from "../core/daily/metasync.ts";
import type { Command } from "../core/shared/command.ts";
import { realMetasyncDeps } from "../io/metasync-deps.ts";

/** sft metasync のサブコマンドの定義（名前・説明・オプション・実行する本体）。サブコマンドの表（index.ts）に並べる */
export const metasyncCommand: Command = {
    name: "metasync",
    summary:
        "組織のメタデータを、main ブランチへ同期する（手で動かすのは管理者だけ。どこで実行してもよく、警告と確認が出る）",
    options: [
        {
            flag: "-n, --dry-run",
            summary:
                "計画の表示までで終了する（反映・コミット・push はしない。main への切り替え・取り込みと、組織からの取得は行う。未コミットの変更は退避する）",
        },
        { flag: "-y, --yes", summary: "--dry-run のときだけ、続行の確認を省く" },
        { flag: "--allow-mass-delete", summary: "削除の保留（S3・S4）を解く（手元で実行したときだけ）" },
        { flag: "--full", summary: "変更の検知が「変更なし」でも、全件取得する" },
        { flag: "-j, --json", summary: "取得の応答（JSON）の先頭を、ログにも記録する" },
        { flag: "-v, --verbose", summary: "受け付けるだけで、表示は変わらない" },
    ],
    audience: "auto",
    users: ["actions", "human"],
    exitCodes: [
        { code: 1, summary: "中断（追加の取得が on なのに、その表がないときも）" },
        {
            code: 3,
            summary:
                "同期したが、削除の保留（取得結果に問題がある・フォルダの中身が全部消える・削除の件数が多い）か、除外の設定でコミットに入らないファイルがある（除外を確かめられないときも。--dry-run では返さない）",
        },
        {
            code: 4,
            summary:
                "秘密の検査が on で、疑いか検査の失敗があり、止めた（何もコミット・push していない。既定は on。shadow にすると、警告と通知だけで止めない）",
        },
        { code: 5, summary: "公開リポジトリ、または公開・非公開を確認できず、取得せずに止めた" },
    ],
    questions: [],
    run: (args, box) => runMetasync(args, box, realMetasyncDeps(box)),
};
