# VS Code の拡張機能

> 設計の正本は `doc/design/architecture.md` 6.5・6.6。本書は、実装の構成と、試し方、未確認のこと。実装の正本は `vscode/src/` の冒頭コメント。
> **状態:** 実装済み。Marketplace で公開中（`tama-create.sf-tools-vscode`）。

---

## 1. 目的と決まり

- 目的: ターミナル版のランチャー（`sft`）と同じ操作を、VS Code のサイドバーのボタンで動かす。**判定の中身は持たない**（固定された版の `sft` を `node` で起動するだけ）。
- 拡張機能の決まり 4 つ（`architecture.md` 6.5）: ① 開いただけでプロジェクトのファイルを書き換えない ② 組織の表示に古い保存の情報を使わない ③ 利用状況を外へ送らない ④ 部品を勝手に入れたり更新したりしない。
- 開いたとき・読み直しで動かすのは、**読み取りだけ**のサブコマンド（`Command.readOnly`。`menu`・`status`・`version`）。例外は、判定の結果が古いときの `sft pr --status`（`git fetch` と `sf-tools/logs` への書き込みをする）。

## 2. 置き場所と作り

| パス | 役割 |
|---|---|
| `vscode/` | 拡張機能。本体（sft）とは別の `package.json`（`private`。TypeScript で CommonJS に組み立てる。VS Code の拡張機能の実行環境が、CommonJS のため）。`engines.vscode` は 1.101 以上（MCP の登録の API のため） |
| `vscode/src/menu-model.ts` | VS Code に依存しない部分（`sft menu --json` の読み取り・項目の選び方・端末に打つ命令・MCP の依頼の読み取り）。単体テスト: `tests/ts/vscode-model.test.ts`。`vscode/src/package.json` の `"type": "module"` は、本体側の検査（`tsc`・テスト）が、この 1 ファイルを ESM として読むための印 |
| `vscode/src/extension.ts` | VS Code の API を使う部分（サイドバー・端末・通知・MCP の登録）。単体テストの対象外 |
| `src/commands/menu.ts` | `sft menu --json`（項目の表。ランチャーと同じ表から作る。形の版 1） |
| `src/commands/status.ts`・`src/core/daily/status.ts` | `sft status --json`（いまの状況） |
| `.vscode/launch.json`・`tasks.json` | F5 で、拡張機能を試す（Extension Development Host） |

## 3. 機能

| 機能 | 内容 |
|---|---|
| 項目の実行 | サイドバーに項目（Check・Dryrun・Deploy・Push & PR・SwitchOrg）を出し、押すと、画面（出力の欄と、質問のダイアログ。下の `--events`）で `sft <名前>` を動かす（端末では動かさない）。Dryrun・Deploy は、動かす前に「本当に実行しますか？」のダイアログを出す。SwitchOrg は、1 つの入力画面（Webview: `vscode/src/org-form.ts`。エイリアスの入力欄・ログイン元のラジオボタン・「実行」「キャンセル」）で済ませ、「実行」が確認を兼ねる（入力した内容は、`sft switch-org --events` の 3 つの質問に、1 回ずつ答える）（`sft menu --json` の `confirm`。ターミナルのランチャーと同じ決まり）。1 つ動かしているあいだは、ほかの項目（動かしている項目も）を押せない（動かしている項目は回る印・ほかは禁止の印）。サイドバーに出すのは、固定された sft が `--events` で動かせる項目だけ（`sft menu --json` の `events`。古い sft は、SwitchOrg を断るので出さない）。動かしているあいだは、通知（`withProgress`。最後の知らせを出す）の「キャンセル」で中断できる（SwitchOrg は、`sf org login web` のプロセスだけを止め、sft が元の接続設定を戻して終わる。ほかは、sft の木ごと止める）。固定された sft がなければ、知らせるだけ |
| 状況の表示 | ブランチ・組織・変更の数・デバッグログ。`sft status --json`（読み取りだけ。`git --no-optional-locks`）を、読み直すたびに今のフォルダから読む。確かめている間は「確かめています」だけを出す（決まり ②）。ログの詳細（本数・最後の取得）とブランチの段階の行（ランチャーと同じ。`logText`・`stages`・`stageNote`・`branchLine`・`wantCheck`）も出す。段階は「リリースの段階」の下に 1 段階 1 行で並べる（`stages` を出さない古い sft では、`branchLine` の 1 行）。使える判定の結果がないときだけ、読み直しの中で `sft pr --status` を 1 回動かして差し替える。読み直すのは、開いたとき・操作が終わったとき・手動（サイドバーの更新ボタン）だけ（窓に戻ったときには読み直さない。表示が古くても、`sft deploy` は実行時に実際の接続を確かめて聞く） |
| 画面での実行（`--events`） | 項目を押したときの実行の仕方。1 行に 1 つの JSON（`log`・`question`・`result`。形の版 1。`doc/design/events-protocol.md`）を、出力の欄と、確認の選択画面（はい・いいえ・中止）に写す。管理者向けのコマンドは拒否（端末で行う） |
| MCP の登録 | `lm.registerMcpServerDefinitionProvider` で、`sft mcp` を VS Code に登録する（固定された sft があるときだけ）。設計: `doc/design/mcp-design.md` |
| AI の確認待ちの通知 | AI が呼んだ書き込みの確認待ちを、通知で人に知らせ、人が押したときだけ画面で実行する（`sf-tools/logs/mcp-pending.json`）。設計: `doc/design/d20-human-confirmation.md` |

## 4. 配布

VS Code の Marketplace と、.vsix のファイル（拡張機能の入れ方が制限された会社向け）。公開は、その回の明示の指示を受けてから行う（npm の公開とは別）。

- 版は npm の `@tama-create/sf-tools` に合わせる（`vscode/package.json` の `version`）。ライセンスはリポジトリと同じ Unlicense（`vscode/LICENSE`）。
- .vsix の作り方: `npm run vscode:build` のあと、`cd vscode && npx @vscode/vsce package --no-dependencies`（含まれるのは、`out/`・`media/`・`package.json`・`README.md`・`LICENSE` だけ）。
- 出し方: 管理画面（<https://marketplace.visualstudio.com/manage/publishers/tama-create>）で、拡張機能の「⋮」→「Update」→ `.vsix` を選んで「Upload」。公開者（`vscode/package.json` の `publisher`＝`tama-create`）のアカウントでのサインインが要る（TAMAさんが行う）。Microsoft の検査が済むまで、一覧には前の版が出る。
- 出すのは、npm の安定版と同じコミットの中身（`git diff <安定版の gitHead> -- vscode` が空）。

## 5. 試し方

1. 試す `force-*` に、固定された `sft` を置く。開発中の `sft`（`menu`・`status` を持つ版）を使うときは、手元の `sf-tools` へのジャンクション（`sf-tools/node_modules/@tama-create/sf-tools`）と、中身が空の `sf-tools/package.json`（版を固定しない印）を置く。**ランチャーが入れた git フックが、そのリンクの先の `sft.js` を呼ぶので、後片付けでリンクを外すときは、フックも外す（`sft hook remove`）。**
2. このリポジトリ（`sf-tools`）を VS Code で開き、「実行とデバッグ」から「SF-TOOLS の拡張機能を試す」を動かす（F5 でもよい）。F5 の前に、`npm run vscode:build` が走る。
3. 聞かれたら、`force-*` の絶対パスを入れる。**開いた窓にフォルダーが開かないときは（その `force-*` を別の窓で開いていると、そちらが前に出る）、その窓を閉じてから、拡張機能の窓の「最近」で開く。**
4. 左の活動バー（`sf-tools` のアイコン）で、状況と項目が出ることを確かめる。項目を押すと、画面で動く（Dryrun・Deploy は、先に「本当に実行しますか？」が出る。SwitchOrg は入力画面が開く）。**Deploy は、確認で必ず「中止」を選ぶ**（組織へ反映されるため）。

## 6. 確認済みの範囲と、未確認

- 実際の VS Code（Windows 11。`force-test-ts`・組織 `tama-dev`）で、サイドバーの状況と項目・端末での実行・画面での実行・確認の質問の往復（Deploy で「中止」）・MCP のサーバー一覧への登録と Copilot からの `sft_status`・AI の確認待ちの通知から「画面で実行」までを確かめた。
- macOS の実機でも、拡張機能の動作を確かめた（2026-12-13）。
- **未確認**: ほかの VS Code の版での動作。Cursor など VS Code の仲間への対応（決めていない）。拡張機能の名前・公開者（`tama-create` は仮）。
