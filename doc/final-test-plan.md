# 最終テスト計画（公開の前）

> 状態: 下書き（2026-12-11）。TAMAさんの承認で確定する。順序の決定（2026-12-07）: 調整 → VS Code 拡張機能 → **最終テスト** → 公開（一番最後）。調整と拡張機能は、`development` で済んでいる。

## 1. 目的と、確かめ済み・未確認の整理

目的は、公開する版が、利用者の環境（Windows・macOS）で、通しで動くことを、公開の前に確かめること。公開は取り消しにくく、同じ版の番号は二度と使えない。

| 項目 | 状態 | 根拠 |
|---|---|---|
| 単体テスト・型・lint・整形・組み立て（719 件） | 済み（3 OS で緑） | CI `test-ts.yml`（最新の `development`） |
| 実機の Windows での通し | **済み**（179 件成功・0 件失敗。`1.4.0-dev.18`・コミット 55eab56。2026-12-12） | `doc/dev-reference.md` 9.7 |
| そのあとの変更（`status`・`menu`・`mcp`・`--events`・D20・core のフォルダ移動・コードレビューの修正・TSDoc 化・R4） | **済み**（Actions の e2e が、Windows・macOS とも成功。試しの版 `1.4.0-dev.18`・タグ `next`・コミット 76f6c0f。2026-12-11） | e2e `e2e.yml` の run 48790512711 |
| 公開する版の e2e（独立レビューの対応・npm 12 の修正のあと。**1 回で成功**） | **済み**（Windows・全部＋macOS・クライアント側とも成功。`1.4.0-dev.19`・タグ `next`・コミット bd2e9f3。2026-12-12） | e2e `e2e.yml` の run 48928790502 |
| VS Code 拡張機能（Windows・VS Code の 1 つの版） | 済み（手動） | `doc/design/vscode-extension-plan.md` |
| MCP（Claude Code・VS Code の Copilot） | 済み（Windows。手動） | `doc/design/mcp-design.md` |
| `sft_push` の確認待ち（SEC-1 の修正後。Copilot → 通知 →「画面で実行」） | **済み**（Windows。2026-12-12）。呼んだだけでは push されず、「画面で実行」で `-m` のファイルのメッセージが渡って commit・push まで通った（PR は出していない） | 本書 6 章 |
| macOS（`sft` の本体・フック・MCP の読むだけの道具） | **済み**（実機。2026-12-12） | 本書 5.1 |
| macOS（拡張機能・MCP の登録と書き込みの道具・e2e の実機） | **未確認**（e2e の Actions は、macOS のクライアント側が成功） | 本書 5.2 |
| `main` の Ruleset の必須チェック名 | **変更済み**（`TypeScript（ubuntu-latest・windows-latest・macos-latest）`。2026-12-12） | `CLAUDE.md` 1.3.2 |

## 2. 進め方（順序）

### 2.1 試しの版（`next`）の公開が、先に要る

e2e は、公開済みの sft を入れて動かす（`E2E_SFT`。開発中の `bin/sft.js` では、固定する版が `package-lock.json` に入らず、Actions が動かない）。つまり、**e2e に進むには、試しの版（`1.4.0-dev.N`・タグ `next`）を npm に公開する必要がある**。これは公開にあたるので、**その回の明示の指示を TAMAさんからもらってから行う**（npm へのログインと 2 段階認証は、TAMAさんの操作）。

- 公開するのは試しの版だけ（タグ `next`。`latest` には載せない）。正式版（`latest`）は、全部が済んだあと。
- 公開前の確認: `npm run check`・`npm pack` の中身（`tests/ts/pack-files.txt`）・CI が緑。

### 2.2 手順

| 順 | 内容 | 誰が | 要る許可 |
|---|---|---|---|
| 1 | 調整の残りのうち、e2e を要するもの（R1 `project verify`・`runMetasync` の分割、R4 `SF_TOOLS_BRANCH` の残骸）を、**公開の前に**直す（直したあと、同じ e2e で確かめる） | Claude | mm は委任済み |
| 2 | 試しの版を公開する | TAMAさん（ログイン・2 段階認証）＋ Claude（手順） | **その回の指示** |
| 3 | e2e を、Actions の `e2e.yml` で手動で動かす（`development`。対象のパスが `main` との差分にあるか: `node tools/needs-e2e.ts`）。赤なら、**全部を動かし直さず**、失敗した場面だけを、残したリポジトリで `scenario.ts` で確かめて直す（e2e の方針の 2.3）。版を上げた公開と全部の再実行は、直したものが配布物のときだけ | Claude | 試しの版の公開ごとに、指示 |
| 4 | （省く）実機の Windows の通しは、Actions の e2e（Windows・全部）と同じ `run.ts` なので、重ねて動かさない（4 章） | — | — |
| 5 | **macOS の実機確認**（5 章） | TAMAさん（Mac の操作）＋ Claude（手順の用意） | — |
| 6 | VS Code 拡張機能・MCP の確認（6 章） | TAMAさん＋ Claude | — |
| 7 | 独立したレビュー（全体）。指摘に対応し、レビュアーが承認するまで「通った」としない | 独立したエージェント | 指示があれば |
| 8 | `main` の Ruleset `protect-main` の必須チェックを、`TypeScript（ubuntu-latest）`・`TypeScript（windows-latest）`・`TypeScript（macos-latest）` に変える | TAMAさんの確認のうえ | **GitHub の設定。確認が要る** |
| 9 | rr（`development` → `main`）。`CLAUDE.md` 1.3.2 の手順 | Claude | **rr の指示** |
| 10 | 正式版の公開（`latest`）と、拡張機能の配布（`.vsix`・Marketplace・Open VSX。公開者のアカウントの決定が要る） | TAMAさん＋ Claude | **その回の指示** |

### 2.3 e2e の方針（無料枠は月 2,000 分。2026-12-12 の時点で、12 月は 1,085 分を使用）

e2e は、長く（約 40 分）、テスト用の組織の無料枠を使う。**回数を減らし、動かすなら 1 回で通す。**

1. **全部の e2e は、コードを凍結したあと、公開する版で 1 回だけ**動かす。その成功が、rr の条件（`node tools/needs-e2e.ts --last-change` 以降の成功）も満たす。そのあとに配布物（`src/` `lib/` `templates/` `config/`）を変えたら、やり直し。変えるものは、先にまとめる。
2. **動かす前に、手元で、安く確かめる**（無料枠を使わない）: `npm run check`（e2e の部品の単体テストを含む）。e2e の検査が、**実物（雛形・設定）を読む**ものは、実物に対する単体テストを先に足す（例: `tests/ts/e2e-scn-tier.test.ts`）。
3. **失敗したら、全部を動かし直さない。** 原因を直したあと、失敗した場面だけを、残したリポジトリで `node tests/e2e/scenario.ts` で確かめる。全部の再実行は、配布物を直したときだけ。
4. **同じものを重ねて動かさない。** Actions の e2e（Windows・全部）と実機の通しは、同じ `run.ts`。実機は、Actions で見えない問題（手元の環境だけの失敗）を疑うときだけ。
5. **mm では動かさない**（これまでどおり）。失敗の原因が、検査側（e2e の部品）か、製品側かを、まず切り分けてから直す。

## 3. e2e（Actions）で確かめること

`e2e.yml` が、テスト用の組織で、実際の GitHub と Salesforce に作って削除する（1 回で、テスト用の組織の無料枠を約 40 分ぶん使う）。

- プロジェクトの作成（Phase 1〜10）・Hello World のリリースと削除（`sft job` → `sft` → `dryrun` → `push` → PR → `wf-validate` → マージ → `wf-release`）・段階の増減・一方通行（R1・R2・R3）・`update-secret`・`update-workflows`・`metasync`・中断と再開。
- **今回の e2e で、初めて新しいコードで確かめるもの**: core のフォルダ移動（読み込みの経路）・コードレビューの修正（`metasync` の後始末・`key-file` の削除範囲・ロックの回収）・`status`・`menu`（`--json`）・`--events`・`mcp` が、実際のプロジェクトで壊れていないこと。
- 枠が尽きていないこと（確認コマンドは、メモリの `project_e2e_actions_quota`）。

## 4. 実機の Windows の通し（省く。2026-12-12）

> Actions の e2e（Windows・全部）と同じ `run.ts` のため、重ねて動かさない（2.3 の 4）。2026-12-12 に 1 回動かし、179 件成功（dev.18・55eab56）。手元の環境だけの失敗を疑うときの手順として、残す。

- `tests/e2e/run.ts --layout 3`。公開した試しの版を `E2E_SFT` に指定する。gh は、鍵一式の `E2E_GH_USER` のトークンで動かす。PATH に `C:/Git/usr/bin` を足す。
- 合格の基準: 失敗 0 件（前回は 180 件成功）。

## 5. macOS の実機確認（未確認の最大の穴）

CI の macOS は、単体テストだけを確かめている。実機では、次を確かめる（Mac を使うときに、TAMAさんが操作する。手順は、そのとき Claude が 1 つずつ書く）。

1. `git pull` のあと `npm ci`・`npm run check`（Mac で緑になること）。
2. 固定した版の入ったプロジェクト（force-test-mac）で、`sft`（起動の準備 → ランチャー）・`sft status`・`sft check`・`sft dryrun`。
3. `sft hook install` のフック（`node` を呼ぶ。macOS の PATH）・`npm run hooks:install`（開発用の pre-commit）。
4. `sft mcp`（Claude Code からの登録・道具 7 つ）。
5. 改行（LF）・パスの区切り・`code` コマンド（VS Code の PATH）・ブラウザを開く処理（`open`）。

### 5.1 確認の記録（2026-12-12）

環境: macOS 27.2.1（arm64）・Node 26.5.0・npm 12.2.3・Salesforce CLI 2.144.6・git 2.54.0。プロジェクトは force-test-mac（固定 `1.4.0-dev.17`。`status`・MCP は、一時的に `1.4.0-dev.18` にして確かめ、元に戻した。全体の `sft` は `1.4.0-dev.18`）。

| 項目 | 結果 | 確かめたこと |
|---|---|---|
| 1 | 成功（修正あり） | 最初は失敗。npm 12 は `--json` の出力の形が違い、テスト 3 件が失敗し、「新しい版があります」のお知らせが出なかった。`85775b7` で修正（実際の npm 12 で、修正前は出ず、修正後は出ることを確認。CI は 3 OS とも成功） |
| 2 | 成功 | 認証切れの検知 → ログインし直し → VS Code の起動 → ランチャー・`status --json`・`check`・`dryrun`（テスト 1 件成功）・終了時のログの後始末 |
| 3 | 成功 | 起動の準備で、シェル版の古いフックが入れ直された。`pre-commit`・`pre-push` は、通常の PATH と、`/usr/bin:/bin` だけの PATH（画面のある Git アプリの想定）で成功。開発用の `pre-commit` は、使い捨ての複製で、整形と、一部だけのステージの拒否を確認 |
| 4 | 一部 | `sft mcp` の起動・道具 7 つ・読むだけの道具（`sft_status`・`sft_check`・`sft_pr_status`）。Claude Code からの登録と、書き込みの道具は、未確認（5.2） |
| 5 | 成功 | `sft` が書いたファイルは LF（11 ファイル）・`code` で VS Code が開く・ブラウザでリリース状況の画面が開く |

### 5.2 残りと、気づいたこと

- **未確認:** MCP の Claude Code からの登録（この Mac に `claude` コマンドがない）・書き込みの道具の確認待ち（公開済みの `1.4.0-dev.18` には、`sft_push` が確認なしで push まで進む欠陥があり、修正 `abf387d` は未公開。**修正の入った版で確かめる。それまで、dev.18 の MCP を登録しない**）。
- フックに記録する Node の場所が、版の入ったパス（`/opt/homebrew/Cellar/node/26.5.0/bin/node`）。Node を更新すると、PATH に Homebrew がないアプリからのコミット・プッシュが止まる見込み（未確認。`sft` を起動すれば、フックは入れ直される）。
- ランチャーの「最後の取得」に、開いた直後は、前回の時刻が出ることがある。
- この Mac には Java がなく、起動時に警告が出る（VS Code の Apex の機能に必要。`sft` の動きには影響しない）。

## 6. VS Code 拡張機能・MCP

- 拡張機能: Windows と macOS で、サイドバー（状況・項目）・端末実行・「画面で実行」・確認の質問・中止。VS Code の最低版（1.101）と、最新版の 2 つで確かめる。
- MCP: Claude Code（`claude mcp add`）と VS Code の Copilot の両方で、読むだけの道具が動き、書き込みの道具が確認待ち（終了コード 20）で止まり、拡張機能が通知し、人が押したときだけ画面で実行されること（D20）。

## 7. 公開の直前の確認（チェックリスト）

- [ ] `development` の CI が全緑・`npm run check` が通る・`node tools/docs-stamp.ts --check`・`node tools/docs-gen.ts --check`・`npm run vscode:build`
- [x] e2e（Actions）が、公開する版のコミット以降で成功している（`1.4.0-dev.19`・bd2e9f3・run 48928790502。2026-12-12。配布物が変わったら、やり直し）
- [ ] macOS の実機確認が済み（大部分は済み: 5.1。残りは 5.2）。実機の Windows の通しは、2026-12-12 に成功済み・以後は省く
- [x] 独立レビューの指摘への対応を、レビュアーが承認している（2026-12-12・abf387d。`doc/code-review-20261211.md` 6 章）
- [ ] `package.json` の `private` を外す（公開の直前に指示を受けてから）・版の番号の確定
- [x] Ruleset の必須チェック名を変えた（2026-12-12）
- [ ] 公開物の中身（`npm pack`）に、秘密・不要なファイルがない

## 8. やらないこと

- 公開（npm・Marketplace）・Ruleset の変更・rr は、それぞれの回の明示の指示なしに行わない。
- e2e の安全ガード（削除の名前・オーナーの照合）は、緩めない。
