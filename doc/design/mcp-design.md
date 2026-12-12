# `sft mcp`（AI エージェントとの連携）の設計の下書き

> **状態: 確認済み（2026-12-11。第 8 章の 4 つは、すべて推奨どおり）。第 1 段（`sft mcp` 本体）は実装済み。拡張機能からの VS Code への登録（第 6 章の前半）も実装済みで、実機で確認した（2026-12-11。VS Code の MCP のサーバー一覧に出て、Copilot のチャットから `sft_status` を呼べた）。実際のクライアント（Claude Code 2.1.332・`--mcp-config` で `sft mcp` を指定）から、接続・`sft_status`・`sft_check` の呼び出しに成功し、`sft_deploy` は確認待ちで止まって何も実行されなかった（2026-12-11。`force-test-ts`・`tama-dev`。Windows 11）。** 実装: `src/core/shared/mcp.ts`・`src/io/mcp-server.ts`・`src/commands/mcp.ts`・`tests/ts/mcp.test.ts`。子の起動は、AI 操作の実際の仕組み（環境変数 `SF_TOOLS_AI=1`。`--ai` の印は入口 `launch.ts` が読むだけ）に合わせ、`dryrun`・`deploy` は `-n`（ブラウザを開かない）、`push` は **`-m` を渡さない**（`-m` があると質問なしで取り込み・コミット・プッシュまで進むため。2026-12-12 の独立レビューで、渡していたのを直した）。AI 操作の `push` は、メッセージがなければ、何も実行せずに確認待ち（`push.message`・終了コード 20）で止まる。メッセージは、依頼の記録にだけ入れ、人が「画面で実行」を押したときに、拡張機能が `-m` で渡す。 道具の名前と引数は、外から見える形（AI エージェントの設定・利用者の習慣に残る）なので、実装の前に確認を取る。
> 元の設計: `doc/design/rebuild-design.md` 6.6（MCP）・D19・D20、`doc/design/ai-operation-design.md`（AI に許す操作の区分と確認の仕組み）。VS Code の段階は `doc/design/vscode-extension-plan.md`（本書は 7-5）。

---

## 1. 目的

AI エージェント（Claude Code・Copilot など、MCP を話せるもの）が、`sft` の毎日の操作を、**道具として**呼べるようにする。特定のエージェントに縛らない（D19）。端末に打たせる今の AI 操作（`--ai`・終了コード 20）と、同じ決まり（確認と拒否）を守る。

## 2. 方針

- `sft mcp` は、**標準入出力で MCP（JSON-RPC 2.0。1 行に 1 つの JSON）を話すサーバー**として動く。使う道具は、サーバーの中に持たず、**`sft <サブコマンド> --ai` を子のプロセスとして動かす**だけ（判定は、これまでと同じコマンドが行う。MCP の経路でしか効かない守りを作らない）。
- **出す道具は、AI に許した区分（`ai-operation-design.md` 3 章）だけ。** 区分 C（人が動かす）・D（動かさない）は出さない。
- 共有の組織・本番・管理者向けの拒否は、コマンド側の守りのまま（MCP の経路でも変わらない）。
- **組織を変える操作の「はい」は、AI からは渡せない**（D20）。`answers` のような、答えを渡す引数を、道具に持たせない。

## 3. 出す道具

| 道具の名前 | 動かすもの | 区分 | 引数 |
|---|---|---|---|
| `sft_status` | `sft status --json` | A（読むだけ） | なし |
| `sft_check` | `sft check` | A | なし |
| `sft_dryrun` | `sft dryrun --ai` | A | なし |
| `sft_pr_status` | `sft pr --status` | A | なし |
| `sft_log_pull` | `sft log pull` | A | `max`（取る件数。任意） |
| `sft_deploy` | `sft deploy --ai` | B（組織へ書く） | なし |
| `sft_push` | `sft push --ai`（`-m` は渡さず、確認待ちで止まる。メッセージは依頼の記録にだけ入れる） | B（Git・GitHub へ書く） | `message`（コミットメッセージ。必須） |

- **B の道具は、確認の質問で止まる**（`sft` が終了コード 20 で終わる）。結果に「確認待ち: 質問の名前と文」を返し、**人が、拡張機能の「画面で実行」か端末で、答える**。AI は答えを渡せない（D20）。人が答えたあとの実行は、人の操作で行う。
- `sft_deploy`・`sft_push` が、確認なしで進む経路は作らない。

## 4. プロトコル（第 1 版）

- 通信: 標準入出力のみ（HTTP は作らない）。改行区切りの JSON-RPC 2.0。
- 受けるメソッド: `initialize`（`protocolVersion` は、対応する版を返す。知らない版には、対応する最新を返す）・`notifications/initialized`・`ping`・`tools/list`・`tools/call`・`notifications/cancelled`（動いている子を止める）。ほかは、`-32601`（Method not found）。
- `tools/list`: 第 3 章の道具。`inputSchema` は JSON Schema（`additionalProperties: false`）。
- `tools/call`: 引数を **道具ごとの許可リストで検査**してから、子を動かす（自由な文字列を、そのまま渡さない。`message` は、先頭が `-` なら拒否・長さの上限・改行なし）。
- 結果: `content: [{type: "text", text: ...}]` に、子の標準出力・標準エラー（`maskSecrets` を通し、上限 20,000 文字で切る）と終了コード。**終了コードが 0 以外なら `isError: true`**。終了コード 20 は、「確認待ち」の文を先頭に付ける。
- 時間の上限: `check`・`status`・`pr_status` 60 秒、`log_pull` 120 秒、`dryrun`・`deploy`・`push` 30 分。超えたら子を止めて、`isError`。
- 起動した場所（カレントフォルダ）で子を動かす。`force-*` の外では、`sft_*` の道具は、「force-* の中で動かしてください」を返す。
- 標準出力には、JSON-RPC の行だけを出す（`sft` のログは、標準エラーに出す）。

## 5. 守りの決まり

1. 子は、固定された版の `sft`（`sft.js`）を、`node` で起動する（シェルを通さない・引数は配列）。
2. `SF_TOOLS_AI=1` を子に渡し、`SF_TOOLS_ANSWERS` は渡さない（答えが渡らない）。親の環境に `SF_TOOLS_ANSWERS` があっても、消す。
3. 秘密（Token・認証 URL）は、結果に入れない（伏せ字）。
4. 同時に動かす道具は 1 つ（B の道具の二重実行を防ぐ）。動いている間の B の呼び出しは、「実行中」を返す。
5. 道具の定義は、`Command` の表から作る（`readOnly`・`users`・`menu` の印と矛盾させない）。`users` に `ai` を持たないコマンドは、出さない。

## 6. 拡張機能との関係（7-5 の第 2 段）

- 拡張機能があるとき、**拡張機能が、この MCP サーバーを VS Code に登録する**（`registerMcpServerDefinitionProvider`）。この API が、提案の段階か正式かは、未確認（`rebuild-design.md` 15 章の 8）。実装の前に、対象の VS Code で確かめる。
- ないときは、利用者が、エージェントの設定に書く（`sft mcp` を、`force-*` で動かす）。文書サイトに、書き方を載せる。
- B の確認を、拡張機能の画面で人に出し、**人が答えて動かす**ところまでの結びつきは、第 2 段で設計する（AI が呼んだ B の道具の確認待ちを、拡張機能が検知して、「画面で実行」へ誘導する形を想定。AI には、答えを返さない）。

## 7. 実装の進め方（確認後）

1. `src/core/shared/mcp.ts`: JSON-RPC の行の読み書き・メソッドの振り分け・道具の定義（純粋な部分。単体テスト）。
2. `src/io/mcp-server.ts`: 子の起動・時間の上限・同時 1 つ・取り消し。
3. `src/commands/mcp.ts`: `sft mcp`（`users: ["ai", "human"]`。メニューには出さない）。
4. テスト: 初期化の往復・道具の一覧・引数の検査（拒否の例）・終了コード 20 の「確認待ち」・伏せ字・上限・取り消し・不正な JSON。本物の起動（標準入出力）の往復。
5. 文書: 文書サイトに、エージェントの設定の例（Claude Code・VS Code）と、DX MCP Server との併用の注意（`rebuild-design.md` 6.6）。

## 8. 確認してほしいこと（推奨つき）

1. **第 1 版は、A の道具と、B の道具（確認の質問で止まるもの）まで。答えを渡す引数は作らない**でよいか。**推奨: はい**（D20。B を AI だけで完結させない）。
2. 道具の名前は、第 3 章の `sft_` 付きでよいか。**推奨: はい。**
3. 通信は、標準入出力だけでよいか。**推奨: はい。**
4. VS Code への登録（第 6 章）は、第 2 段（API の確認後）に分けてよいか。**推奨: はい。**
