# 公開前の最終テスト

## 1. 目的

公開する版が、利用者の環境（Windows・macOS）で、通しで動くことを、公開の前に確かめる。公開は取り消しにくく、同じ版の番号は二度と使えない。

確かめる項目と、確かめる場所は次のとおり。

| 項目 | 確かめる場所 |
|---|---|
| 単体テスト・型・lint・整形・組み立て | CI（`test-ts.yml`。Windows・macOS・Linux）と、手元の `npm run check` |
| 実際の GitHub・Salesforce での通し（プロジェクトの作成・リリース・削除・段階の増減・一方通行） | Actions の `e2e.yml`（3 章） |
| macOS の実機 | 4 章 |
| VS Code 拡張機能・MCP | 5 章 |

## 2. 進め方

### 2.1 試しの版（`next`）の公開が、先に要る

e2e は、公開済みの sft を入れて動かす（`E2E_SFT`。開発中の `bin/sft.js` では、固定する版が `package-lock.json` に入らず、Actions が動かない）。つまり、**e2e に進むには、試しの版（`1.4.0-dev.N`・タグ `next`）を npm に公開する必要がある**。公開は、その回の明示の指示を TAMAさんからもらってから行う（npm へのログインと 2 段階認証は、TAMAさんの操作。手順は `CLAUDE.md` 1.3.3）。

- 公開するのは試しの版だけ（タグ `next`）。正式版（`latest`）は、全部が済んだあと。
- 公開前の確認: `npm run check`・`npm pack` の中身（`tests/ts/pack-files.txt`）・CI が緑。

### 2.2 手順

| 順 | 内容 | 誰が | 要る許可 |
|---|---|---|---|
| 1 | コードを凍結する（配布物 `src/` `lib/` `templates/` `config/` の変更を、先にまとめる） | Claude | mm は委任済み |
| 2 | 試しの版を公開する | TAMAさん（ログイン・2 段階認証）＋ Claude（手順） | **その回の指示** |
| 3 | e2e を、Actions の `e2e.yml` で手動で動かす（`development`。要否は `node tools/needs-e2e.ts`）。赤なら、全部を動かし直さず、失敗した場面だけを、残したリポジトリで `scenario.ts` で確かめて直す | Claude | 公開ごとに、指示 |
| 4 | macOS の実機確認（4 章） | TAMAさん（Mac の操作）＋ Claude（手順の用意） | — |
| 5 | VS Code 拡張機能・MCP の確認（5 章） | TAMAさん＋ Claude | — |
| 6 | 独立したレビュー（全体）。指摘に対応し、レビュアーが承認するまで「通った」としない | 独立したエージェント | 指示があれば |
| 7 | rr（`development` → `main`）。`CLAUDE.md` 1.3.2 の手順 | Claude | **rr の指示** |
| 8 | 正式版の公開（`latest`）と、拡張機能の配布（`.vsix`・Marketplace・Open VSX。公開者のアカウントの決定が要る） | TAMAさん＋ Claude | **その回の指示** |

### 2.3 e2e の方針

e2e は、長く（約 40 分）、テスト用の組織の Actions の無料枠（月 2,000 分）を使う。**回数を減らし、動かすなら 1 回で通す。**

1. **全部の e2e は、コードを凍結したあと、公開する版で 1 回だけ**動かす。その成功が、rr の条件（`node tools/needs-e2e.ts --last-change` 以降の成功）も満たす。そのあとに配布物を変えたら、やり直し。
2. **動かす前に、手元で、安く確かめる**: `npm run check`（e2e の部品の単体テストを含む）。e2e の検査が実物（雛形・設定）を読むものは、実物に対する単体テストを先に足す（例: `tests/ts/e2e-scn-tier.test.ts`）。
3. **失敗したら、全部を動かし直さない。** 原因を直したあと、失敗した場面だけを、残したリポジトリで `node tests/e2e/scenario.ts` で確かめる。全部の再実行は、配布物を直したときだけ。
4. **同じものを重ねて動かさない。** Actions の e2e（Windows・全部）と実機の通しは、同じ `run.ts`。実機は、手元の環境だけの失敗を疑うときだけ（`doc/dev-guide.md` 4.2）。
5. **mm では動かさない。** 失敗の原因が、検査側（e2e の部品）か、製品側かを、まず切り分けてから直す。

## 3. e2e（Actions）で確かめること

`e2e.yml` が、テスト用の組織で、実際の GitHub と Salesforce に作って削除する。

- プロジェクトの作成（Phase 1〜10）・Hello World のリリースと削除（`sft job` → `sft` → `dryrun` → `push` → PR → `wf-validate` → マージ → `wf-release`）・段階の増減・一方通行（R1・R2・R3）・`update-secret`・`update-workflows`・`metasync`・中断と再開。
- 実行の前に、無料枠が尽きていないことを確かめる（確認コマンドは、メモリの `project_e2e_actions_quota`）。

## 4. macOS の実機確認

CI の macOS は、単体テスト（`test-ts.yml`）と、e2e のクライアント側（`e2e.yml`）を確かめている。実機では、次を確かめる（Mac を使うときに、TAMAさんが操作する。手順は、そのとき Claude が 1 つずつ書く）。

1. `git pull` のあと `npm ci`・`npm run check`（Mac で緑になること）。
2. 固定した版の入ったプロジェクト（force-test-mac）で、`sft`（起動の準備 → ランチャー）・`sft status`・`sft check`・`sft dryrun`。
3. `sft hook install` のフック（`node` を呼ぶ。macOS の PATH）・`npm run hooks:install`（開発用の pre-commit）。
4. `sft mcp`（Claude Code からの登録・道具 7 つ）。
5. 改行（LF）・パスの区切り・`code` コマンド（VS Code の PATH）・ブラウザを開く処理（`open`）。

### 4.1 未確認のこと・注意

- 1〜5 は、2026-12-12〜13 に Mac の実機で確認した（結果は `doc/dev-reference.md` 9.7）。MCP は、Claude Code からの登録・読むだけの道具・`sft_push` が確認待ちで止まることまで確認した（dev.24）。「画面で実行」で commit・push まで通ることは、VS Code の拡張機能が要るため、5 章で確かめる。
- npm 12 では、`--json` の出力の形が違う（`npm view` は配列に包まれ、`npm pack` は名前をキーにしたオブジェクト）。`85775b7` で、`sft` とテストを両方の形に対応させた。CI は Node 24（npm 11）のため、この種の違いは、実機の Mac でしか出ない。
- フックに記録する Node の場所が、Homebrew の版の入ったパス（`Cellar`）になる問題は、版を含まない同じ実体の場所（`<接頭辞>/bin/node`）に直して記録するように修正した（`stableNodePath`。単体テストで確認。Homebrew の実機では、修正後は未確認）。nvm の場所は、版を外せないので、そのまま記録する（`sft` を起動すれば、フックは入れ直される）。
- ランチャーの「最後の取得」に、開いた直後は、前回の時刻が出ることがある。
- Java がない Mac では、起動時に警告が出る（VS Code の Apex の機能に必要。`sft` の動きには影響しない）。

## 5. VS Code 拡張機能・MCP

- 拡張機能: Windows と macOS で、サイドバー（状況・項目）・項目を押して画面で実行・実行前の確認・確認の質問・SwitchOrg のダイアログ・実行中は他の項目が押せないこと・中止。VS Code の最低版（1.101）と、最新版の 2 つで確かめる。
- 2026-12-13 に Mac の実機（VS Code 1.148・拡張機能開発ホスト・force-test-mac・dev.24）で確認した: サイドバー（状況・項目）・端末実行・「画面で実行」・確認の質問・「中止」（組織へ反映されない）。Claude Code が `sft_deploy` を呼ぶと、確認待ち（終了コード 20）で止まり、`mcp-pending.json` に依頼が書かれ、VS Code に通知（「画面で実行」「無視」）が出て、押すと確認の質問が出て、「中止」で中断した。同じ確認を、VS Code 1.101.0（最低版。公式の配布を別の場所に展開して動かした）でも行い、サイドバー・端末実行・画面で実行・確認の質問と中止・依頼の通知がすべて成功した（macOS）。**未確認**: VS Code の Copilot からの MCP（`mcpServerDefinitionProvider`）・Windows の最低版（1.101）での再確認。
- MCP: Claude Code（`claude mcp add`）と VS Code の Copilot の両方で、読むだけの道具が動き、書き込みの道具が確認待ち（終了コード 20）で止まり、拡張機能が通知し、人が押したときだけ画面で実行されること（`doc/design/d20-human-confirmation.md`）。
- Windows は、開発中の版（手元の sf-tools へのリンク）と拡張機能開発ホストで、2026-12-11〜12 に確認した（`doc/dev-reference.md` 9.7）。公開した版（`next`・`latest`）での再確認は、残っている。

## 6. 公開の直前の確認（チェックリスト）

- [ ] `development` の CI が全緑・`npm run check` が通る・`node tools/docs-stamp.ts --check`・`node tools/docs-gen.ts --check`・`npm run vscode:build`
- [ ] e2e（Actions）が、公開する版のコミット以降で成功している（配布物が変わったら、やり直し）
- [x] macOS の実機確認が済んでいる（4 章。2026-12-13。拡張機能の macOS は 5 章）
- [ ] 独立レビューの指摘への対応を、レビュアーが承認している
- [ ] `package.json` の `private` を外す（公開の直前に指示を受けてから）・版の番号の確定
- [ ] 公開物の中身（`npm pack`）に、秘密・不要なファイルがない

## 7. やらないこと

- 公開（npm・Marketplace）・Ruleset の変更・rr は、それぞれの回の明示の指示なしに行わない。
- e2e の安全ガード（削除の名前・オーナーの照合）は、緩めない。
