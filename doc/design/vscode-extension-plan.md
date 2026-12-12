# VS Code の拡張機能（段階 7）の進め方

> **状態: 7-1〜7-4 まで済み。実際の VS Code（Windows 11）で、2026-12-11 に、動作を確認した（`force-test-ts`・組織 `tama-dev`。サイドバーの状況と項目・端末での実行・画面での実行・確認の質問の往復［Deploy で「中止」を選んだ］）。macOS と、ほかの VS Code の版では、未確認。** 設計の正本は `doc/design/rebuild-design.md` 6.5・6.6。本書は、その実装の段階分けと、いまの到達点。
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
| 7-2 | 拡張機能の骨組み: サイドバーに項目（Check・Dryrun・Deploy・Push & PR）を出し、押すと端末で `sft <名前>` を動かす。固定された sft がなければ、知らせるだけ | **済み（実機で確認）**: サイドバーに項目が出る・端末で動く |
| 7-3 | 状況の表示（ブランチ・組織・変更の数・デバッグログ）。`sft status --json`（読み取りだけ。`git --no-optional-locks`）を足し、読み直すたびに今のフォルダから読む。確かめている間は「確かめています」だけを出す（決まり ②）。ログの詳細（本数・最後の取得）とブランチの段階の行（ランチャーと同じ。`sft status --json` の `logText`・`branchLine`・`wantCheck`）も出す。使える判定の結果がないときだけ、読み直しの中で `sft pr --status` を 1 回動かして差し替える（2026-12-12）。読み直すのは、開いたとき・操作が終わったとき・手動（サイドバーの更新ボタン）だけ（窓に戻ったときには読み直さない。表示が古くても、`sft deploy` は実行時に実際の接続を確かめて聞く。2026-12-12） | **済み（実機で確認）**: 状況（ブランチ・組織・変更の件数・ログの状態）が、ランチャーと同じ値で出る |
| 7-4 | `--events`（1 行に 1 つの JSON: `log`・`question`・`result`。形の版 1。`progress` は追加の余地）と、確認の質問を VS Code の画面に写す。管理者向けのコマンドは、第 1 版では拒否（端末で行う） | **済み（実機で確認）**: 項目の横の「画面で実行」ボタン（端末のボタンと並べる）。出力の欄に `log` が流れ、Deploy の確認が選択画面（はい・いいえ・中止）に写り、「中止」で `sft` が中断した |
| 7-5 | `sft mcp`（AI エージェントの連携）。第 1 段: `sft mcp` 本体（読むだけの道具 5 つと、確認で止まる書き込みの道具 2 つ。答えを渡す引数なし）。第 2 段: 拡張機能が MCP サーバーを VS Code に登録する（`lm.registerMcpServerDefinitionProvider`。**正式な API。VS Code 1.101 から**。`engines.vscode` と `@types/vscode` を 1.101 に上げた。固定された sft があるときだけ登録）・AI が呼んだ書き込みの確認待ちを、人の画面に出す（D20）。設計は `doc/design/mcp-design.md` | **第 1 段は済み**（テストと本物の起動で確認。実際のクライアント Claude Code 2.1.332 からの接続・道具の呼び出し・書き込みの道具の確認待ちも確認）。第 2 段のうち登録は**実機で確認**（2026-12-11。MCP のサーバー一覧に「sf-tools（sft）」が出て自動で起動。Copilot のチャットから `#sft_status` を呼び、状況が返った）。確認待ちを人の画面に出す部分（D20）は実装済み（`sf-tools/logs/mcp-pending.json`・通知・人が押したときだけ画面で実行。設計は `doc/design/d20-human-confirmation.md`。実機で確認済み） |
| 7-6 | 配布（.vsix と Marketplace・Open VSX）。**公開は最後**（TAMAさんの決定。2026-12-07） | 未着手 |

## 4. 試し方（TAMAさん向け。2026-12-11 にこの手順で確認した）

1. 試す `force-*` に、固定された `sft` を置く。公開版には `menu`・`status` がないため、手元の `sf-tools` へのジャンクション（`sf-tools/node_modules/@tama-create/sf-tools`）と、中身が空の `sf-tools/package.json`（版を固定しない印）を置く。**ランチャーが入れた git フックが、そのリンクの先の `sft.js` を呼ぶので、後片付けでリンクを外すときは、フックも外す（`sft hook remove`）。**
2. このリポジトリ（`sf-tools`）を VS Code で開き、「実行とデバッグ」から「sf-tools の拡張機能を試す」を動かす（F5 でもよい）。F5 の前に、`npm run vscode:build` が走る。
3. 聞かれたら、`force-*` の絶対パスを入れる。**開いた窓にフォルダーが開かないときは（その `force-*` を別の窓で開いていると、そちらが前に出る）、その窓を閉じてから、拡張機能の窓の「最近」で開く。**
4. 左の活動バー（`sf-tools` のアイコン）で、状況と項目が出ることを確かめる。項目の右端のアイコンが「画面で実行」。**Deploy は、確認で必ず「中止」を選ぶ**（組織へ反映されるため）。

## 5. 未確認・決めること

- 実際の VS Code での動作（この環境では、VS Code の窓を動かせないため未確認）。
- 対象にする VS Code の版（`engines.vscode` は仮に `^1.100.0`）。
- 拡張機能の名前・公開者（`tama-create` は仮）。Marketplace の公開者のアカウントは、公開の直前に作る（`rebuild-design.md` 15 章の 10）。
- Cursor など VS Code の仲間への対応（段階 7-6 で決める）。
