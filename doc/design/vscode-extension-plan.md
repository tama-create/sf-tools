# VS Code の拡張機能（段階 7）の進め方

> **状態: 最初の骨組みまで（2026-12-11）。実際の VS Code では、まだ動かしていない（未検証）。** 設計の正本は `doc/design/rebuild-design.md` 6.5・6.6。本書は、その実装の段階分けと、いまの到達点。
> 実装の正本は `vscode/src/` の冒頭コメント。

---

## 1. 目的と決まり

- 目的: ターミナル版のランチャー（`sft`）と同じ操作を、VS Code のサイドバーのボタンで動かす。**判定の中身は持たない**（固定された版の `sft` を `node` で起動するだけ）。
- 拡張機能の決まり 4 つ（`rebuild-design.md` 6.5）: ① 開いただけでプロジェクトのファイルを書き換えない ② 組織の表示に古い保存の情報を使わない ③ 利用状況を外へ送らない ④ 部品を勝手に入れたり更新したりしない。
- 開いたとき・読み直しで動かすのは、**読み取りだけ**のサブコマンド（`Command.readOnly`。いまは `menu`・`version`）。

## 2. 置き場所と作り

| パス | 役割 |
|---|---|
| `vscode/` | 拡張機能。本体（sft）とは別の `package.json`（`private`。TypeScript 6 で CommonJS に組み立てる。VS Code の拡張機能の実行環境が、CommonJS のため） |
| `vscode/src/menu-model.ts` | VS Code に依存しない部分（`sft menu --json` の読み取り・項目の選び方・端末に打つ命令）。単体テスト: `tests/ts/vscode-model.test.ts`。`vscode/src/package.json` の `"type": "module"` は、本体側の検査（`tsc`・テスト）が、この 1 ファイルを ESM として読むための印 |
| `vscode/src/extension.ts` | VS Code の API を使う部分（サイドバー・端末）。単体テストの対象外 |
| `src/commands/menu.ts` | `sft menu --json`（項目の表。ランチャーと同じ表から作る） |
| `src/commands/status.ts`・`src/core/daily/status.ts` | `sft status --json`（いまの状況） |
| `.vscode/launch.json`・`tasks.json` | F5 で、拡張機能を試す（Extension Development Host） |

## 3. 段階

| 段階 | 内容 | 状態 |
|---|---|---|
| 7-1 | `sft menu --json`（読み取りだけ。形の版 1）と、`Command.readOnly` | **済み**（テストあり） |
| 7-2 | 拡張機能の骨組み: サイドバーに項目（Check・Dryrun・Deploy・Push & PR）を出し、押すと端末で `sft <名前>` を動かす。固定された sft がなければ、知らせるだけ | **済み（未検証）**: ビルドは通る。VS Code での動作は未確認 |
| 7-3 | 状況の表示（ブランチ・組織・変更の数・デバッグログ）。`sft status --json`（読み取りだけ。`git --no-optional-locks`）を足し、読み直すたびに今のフォルダから読む。確かめている間は「確かめています」だけを出す（決まり ②）。ウィンドウに戻ったときにも読み直す | **済み（未検証）**: テストあり。VS Code での動作は未確認 |
| 7-4 | `--events`（1 行に 1 つの JSON: `log`・`question`・`result`。形の版 1。`progress` は追加の余地）と、確認の質問を VS Code の画面に写す。管理者向けのコマンドは、第 1 版では拒否（端末で行う） | **済み（拡張機能側は未検証）**: `sft` 側は、テストと本物の起動で確認。拡張機能は、項目の横の「画面で実行」ボタン（端末のボタンと並べる） |
| 7-5 | `sft mcp`（AI エージェントの連携）と、組織を変える操作の確認を人の画面に出す（D20） | 未着手 |
| 7-6 | 配布（.vsix と Marketplace・Open VSX）。**公開は最後**（TAMAさんの決定。2026-12-07） | 未着手 |

## 4. 試し方（TAMAさん向け）

1. このリポジトリ（`sf-tools`）を VS Code で開き、F5 を押す（「sf-tools の拡張機能を試す」）。
2. 聞かれたら、試したい `force-*` フォルダの絶対パスを入れる（`sf-tools/node_modules/@tama-create/sf-tools` に、固定された `sft` が入っているもの。入っていなければ、サイドバーに「見つかりません」と出る）。
3. 新しく開いた窓の、左の活動バー（`sf-tools` のアイコン）で、項目が出ることと、押すと端末で動くことを確かめる。

## 5. 未確認・決めること

- 実際の VS Code での動作（この環境では、VS Code の窓を動かせないため未確認）。
- 対象にする VS Code の版（`engines.vscode` は仮に `^1.100.0`）。
- 拡張機能の名前・公開者（`tama-create` は仮）。Marketplace の公開者のアカウントは、公開の直前に作る（`rebuild-design.md` 15 章の 10）。
- Cursor など VS Code の仲間への対応（段階 7-6 で決める）。
