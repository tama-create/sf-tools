# 公開前の最終テスト

> 安定版（`latest`）を公開する前に、何を、どの順で確かめるか。公開の手順と許可の正本は `CLAUDE.md` 1.3.3。確認した環境の記録は `doc/dev-reference.md` 9.7。

## 1. 目的

公開する版が、利用者の環境（Windows・macOS）で、通しで動くことを、公開の前に確かめる。公開は取り消しにくく、同じ版の番号は二度と使えない。

確かめる項目と、確かめる場所は次のとおり。

| 項目 | 確かめる場所 |
|---|---|
| 単体テスト・型・lint・整形・組み立て | CI（`test-ts.yml`。Windows・Linux）と、手元（Windows・Mac）の `npm run check` |
| 実際の GitHub・Salesforce での通し | Actions の `e2e.yml`（3 章） |
| macOS の実機 | 4 章 |
| VS Code 拡張機能・MCP | 5 章 |

## 2. 進め方

### 2.1 順番

| 順 | 内容 | 要る許可 |
|---|---|---|
| 1 | 配布物（`src/` `bin/sft.js` `lib/` `templates/` `config/`）の変更を、先にまとめて凍結する。レビューと実機の確認（4・5 章）は、この前後に、凍結する中身で済ませる | mm |
| 2 | rr（`development` → `main`。`CLAUDE.md` 1.3.2）。`main` の CI が緑になることを確かめる | rr |
| 3 | e2e の要否を調べる: `node tools/needs-e2e.ts <latest の gitHead> origin/main`。1 か、出るファイルが `tests/e2e/`・`e2e.yml` だけなら不要（6 へ） | — |
| 4 | 試す版を決める: `node tools/needs-e2e.ts <next の gitHead> origin/main` が 1（出るファイルが `tests/e2e/`・`e2e.yml` だけの 0 も可）なら、今の `next`。それ以外は、`main` から試験版を公開する | 試験版の公開の指示 |
| 5 | `gh workflow run e2e.yml --ref main -f sft_version=<試す版>` を動かし、成功を確かめる | 公開ごとの指示 |
| 6 | 正式版を公開する（`latest`。`CLAUDE.md` 1.3.3） | その回の指示（版のタグを送る。利用者の操作は要らない） |
| 7 | VS Code 拡張機能の配布（`.vsix`・Marketplace・Open VSX。公開者のアカウントが要る） | 別の指示 |

mm・rr・npm の公開・拡張機能の配布の許可は、それぞれ別です。一つの許可は、ほかを含みません。

### 2.2 e2e の方針

e2e は、テスト用の組織の Actions の無料枠（月 2,000 分）を使います（`pull`・`upgrade` のシナリオを足す前の実測で、1 回約 55 分・約 40 分ぶん。足したあとは未実測で、これより増えます）。**回数を減らし、動かすなら 1 回で通す。**

1. **全部の e2e は、安定版の公開の前に 1 回だけ**動かす（ほかは、月 1 回の定期の実行。直近の手動の実行が 14 日以内に成功していれば、飛ばす）。そのあとに対象のパス（`tools/needs-e2e.ts`）を変えたら、やり直し。
2. **動かす前に、手元で、安く確かめる**: `npm run check`（e2e の部品の単体テストを含む）。e2e の検査が実物（雛形・設定）を読むものは、実物に対する単体テストを先に足す（例: `tests/ts/e2e-scn-tier.test.ts`）。
3. **失敗したら、全部を動かし直さない。** 原因を直したあと、失敗した場面だけを、残したリポジトリで `node tests/e2e/scenario.ts` で確かめる。全部の再実行は、配布物を直したときだけ。
4. **同じものを重ねて動かさない。** Actions の e2e（Windows・全部）と実機の通しは、同じ `run.ts`。実機は、手元の環境だけの失敗を疑うときだけ（`doc/dev-guide.md` 4.2）。
5. **mm・rr では動かさない。** 失敗の原因が、検査側（e2e の部品）か、製品側かを、まず切り分けてから直す。

## 3. e2e（Actions）で確かめること

`e2e.yml` が、テスト用の組織で、実際の GitHub と Salesforce に作って削除する。

- Windows: `tests/e2e/run.ts`（`sft project create`・作成結果の確認・Token の漏れの確認・Hello World のリリースと削除・段階の追加）と、シナリオ 13 本（`log-secrets` `manual-delete` `update-secret` `sync-wf` `cross-os` `validate-fail` `metasync-diff` `restart-org` `shared-org` `one-way` `pull` `upgrade` `tier-switch`）。
- macOS: シナリオ `cross-os` と、クライアント側だけの通し（Actions と段階の追加は含まない）。
- **含まないもの**: 中断と再開（`run.ts --interrupt`・`--resume`。指定したときだけ）。
- 実行の前に、無料枠が尽きていないことを確かめる。

## 4. macOS の実機確認

macOS は、単体テストを Mac の `npm run check` で、e2e のクライアント側を `e2e.yml` で確かめている。実機では、次を確かめる（配布物のこれらに関わる部分を変えたとき）。

1. `git pull` のあと `npm ci`・`npm run check`。
2. 固定した版の入ったプロジェクトで、`sft`（起動の準備 → ランチャー）・`sft status`・`sft check`・`sft dryrun`。
3. `sft hook install` のフック（`node` を呼ぶ。macOS の PATH）・`npm run hooks:install`（開発用の pre-commit）。
4. `sft mcp`（Claude Code からの登録と道具）。
5. 改行（LF）・パスの区切り・`code` コマンド（VS Code の PATH）・ブラウザを開く処理（`open`）。

### 4.1 未確認のこと・注意

- フックに記録する Node の場所が、Homebrew の版の入ったパス（`Cellar`）になる問題は、版を含まない場所（`<接頭辞>/bin/node`）に直して記録するようにした（`stableNodePath`。単体テストで確認。2026-12-24 に Mac の実機（Homebrew の Node 26.5.0）で、1.5.0 の `sft hook install` が `NODE_RECORDED='/opt/homebrew/bin/node'` を記録し、PATH に `node` がない環境でも pre-commit が成功することを確認した。Node を実際に更新したときの動きは、リンクの付け替えの模擬までで、未確認）。nvm の場所は、版を外せないので、そのまま記録する（`sft` を起動すれば、フックは入れ直される）。
- npm 12 では、`--json` の出力の形が違う。CI は Node 24（npm 11）のため、この種の違いは、実機の Mac でしか出ない。
- npm 12 では、`npm install -g` のとき、依存の `postinstall` が既定で止められる（`npm warn install-scripts`）。`sft` の `postinstall`（開発用の道具を先に入れておく）も止まるが、`sft` は入り、道具は `sft job` が必要なときに入れるので、実害はない（2026-12-24、Mac の実機・1.5.0）。
- ランチャーの「最後の取得」に、開いた直後は、前回の時刻が出ることがある。
- Java がない Mac では、起動時に警告が出る（VS Code の Apex の機能に必要。`sft` の動きには影響しない）。

## 5. VS Code 拡張機能・MCP

- 拡張機能: Windows と macOS で、サイドバー（状況・項目）・項目を押して画面で実行・実行前の確認・確認の質問・SwitchOrg のダイアログ・実行中は他の項目が押せないこと・中止。VS Code の最低版（1.101）と、最新版の 2 つで確かめる。
- MCP: Claude Code（`claude mcp add`）と VS Code の Copilot の両方で、読むだけの道具が動き、書き込みの道具が確認待ち（終了コード 20）で止まり、拡張機能が通知し、人が押したときだけ画面で実行されること（`doc/design/d20-human-confirmation.md`）。
- 2026-12-24 に Mac の実機（VS Code 1.150・1.5.0）で、Copilot（Agent モード）から MCP を確かめた: `SF-TOOLS（sft）` に接続し、`sft_status` が許可の確認のあとで動き、`sft_push` が確認待ちで止まって依頼の記録が書かれ、push はされなかった。`sft_deploy` は、組織のログインが切れていたため（`expired access/refresh token`）、組織の種類を確認できず、安全側で拒否された（確認待ちまでは進んでいない）。
- **未確認**: Windows の最低版（1.101）・公開した版（`next`・`latest`）の Windows での再確認。

## 6. 公開の直前の確認（チェックリスト）

公開のたびに、次を報告に書きます。

- [ ] 公開する版の番号と、元のコミット
- [ ] `main` の CI（`test-ts.yml`）が緑・`npm run check`・`node tools/docs-stamp.ts --check`・`node tools/docs-gen.ts --check`・`npm run vscode:build`
- [ ] `needs-e2e` の結果（`latest` の gitHead との比較）。要る場合は、成功した実行の名前（`e2e <版>`）と、その `headSha` から `origin/main` までが対象外であること
- [ ] レビューの指摘への対応を、レビュアーが承認している
- [ ] 作業ツリーだけで `version` と `private` を変えた（コミットしない）
- [ ] 公開物の中身（`npm pack`）に、秘密・不要なファイルがない

## 7. やらないこと

- 公開（npm・Marketplace）・Ruleset の変更・rr は、それぞれの回の明示の指示なしに行わない。
- e2e の安全ガード（削除の名前・オーナーの照合）は、緩めない。
