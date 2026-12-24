# SF-TOOLS 開発リファレンス

> **本書の位置づけ:** `CLAUDE.md` のルールを補う「地図」と「記録」です。**仕様の正本は各ファイルの冒頭コメント**で、ここには写しません（食い違ったらコードが正）。

---

## 1. 構成

| 場所 | 役割 |
|---|---|
| `bin/sft.js` → `src/launch.ts` | 入口。版を固定したプロジェクトなら、中の版へ引き継ぐ |
| `src/cli.ts`・`src/commands/` | サブコマンドの振り分け（表は `commands/index.ts`。1 コマンド 1 ファイル） |
| `src/core/` | 判断の本体。外との出入りは `Toolbox` と `*-deps` の引数で受け取る |
| `src/io/` | 外との出入り（コマンドの実行は `io/run.ts` だけ） |
| `src/ui/` | 端末の入力（ランチャー・確認・キー） |
| `lib/*.js` | 子プロセスで動かす部品（`apexlog`・`metasync`・`typecheck`） |
| `config/`・`templates/` | 表と、`force-*` に置く雛形 |
| `tests/ts/`・`tests/e2e/`・`tools/` | 単体テスト・実環境の検証・開発の道具 |

境界の決まりは `CLAUDE.md` 2.1 で、`tests/ts/boundary.test.ts` が検査します。

## 2. コマンドと本体

| コマンド | 本体（`src/core/`） |
|---|---|
| `sft`（引数なし） | `start.ts`・`log-session.ts`、メニューは `ui/launcher.ts` |
| `job` / `switch-org` | `job.ts` / `switch-org.ts` |
| `pull` | `pull.ts`・`pull-select.ts`（一覧は `lib/metasync.js list`。設計: `doc/design/sft-pull-design.md`） |
| `check` / `push` / `pr` | `check.ts`・`check-targets.ts` / `push.ts` / `pr.ts` |
| `dryrun` / `release` / `deploy` | `release.ts` / `release.ts` / `deploy.ts` |
| `doctor` / `hook` | `doctor.ts` / `hook.ts`・`hook-install.ts` |
| `log` | `log-*.ts` |
| `metasync` | `metasync.ts`（段階を順に呼ぶだけ）・`metasync-context.ts`（共有の状態・後始末）・`-source.ts`・`-detect.ts`・`-retrieve.ts`・`-plan.ts`・`-sync.ts`（部品は `lib/metasync.js`） |
| `project create` | `project-create.ts`・`create-setup.ts`（Phase 1〜5）・`create-connect.ts`（6〜10）・`create-state.ts`・`eca.ts` |
| `project status` / `verify` / `reconnect` | `project-status.ts`・`diag.ts` / `project-verify.ts`・`verify-*.ts` / `project-reconnect.ts` |
| `project add-tier`・`remove-tier` / `upgrade` | `project-tier.ts` / `project-upgrade.ts` |
| `project update-secret` / `update-workflows` | `update-secret.ts` / `update-workflows.ts` |
| `admin test-types` | `test-types.ts`（部品は `lib/typecheck.js`） |
| `update-cli` | `update-cli.ts`（全体の sft の入れ替えは `self-update.ts`） |
| `status` / `menu` / `mcp` / `version` | `shared/launcher-status.ts`・`commands/status.ts` / `commands/menu.ts` / `shared/mcp.ts`・`io/mcp-server.ts` / `commands/version.ts` |
| `ci <手順>`（ワークフロー専用） | `ci-*.ts`・`promote-check.ts`・`promote.ts` |

`ci` の引数と終了コードは、版をまたいで変えません（古い雛形のワークフローが呼ぶため）。

## 3. 共通の仕組み

| 仕組み | 場所と要点 |
|---|---|
| 終了コード | `exit-codes.ts`: 0 成功・1 失敗・20 AI 操作の確認待ち・130 中断 |
| 文書の生成 | `tools/docs-gen.ts`: `Command`・`EXIT` から `doc/reference/commands.md`（全部を生成）と、文書の中の `gen:` の枠を作る。`--check`（テストも検査）・`--update`・`--list`。設計は `doc/design/docs-generation-design.md`。API リファレンスは `npm run docs:api`（TypeDoc。`typedoc/` に分けてある） |
| ログ | `log-box.ts`。成否は終了コードで判断。ファイルに残すのは `log-box.ts` を通すコマンドだけ（失敗時は `[ENV]` の版の行も）。|
| 伏せ字 | `mask.ts`・`lines.ts`。知っている形だけを伏せる。秘密を含みうる外部コマンドの出力は記録しない（毎日のコマンドのログは `screenOnly` = 画面に出した行だけ。ほかの `fileLoggedBox` は伏せ字を通して書く） |
| 外部コマンド | `io/run.ts`（非同期・シェルを通さない）・`io/resolve.ts`（Windows の `.cmd`） |
| 確認と入力 | `ui/confirm.ts`・`ui/prompt.ts`・`io/keys.ts` |
| AI 操作 | `SF_TOOLS_AI=1`・`SF_TOOLS_ANSWERS`（`ai-answers.ts`。設計は `doc/design/ai-operation-design.md`） |
| 版の固定と引き継ぎ | `delegate.ts`・`io/pinned-project.ts`（`SFT_DELEGATED`） |
| 版の知らせ | `new-version.ts`・`cli-update-notice.ts`（`SFT_NO_UPDATE_CHECK=1` で省く） |
| 起動のとき、`main` の版が違えば、作業中のブランチに `main` を取り込む | `work-branch-sync.ts`（`launch.ts` が呼ぶ） |
| パソコンの sft を、固定した版にそろえる | `self-update.ts`（`sft` の起動と `project upgrade` の終わり。`SFT_NO_SELF_UPDATE=1` で止める） |

## 4. 共有環境の保護（落とさないこと）

- 本物の GitHub Actions（`org.ts` の `isRealGithubActions`。`GITHUB_ACTIONS=true` だけでは認めない）の外では、予約名（`prod`・`staging`・`develop`・`main`。`branches.ts` の `RESERVED_ORG_ALIASES`）への検証・リリースを中断する。
- 名前を変えた本番も止めるため、組織の種類も確かめる。本番と、種類を確認できない組織は中断する。
- 別の名前で接続した共有の組織も止めるため、組織 ID を GitHub の Variable `SF_ORG_ID_*` と比べる（`org.ts` の `isSharedOrg`・`orgLocalReleaseCheck`。読めなければ、警告して、名前と種類だけで判定する）。`admin test-types` も同じ。
- `deploy` も同じ拒否をする（確認の質問より**前**）。`log` で拒否するのは、主に `log pull`・`log start` と自動の取得（`stop`・`status`・`summarize`・`auto` は同じではない）。
- 一方通行のリリースの規則の定義は `doc/design/one-way-promotion-design.md`（判定は `promote.ts`。実際の動きはコードが正）。
- 管理者向けのコマンドは、診断や調査より先に、警告と確認（Y/N/q）を出してから進む（`CLAUDE.md` 2.4。`src/core/project/admin-gate.ts`。順番は `tests/ts/project/admin-gate.test.ts` が確かめる）。ただし、読み取りだけの `project status` と `update-workflows --check` は、警告も確認もない。

## 5. テスト

```powershell
npm test
```

```powershell
node --test tests/ts/daily/release.test.ts
```

```powershell
npm run check
```

- `npm run check` は CI と同じ（型・書き方・組み立て・テスト）。
- 外部の応答は `tests/ts/fake-toolbox.ts` で決める。
- 公開物の中身は `tests/ts/pack-files.txt` と完全一致させる（`pack.test.ts`）。
- 雛形のワークフローは `workflow-templates.test.ts`、`e2e.yml` は `e2e-workflow.test.ts` が検査する。
- 実環境の確認は e2e（`doc/dev-guide.md` 4 章）。

## 6. 変えたら一緒に直すもの

| 変えたもの | 直すもの |
|---|---|
| 冒頭コメント | `node tools/docs-stamp.ts --diff <文書>` で読み直し、`--update <文書>` |
| 新しいコマンド | `commands/index.ts`・`doc/doc-stamps.txt`（印がないとテストが失敗）・`site/reference/` |
| 雛形のジョブ名 | `requiredStatusCheckNames`（`branches.ts`）と、既存の `force-*` の Ruleset |
| `.github/workflows/test-ts.yml` のジョブ名 | SF-TOOLS の Ruleset `protect-main`（9.5） |
| `sft project create` の質問の順番 | `tests/e2e/run-input.ts` |
| 公開物のファイル | `package.json` の `files`・`tests/ts/pack-files.txt` |
| e2e の対象のパス | `tools/needs-e2e.ts`（正本） |

## 7. 調べるときのコマンド

```powershell
gh run list --branch development --limit 5
```

```powershell
node tools/needs-e2e.ts
```

```powershell
node tools/docs-stamp.ts --list
```

## 8. force-* のローカルの構成

```
{作業フォルダ}/                   ← ~/sft-work（SFT_WORK_DIR で変更可）。sft project create・sft job は、どこで実行してもここに作る。sft project の保守は、どこで実行しても admin/force-XXXX へ移って動く（core/project/admin-place.ts。update-workflows は除く）
├── admin/                        ← 管理者用（force-XXXX のクローンと、途中の状態 .sf-init-XXXX.env / .progress）
└── {ジョブ名}/force-XXXX/        ← sft job が作る（VS Code で開く単位）
    ├── sf-tools/package.json     ← sft の版の固定（package-lock.json も記録する。node_modules/ は記録しない）
    ├── sf-tools/config/          ← metadata.txt・branches.txt
    ├── sf-tools/release/         ← ブランチごとの deploy-target.txt・remove-target.txt
    ├── sf-tools/logs/            ← 記録（git の対象外）
    └── .git/hooks/               ← pre-commit・pre-push（node で `sft hook run` を呼ぶ数行）
```

ホームの下: `~/.sf-jwt/<リポジトリ名>/`（JWT の鍵と証明書）・`~/.sf-tools-upgrade.lock`（`update-cli` と、全体の sft の入れ替えの排他）・`~/.sft-self-update-failed`（入れ替えに失敗した記録）。

## 9. 開発・リリース

### 9.1 ブランチと配布

- 作業は `development`。`main` へは PR 経由。
- 利用者が受け取るのは npm の版。公開（`npm publish` など）と、`package.json` の `private` を外すのは、その回の指示を受けてから（`CLAUDE.md` 1.1）。
- 公開した直後は、取得できるようになるまで遅れることがある。使う前に、tarball が取れることを確かめる。

### 9.2 試しの版

公開の試しの版はタグ `next`。`force-*` は `sft project upgrade <版>` で固定して試す。

### 9.3 rr と安定版の公開の前の確認

| 確認 | 方法 |
|---|---|
| CI | `development` の最新のコミットで `test-ts.yml` が緑 |
| e2e（rr では不要。安定版の公開の前） | 要否・試す版・成功の確かめ方は `CLAUDE.md` 1.3.3 |

未公開の変更は Actions の e2e（公開版を使う）では確かめられないため、必要なら、公開してから動かすか、手元の `run.ts`（作業ツリーの版）で確かめる。

### 9.4 リリース（rr）

手順は `CLAUDE.md` 1.3.2。

### 9.5 ガードレール

- SF-TOOLS の `main` は Ruleset `protect-main`（削除禁止・強制プッシュ禁止・PR 必須・必須チェック）。
- 必須チェックは `TypeScript（ubuntu-latest）`・`TypeScript（windows-latest）`（`test-ts.yml` の `check`）。ジョブ名を変えるときは、Ruleset も合わせる（変える前にユーザーに確認する）。
- e2e は必須チェックにしない（動かない PR が永久に止まるため）。
- `force-*` の Ruleset の必須チェックは**ジョブ名だけ**（`デプロイ検証`・`順序チェック`）。`ワークフロー名 / ジョブ名` で登録すると PR が永久に止まる。

### 9.6 e2e

使い方は `doc/dev-guide.md` 4 章。仕様の正本は `tests/e2e/*.ts` の冒頭コメント。

### 9.7 検証済み環境の記録

**「検証済み」と書くのは、実際に動かした環境だけ。** `README.md` と `site/guide/install.html` の「動作環境」は、ここに合わせる。`run.ts` が最後に出す 1 行を、成功したら追記する。

| OS | Node | sft の版 | SF-TOOLS のコミット | 日付 | 結果 |
|---|---|---|---|---|---|
| Windows・macOS（GitHub Actions の `e2e.yml`） | 24 | 1.4.3-dev.19 | a3774f1 | 2026-12-20 | e2e 102 件成功 / 0 件失敗（1 層）とシナリオ 12 本が成功（Windows）・クライアント側 42 件成功（macOS）。テスト用の組織は GitHub Team（main・staging に Ruleset あり） |
| Windows・macOS（GitHub Actions の `e2e.yml`） | 24 | 1.4.4-dev.2 | 57eeaf1 | 2026-12-20 | e2e 102 件成功 / 0 件失敗（1 層）とシナリオがすべて成功（Windows）・クライアント側 42 件成功（macOS） |
| Windows・macOS（GitHub Actions の `e2e.yml`） | 24 | 1.4.2-dev.15 | 8cc0ce5 | 2026-12-18 | e2e 全部とシナリオ 10 本が成功（Windows）・クライアント側が成功（macOS）。この内容を 1.4.2（`latest`）として公開（`gitHead` は記録されていない） |
| macOS 27.2.1（実機・arm64。Mac mini M4） | 26.5.0（npm 12.2.3） | 1.5.0 | 6f21026 | 2026-12-24 | `npm run check` が成功（1035 件。成功 1027・失敗 0・スキップ 8）。`sft hook install` が、版を含まない Node の場所（`/opt/homebrew/bin/node`）を記録し、PATH に `node` がない環境の pre-commit が成功。`npm install -g` で `postinstall` が止められる（npm 12。実害なし）。VS Code 1.150 の Copilot（Agent）から MCP が動く（読む道具・`sft_push` の確認待ち） |
| macOS 27.2.1（実機・arm64。Mac mini M4） | 26.5.0（npm 12.2.3） | 1.4.0-dev.17（`status` は dev.18・MCP は dev.24 で確認） | b69abda | 2026-12-12〜13 | `npm run check` が成功（761 件。npm 12 の出力の形の不具合は 85775b7 で修正）。force-test-mac で、起動・ログイン・ランチャー・`status`・`check`・`dryrun`（組織は Developer Edition）・フック（通常の PATH と、Homebrew のない PATH）・改行（LF）・`code`・ブラウザの起動が成功。MCP は、Claude Code から読むだけの道具が動き、`sft_push` が確認待ち（終了コード 20）で止まり、何も push されなかった。VS Code 1.148・1.101.0（最低版）の拡張機能（サイドバー・端末実行・画面で実行・確認の質問と中止・MCP の依頼の通知）が成功。e2e の通しは、実機の macOS では動かしていない |
| Windows 11（実機） | 24.14.0 | 1.4.0-dev.18 | 55eab56 | 2026-12-12 | e2e 3 層: 179 件成功 / 0 件失敗（63 分 43 秒） |
| Windows 11（実機） | 24.14.0 | 開発中の版（手元の SF-TOOLS へのリンク） | - | 2026-12-11〜12 | MCP: Claude Code 2.1.332 から、読むだけの道具が動き、`sft_deploy` が確認待ちで止まった。VS Code の拡張機能（拡張機能開発ホスト・Copilot）で、MCP の自動登録・確認待ちの通知・「画面で実行」・`sft_push` の commit と push まで確認（force-test-ts・組織は tama-dev。出典: 2026-12-11〜12 の作業記録。コミットは記録していない） |
| Windows・macOS（GitHub Actions の `e2e.yml`） | 24 | 1.4.0-dev.18 | 76f6c0f | 2026-12-11 | e2e 全部とシナリオ 10 本が成功（Windows）・クライアント側が成功（macOS） |
| Windows 11（実機） | 24.14.0 | 1.4.0-dev.17 | f96a0c2 | 2026-12-07 | e2e 3 層: 180 件成功 / 0 件失敗（64 分 48 秒） |
| Windows 11（実機） | 24.14.0 | 1.4.0-dev.17 | - | 2026-12-07 | シナリオ 10 本が成功（2 層）。2 層の通しは 145 件成功 |
| GitHub Actions（`windows-latest`・`macos-latest`） | 24 | `next` | 4227cea | 2026-12-07 | Windows の通しとシナリオ 10 本・macOS のクライアント側が成功 |
| Windows・macOS・Linux（GitHub Actions の `test-ts.yml`） | 24 | — | 267ba99 | 2026-12-07 | 型・書き方・組み立て・テストが成功 |

Linux をクライアントとして使うことは、未検証。

### 9.8 文書サイト（`site/`）

- 手書きの静的な HTML（ビルドなし）。ページの一覧の正本は `site/assets/site.js` の `NAV`。
- 見出しの番号は `site.js` が付けるので、手で書かない。階層を飛ばさない。
- `main` に `site/` の変更が入ると、`pages.yml` が公開する（`https://tama-create.github.io/sf-tools/`）。
- `tests/ts/site.test.ts` が、目次の登録漏れ・リンク切れ・古い呼び方の残り・実在しない `sft` のサブコマンドを検査する。表示の崩れは、ブラウザで開いて確かめる。
- 文書の階層の決まりは `doc/doc-style.md`。
