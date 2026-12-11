# コードレビューの記録（2026-12-11）

> **これは Claude の自己点検です。独立したレビュアー（別のエージェントか人）の承認は、まだ得ていません。** `CLAUDE.md` 1.2 のとおり、承認を得るまでは「レビューが通った」とは言いません。
> 見たもの: `src/`（commands・core・io・ui）の全体の構造・規則の守られ方・大きさ。機械で確かめられる項目（未使用・握りつぶし・削除の対象・環境変数・端末出力）。個々の関数の中身の正しさは、ほとんど見ていません（既存の 686 件のテストと e2e に任せています）。

---

## 1. 良い点（確認できたこと）

| 項目 | 確認 |
|---|---|
| 境界 | `core` は `core` の中だけを読み込む（検査: `boundary.test.ts`）。`child_process` は `io/` だけ。同期の起動なし |
| 端末・環境の直接利用 | `console.*`・`process.env`・`process.exit` は `io/`・`launch.ts` だけ（`core` にない） |
| 握りつぶし | 空の `catch {}` は 0 件。`TODO`・`FIXME` は 0 件 |
| 再帰削除（`rmSync`） | 対象は、定数のロックのフォルダ・一時フォルダ・鍵の置き場だけ（呼び出し側が固定の名前を渡す） |
| 型の抜け道 | `as any` なし。`as unknown as` は 1 件（`log-pull.ts` の正規表現の結果。実害なし） |
| 外の出入り | すべて `Toolbox` を通る（テストで偽物にできる） |

## 2. 指摘

| ID | 重さ | 内容 | 状態 |
|---|---|---|---|
| R1 | 高 | **巨大な関数。** `runMetasync` 788 行（`daily/metasync.ts`）、`runPromoteCheck` 493 行（`ci/promote-check.ts`）、`verify` 344 行（`project/project-verify.ts`）、`runPr` 242 行、`registerJwtSecretEca` 229 行、`runRelease` 227 行。`runMetasync` は、1 つの `try` の中で、変更される変数（`applied`・`committed`・`stashUsed` など 10 個以上）を共有している。読み・直し・テストが難しい | **一部対応:** `runPromoteCheck` を、引数の解析（`parseArgs`）・`--pr`（`runPrMode`）・`--plan`（`runPlanMode`）に分けた（493 → 約 300 行。共有の入れ物 `PromoteCtx`。本体は書き換えず切り出しただけで、63 件のテストが通る）。残りの `hasMark`・R2 の確認は、閉包のまま。`verify`・`runMetasync` は未着手。方針: 段階ごとの関数に分け、状態を 1 つの入れ物にまとめる。**metasync と promote は e2e の対象なので、分けたあとに e2e で確かめる**（今は、公開前のため Actions の e2e で新しい版を試せない） |
| R2 | 中 | **説明のない export が 218 件**（全 478 件のうち）。TypeDoc の API リファレンスに説明が出ない | 増えないようにテストで固定済み（`tsdoc.test.ts`）。ファイルを触るときに足して、上限の数を下げる |
| R3 | 中 | **`lib/*.js` が型検査・lint の外**（`metasync.js` 2,104 行・`typecheck.js` 1,081 行・`apexlog.js` 1,023 行。計約 4,200 行）。素の JavaScript で、子プロセスとして動く | 整形だけ Prettier で揃えた。TypeScript への移行は、別の作業として検討（Node 24 は `.ts` を直接動かせる。`erasableSyntaxOnly` を守れば子プロセスも同じ書き方にできる） |
| R4 | 中 | **`SF_TOOLS_BRANCH` の残骸**（`create-connect.ts`・`create-setup.ts`・`project-status.ts`、e2e の入力の台本、`e2e.yml`）。TypeScript 版では意味のない質問「sf-tools の版（配布版/開発版）」が残っている | 未対応（`doc/stage6-plan.md` に記録済み）。e2e が動かせるときに、一括で外す |
| R5 | 低 | `createLogger`（`log/logger.ts`）は、どのコマンドも使っていなかった | **削除した**（TAMAさんの「お勧めで進めて」。`commandLogged` が実際の記録を担う。必要になれば git の履歴から戻せる） |
| R6 | 低 | `log-pull.ts` の `as unknown as string[]` | そのまま（正規表現の一致の形が確定しているため） |
| R7 | — | **独立したレビューが未実施。** 051b866 のレビュー確認も、承認を得ていない | 指示を受けて、別のエージェントに見せる（`CLAUDE.md` 1.2） |

## 3. 続き（推奨の順）

1. （済み）R5 を消した。
2. R2 を、ファイルを触るたびに減らす（大きいファイルの分割と同時に行う）。
3. R1 の分割。`runPromoteCheck` の第 1 段（済み）、次に `verify`、最後に `runMetasync`（e2e が必要）。
4. R4 は、e2e の再実行のときに、一括で外す。
5. 独立したレビュー（R7）は、R1 のあとに、まとめて依頼する（分割前のコードを見せても、手戻りになるため）。
