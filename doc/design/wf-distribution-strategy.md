# WF 配布・更新戦略

> **位置づけ:** 設計書（作った時点の考え方と理由）。実際の動きの正本は、`templates/` のワークフローと `src/` の冒頭コメントです。

## 1. 背景

`force-XXXX` 側に設置する WF（`wf-validate.yml` / `wf-release.yml` など）は、**セルフコンテインド WF**（reusable workflow を呼ばず、起動の条件・ジョブ・ステップを、各ファイルに直接書く形式）であり、`sft project create` が `sf-tools/templates/` からコピーして配布する。

リリース・検証・メタ同期の処理の中身は、WF に書かず、`sft ci <手順>`（`src/core/ci/`）・`sft release`・`sft metasync` に置く。sft は、各プロジェクトの `sf-tools/package.json` に版を固定し、WF が `npm ci` で入れる（2.1）。

`sft project create` は、新しいリポジトリを作るときに、雛形をコピーするだけである。実運用開始後に WF を変更・追加・削除する必要が生じた場合（不具合の修正・安全対策など）、作成済みの全プロジェクトへ反映する手段として、専用コマンド `sft project update-workflows` を用意している。

---

## 2. アーキテクチャ方針

```
sf-tools（テンプレートの正本）
└── templates/.github/workflows/
    ├── wf-validate.yml   ← セルフコンテインド（ジョブ・ステップを内包。処理の中身は sft）
    ├── wf-release.yml    ← 同上
    ├── wf-metasync.yml   ← 同上
    └── wf-sequence.yml   ← 同上

force-XXXX（各プロジェクト）
└── .github/workflows/
    ├── wf-validate.yml  ← sft project create 時に templates/ からコピー。以後は sft project update-workflows で更新
    ├── wf-release.yml   ← 同上
    └── ...
```

- WF の正本は `sf-tools/templates/.github/workflows/` に一元管理する
- `sft project create` は `sf-tools/templates/` からそのままコピーして配布する（WF にはプレースホルダーの置換はない。置換するのは `sfdx-project.json` の `__REPO_NAME__` だけ）
- WF が動かす sft は、プロジェクトの `sf-tools/package.json`・`package-lock.json` に固定した版である。したがって、sft の修正がプロジェクトに届くのは、`sft project upgrade` で版を上げて PR で入れたとき
- WF 自体の変更（secrets の追加削除、job 構造変更、不具合の修正など）も、自動では届かない。`sft project update-workflows` で反映する（4 章）

### 2.1 各 WF と sft の関係

| WF（Actions の画面での名前） | 役割 | ジョブ名 | concurrency |
|---|---|---|---|
| `wf-validate.yml`（`[validate] デプロイ前検証`） | PR の作成・更新で、一方通行の積み重ね（`sft ci promote-check --only stack`）を確かめ、`sft release` を検証モードで実行し、結果を PR にコメント | `デプロイ検証` | なし |
| `wf-sequence.yml`（`[sequence] マージ順序チェック`） | main / staging への PR で、一方通行の順序・環境ブランチ（`sft ci promote-check --only sequence`）を確認 | `順序チェック` | なし |
| `wf-release.yml`（`[release] デプロイ`） | PR のマージで、一方通行の決まり（`sft ci promote-check`。最後の守り）を確かめてから、マージ先の組織へ `sft release --release` でリリースし、リリースの印（commit status）を付ける。手動の実行はない | `リリース実行` | `release-<マージ先>`（`queue: max`） |
| `wf-metasync.yml`（`[metasync] メタ同期`） | 定期・手動で、main の組織のメタデータを `sft metasync` で main に同期 | `メタデータ同期` | `metasync` |

- concurrency は、どれも `cancel-in-progress: false`（実行中のものは取り消さない）。詳細は各 WF の冒頭コメント
- sft の入れ方: 各 WF が `npm ci --prefix sf-tools --ignore-scripts` で、固定した版を入れ、環境変数 `SFT`（入口 `bin/sft.js` の絶対パス）で呼ぶ。PR の先端のコミットの確認（一方通行）は、そのコミットの `sf-tools/package.json` の版の sft も入れて動かし、組織にログインする前に終える
- Secret `PAT_TOKEN` は、`wf-metasync` のチェックアウトと push に使う（main の Ruleset のバイパスのため）。一方通行の確認とリリースの印は、自動の `GITHUB_TOKEN`（権限: `statuses`・`actions`・`pull-requests` の読み取り、wf-release は `statuses: write`）を使う
- 必須チェック: force-* の Ruleset（`protect-main` / `protect-staging` / `protect-develop`）に登録するのは、ジョブ名だけ（main / staging は `デプロイ検証`・`順序チェック`、develop は `デプロイ検証` だけ。正本は `src/core/shared/branches.ts` の `requiredStatusCheckNames` / `requiredStatusCheckNamesFor`）。`ワークフロー名 / ジョブ名` の形では、永久に満たされない。`wf-release.yml` のジョブ名 `リリース実行` は、必須チェックと重ねない。各ワークフローのジョブは 1 つ（Actions の料金はジョブごとに 1 分単位で、判定を別のジョブにすると 10 秒でも 1 分かかる）

---

## 3. 方針

- WF の自動同期は **しない**。`sft`（引数なし） などの日常の流れに入れると、ユーザーの意思に関係なく `.github/workflows/` が書き換わるため不適切
- 専用コマンド `sft project update-workflows` を、管理者が、必要なときに、手動で実行する
- ワークフローの更新は、通常の変更と同じく、ブランチ → PR → レビュー → マージの道を通す
  - 作業用ブランチは、`sft job` で、ジョブ名 `system-日付`（例: `system-20261006`）として作る
  - 固定の `system` ブランチは、**あらかじめ作らない**（`sft job` は同名のブランチを拒否する。長く残るブランチは `main` から遅れる）

---

## 4. `sft project update-workflows` の仕様

### 4.1 責務

| 対応する | 対応しない |
|---|---|
| `sf-tools/templates/` との差分表示 | 自動コミット・プッシュ |
| ユーザー確認後にコピー | 日常のコマンドからの自動実行 |
| `--remove` フラグ付き削除（雛形から廃止されたファイルだけ） | バージョン管理（`sft project upgrade` の役目） |
| `--check`（差分の有無だけを調べる） | 雛形にないファイルの自動削除 |

### 4.2 処理フロー

```
実行: sft project update-workflows [--check] [--remove <filename>]

通常実行:
  1. force-* のフォルダか、雛形のフォルダがあるか、環境ブランチ（branches.txt のブランチ。HEAD がブランチでない場合も）でないかを確認
  2. 冒頭に、警告 + [Y/N/q] 確認（--check は、何も変更しないため、表示しない。GITHUB_ACTIONS=true でも省略しない）
  3. 雛形の .github/workflows/ と、プロジェクトの .github/workflows/ を比較（CRLF の違いは無視）
  4. 差分なし → "最新です" で終了
  5. 差分あり → diff を表示（新規ファイルも表示。雛形にないファイルは、情報として表示するだけ）
  6. 差分を見たうえで、もう一度 [Y/N/q] 確認
  7. Y → 雛形の内容をコピー（上書き）
  8. "git diff .github/workflows/ で確認してコミットしてください" で終了

--check 指定時:
  差分があるかだけを調べる（何も変更せず、警告・確認も出さない）。差分なし: 終了コード 0 / あり: 1
  （1 は、中断（環境ブランチ など）と区別しない。--remove とは同時に指定できない）

--remove <filename> 指定時（上の 1〜2 のあと。比較・上書きは行わない）:
  1. ファイル名を検証（^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$ に一致しない名前・パスの区切りを含む名前は拒否）
  2. .github/workflows/ にないファイル・雛形にあるファイルは拒否 → 対象ファイルを表示
  3. 削除は追加確認（冒頭の確認に続く、2 回目の確認）
  4. Y → 削除（コミットはしない）
```

> 詳細（終了コード・ログ）は、`src/core/project/update-workflows.ts` の冒頭コメントと `sft project --help`。

### 4.3 実装上の注意

- `force-*` ディレクトリ以外では実行不可
- 環境ブランチ（`main` / `staging` / `develop` など）では実行不可（ワークフローの変更は、作業用ブランチで行い、PR で入れる）
- 雛形の正本は、プロジェクトに固定した版の sft に同梱の `templates/`（GitHub から直接は取らない）。したがって、**雛形の更新は、まず `sft project upgrade` で版を上げ、`npm ci` で入れ直してから `update-workflows` を動かす**。`upgrade` はワークフローを書き換えない（新しい版の雛形を知っているのは、新しい版だけのため）
- 管理者向けコマンドとして、冒頭に警告 + 確認を出す。`GITHUB_ACTIONS=true` でも省略しない（Actions 上で実行する想定がないため。CLAUDE.md 2.4 の例外）
- 自動コミット・プッシュは行わない（ユーザーに委ねる）
- 削除は `--remove` フラグ明示時のみ（誤操作防止）。雛形にあるファイルは削除できない
- ワークフローをプッシュするには、`workflow` スコープのある権限が必要（開発者が、作業用ブランチを push するとき）
- `update-workflows` が書き換えるのは `.github/workflows/` のファイルだけで、Ruleset は変更しない。雛形で必須チェックのジョブ名（2.1）を変えたときは、既存の `force-*` の Ruleset も直す必要がある（食い違いは `sft project status` が検出する）

### 4.4 更新の手順（推奨）

1. `sft job` で、ジョブ名 `system-日付` の作業用ブランチを作る
2. sft の版を上げるなら、`sft project upgrade <版>` のあと `npm ci --prefix sf-tools --ignore-scripts`
3. そのフォルダで `sft project update-workflows` を実行し、差分を確認して Y
4. `git diff .github/workflows/` で内容を確認する
5. `sft push` でコミット・プッシュする
6. PR を出してマージする。`develop` / `staging` がある構成では、通常の変更と同じ順序（`develop` → `staging` → `main`）で PR を出す（次の PR 先は `sft pr` が案内する）

雛形（`sf-tools/templates/.github/workflows/`）の内容を正しく保つことが、前提である。
