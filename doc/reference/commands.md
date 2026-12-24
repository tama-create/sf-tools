# sft コマンドリファレンス（自動生成）

> **自動生成です。直接編集しないでください。** 元は、`src/commands/` の `Command` の定義と、`src/core/shared/exit-codes.ts` です。
> 直すときは、コードを直して `node tools/docs-gen.ts --update` を実行します（設計: `doc/design/docs-generation-design.md`）。

## 1. 終了コード（共通）

| コード | 意味 |
|---|---|
| `0` | 成功 |
| `1` | 失敗 |
| `20` | AI 操作の確認待ち（質問に答えて、もう一度実行する） |
| `130` | Ctrl+C での中断 |

コマンドごとに、このほかの意味のあるコードを持つものは、3 章に書きます。

## 2. コマンド一覧

| コマンド | 用途 | 対象 | 使い手 | ランチャーのメニュー |
|---|---|---|---|---|
| `sft admin` | 管理者が使う確認の道具。いまは test-types（メタデータの種類ごとの、リリース・削除の可否の確認）だけ | 管理者 | 人 |  |
| `sft check` | ターゲットファイルの構文を確かめる | 開発者 | 人・AI・GitHub Actions | Check（ターゲットファイルの構文チェック） |
| `sft ci` | GitHub Actions から呼ぶ手順（promote-check など） | 自動 | GitHub Actions・人 |  |
| `sft deploy` | 現在の開発物を、接続先の組織へ強制リリースする（個人用の組織） | 開発者 | 人・AI | Deploy（現在接続中の組織へリリース） |
| `sft doctor` | 手元の準備と確認（sf・Java・フック・リリース管理ディレクトリ・npm install） | 開発者 | 人 |  |
| `sft dryrun` | 組織への検証（dry-run）を動かす。-r を付けると、実際に反映する | 開発者 | 人・AI | Dryrun（現在接続中の組織へリリース検証） |
| `sft hook` | git フックの本体（フックから呼ばれる。run は AI 操作でも動く）と、フックの入れ替え（install・remove） | 開発者 | 人・GitHub Actions |  |
| `sft job` | 作業用のブランチを main から作り、ジョブフォルダにクローンして、ランチャーを開く（AI 操作では、クローンまで） | 開発者 | 人・AI |  |
| `sft log` | デバッグログを組織から取り、AI 向けの要約を作る（log pull。組織には書き込まない） | 開発者 | AI・人 |  |
| `sft mcp` | sft の毎日の操作を、MCP（AI エージェントとの連携）の道具として出す（標準入出力） | 自動 | AI・人 |  |
| `sft menu` | 画面（ランチャー・VS Code の拡張機能）に出す項目の表を、JSON で出す（読み取りだけ） | 自動 | 人・AI |  |
| `sft metasync` | 組織のメタデータを、main ブランチへ同期する（手で動かすのは管理者だけ。どこで実行してもよく、警告と確認が出る） | 自動 | GitHub Actions・人 |  |
| `sft pr` | 次の段階へ PR を出す（出し先を確かめる） | 開発者 | 人・AI |  |
| `sft project` | プロジェクトの作成と保守（update-workflows のほかは、どこで実行してもよい）。create（新しい force-* を作る）・update-workflows（ワークフローを雛形に合わせる）・update-secret（JWT の Secrets の更新）・status（診断と接続先の一覧）・verify（実際の組織でリリースと削除を検証）・reconnect（段階の接続先の付け替え）・add-tier・remove-tier（段階を増やす・外す）・upgrade（SF-TOOLS の版を上げる・戻す） | 管理者 | 人 |  |
| `sft pull` | 組織で自分が作った部品を取り込み、deploy-target.txt に追記する | 開発者 | 人・AI | Pull（組織で作った部品を取り込む） |
| `sft push` | カレント配下をコミットしてプッシュする（最後に、次の段階への PR を出せる） | 開発者 | 人・AI | Push & PR（変更をコミット・プッシュして、PR を出す） |
| `sft release` | ターゲットファイルから、組織へ検証（既定）またはリリースする | 自動 | GitHub Actions・人 |  |
| `sft status` | いまの状況（ブランチ・組織・変更の数・デバッグログ）を、JSON で出す（読み取りだけ） | 自動 | 人・AI |  |
| `sft switch-org` | 接続する組織を切り替える（接続設定を消して、ログインからやり直す。失敗して新しい接続設定が書かれていなければ、元に戻す） | 開発者 | 人 | SwitchOrg（接続組織を切り替える） |
| `sft update-cli` | npm・Salesforce CLI・SF-TOOLS（パソコンに入れた sft）・Git（Windows のみ）を最新にする（失敗しても続け、最後に一覧する） | 開発者 | 人 |  |
| `sft version` | 版を表示する（公開されている版・プロジェクトで使われている版も） | 開発者 | 人・AI・GitHub Actions |  |

## 3. コマンドごと

### 3.1 `sft admin`

管理者が使う確認の道具。いまは test-types（メタデータの種類ごとの、リリース・削除の可否の確認）だけ

**オプション**

| オプション | 内容 |
|---|---|
| `test-types --org ALIAS` | 個人用の組織に、実際にリリースして削除する（--org は、--list・--coverage 以外で必須。本番・予約名・Actions の上は拒否） |
| `test-types --validate-only` | 検証だけ行う（何も反映しない） |
| `test-types --only A,B` | 指定した種類だけ確認する |
| `test-types --out FILE` | 結果の表の出力先（既定: ./sf-test-types-result.txt） |
| `test-types --list / --coverage` | 確認する種類の一覧 / 変更セット対応の種類の、確認の進み具合（組織には接続しない） |
| `test-types -y, --yes` | 確認を省く（冒頭の確認と、接続先を示した確認の両方。警告は表示する） |

### 3.2 `sft check`

ターゲットファイルの構文を確かめる

**オプション**

| オプション | 内容 |
|---|---|
| `[deploy-target.txt のパス] [remove-target.txt のパス]` | 確かめるファイル。省くと、branch_name.txt のブランチのものを確かめる |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `1` | エラーがある（書式・パス・可否の ng） |

### 3.3 `sft ci`

GitHub Actions から呼ぶ手順（promote-check など）

**オプション**

| オプション | 内容 |
|---|---|
| `release-info` | wf-release のリリース先の確認（BASE_REF・PR_TITLE_RAW・PR_NUMBER_RAW） |
| `release-run` | wf-release のリリース実行（SOURCE_BRANCH・BASE_REF） |
| `release-mark` | リリースの印（commit status）を付ける（REPOSITORY・HEAD_SHA・BASE_REF・PR_NUMBER・RUN_ID。MARK_ONLY=true は印だけ付ける: 呼ぶ前に R0〜R3 を確かめること） |
| `slack-release` | Slack にリリースの結果を通知する（失敗しても、ステップは失敗にしない） |
| `sequence-branch` | wf-sequence の対象ファイル確認（HEAD_REF・GITHUB_OUTPUT。環境ブランチと、版・ワークフローを変える PR（REPOSITORY・PR_NUMBER）は必ず確かめる） |
| `sequence-check` | wf-sequence のマージ順序の検証（PR_NUMBER・FEATURE_REF。出力 feature・detail・env_branch・out_of_order） |
| `slack-sequence` | Slack に順序未確認を通知する（失敗しても、ステップは失敗にしない） |
| `sequence-comment` | 順序の結果を PR の会話欄に投稿・更新する（REPOSITORY・PR_NUMBER ほか） |
| `validate-stack` | wf-validate の積み重ねの確認（PR_NUMBER。force-promote-check の中で。出力 stack_exit） |
| `validate-release` | wf-validate のデプロイ検証（STACK_EXIT が 0 のときだけ。出力 exit_code） |
| `validate-comment` | 検証結果を PR にコメントする（EXIT_CODE・HEAD_REF・BASE_REF・HEAD_SHA・REPOSITORY・PR_NUMBER） |
| `validate-gate` | 検証の終了コード（EXIT_CODE。空は 1）を、そのまま自分の終了コードにして、ジョブを終える |
| `select-org` | 接続先の組織を選ぶ（BASE_REF と、段階ごとの SF_CONSUMER_KEY_*・SF_USERNAME_*・SF_INSTANCE_URL_*。GITHUB_ENV に書く） |
| `login` | JWT で組織にログインする（SF_PRIVATE_KEY・SF_CONSUMER_KEY・SF_USERNAME・SF_INSTANCE_URL・ORG_ALIAS）。秘密鍵は、必ず消す |
| `check-branch` | wf-validate・wf-release の対象ファイル確認（HEAD_REF・BASE_REF・GITHUB_OUTPUT。REPOSITORY・PR_NUMBER があれば、対象が空で版・ワークフローだけを変える PR に mark_only=true も出す） |
| `promote-check --pr <番号> [--only sequence\|stack] [--tooling] [--json] [-v]` | 一方通行のリリース（develop → staging → main）を確かめる（--tooling: 対象が空でも、版・ワークフローを変える PR として、前の段階の印を求める。マージ後に印だけを付けるとき用。-v は受け付けるだけ） |
| `promote-check --plan [--json] [--quick]` | 手元のブランチの、次に出してよい段階を計算する（--quick は --plan 専用: R2（同じブランチの前のリリースの部品）の確認と、直近 60 秒以内の取得を省く） |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `1` | promote-check: 一方通行の決まりを破っている |
| `1` | check-branch: main を取得できない（段階を判定できない） |
| `2` | promote-check: 判断できない（前提を満たさない） |

### 3.4 `sft deploy`

現在の開発物を、接続先の組織へ強制リリースする（個人用の組織）

**オプション**

| オプション | 内容 |
|---|---|
| `-n, --no-open` | ブラウザを開かない |
| `-t, --target ALIAS` | 接続先組織のエイリアス |
| `-j, --json` | sf のコマンドに --json を付ける |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |
| `-f, --force, -r, --release` | 受け付けるだけ（deploy は、いつも上書きでリリースする） |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `20` | 確認待ち（AI 操作で、deploy.force の答えがない） |

**AI 操作の質問**: `deploy.force`

### 3.5 `sft doctor`

手元の準備と確認（sf・Java・フック・リリース管理ディレクトリ・npm install）

**オプション**

| オプション | 内容 |
|---|---|
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

### 3.6 `sft dryrun`

組織への検証（dry-run）を動かす。-r を付けると、実際に反映する

**オプション**

| オプション | 内容 |
|---|---|
| `-n, --no-open` | ブラウザを開かない |
| `-t, --target ALIAS` | 接続先組織のエイリアス |
| `release のオプション` | そのまま release に渡す（-j・-f・-r など）。不明なものは release が中断する |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `20` | 確認待ち（-r を付けたとき、AI 操作で） |

### 3.7 `sft hook`

git フックの本体（フックから呼ばれる。run は AI 操作でも動く）と、フックの入れ替え（install・remove）

**オプション**

| オプション | 内容 |
|---|---|
| `run pre-commit` | コミット前: ターゲットファイルを検証する |
| `run pre-push` | プッシュ前: 保護ブランチへの直接プッシュの拒否・検証・origin と main の取り込み |
| `install` | pre-commit・pre-push フックを .git/hooks/ に入れる（上書き。husky の core.hooksPath は外す） |
| `remove` | SF-TOOLS が入れた pre-push フックを消す（pre-commit は残す） |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `1` | コミット・プッシュを中止する |

### 3.8 `sft job`

作業用のブランチを main から作り、ジョブフォルダにクローンして、ランチャーを開く（AI 操作では、クローンまで）

**オプション**

| オプション | 内容 |
|---|---|
| `--name ジョブ名` | ジョブ名（英数字で始まり、英数字・-・_ の 1〜50 文字。main・staging・develop・admin は不可）。省くと入力する |
| `--project XXXX` | プロジェクト名（force-XXXX の XXXX）。省くと、作業フォルダのクローンから選ぶか、入力する |
| `--owner OWNER` | GitHub のオーナー。省くと、作業フォルダのクローンか gh の候補から選ぶか、入力する |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `20` | 確認待ち（AI 操作で、job.resume・job.existing・job.create の答えがない） |

**AI 操作の質問**: `job.resume`・`job.existing`・`job.create`

### 3.9 `sft log`

デバッグログを組織から取り、AI 向けの要約を作る（log pull。組織には書き込まない）

**オプション**

| オプション | 内容 |
|---|---|
| `pull` | 新しいログを組織から取り（自分のログだけ）、要約（logs/apex/latest.md）を作る（-o ALIAS で組織を指定） |
| `start [-o ALIAS] [--level standard\|detail] [--hours N] [-y]` | 取り始める（TraceFlag を作る・延ばす。-y で確認を省く。AI 操作では、-y は使えず、確認待ち 20） |
| `stop [-o ALIAS]` | 止める（自分が作った TraceFlag を消す。手元のログは残す。AI 操作では、確認待ち 20） |
| `summarize` | 手元の目録（logs/apex/.index）から、要約（logs/apex/latest.md）を作る |
| `status` | 手元の記録と、組織の TraceFlag・ログの本数を表示する（読み取りのみ。-o ALIAS で組織を指定） |
| `auto on\|off` | ランチャーを開くときに自動で取るか（logs/apex/.consent）を変える（-o ALIAS で組織を指定。AI 操作では、確認待ち 20） |
| `--max N` | pull・summarize: 要約に入れるログの数の上限（既定 50。超えたら新しいほうから） |
| `--since 分` | pull・summarize: しおりを使わず、直近 N 分に始まったログを要約する |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `20` | 確認待ち（AI 操作で、log.start・log.replace の答えがない） |

**AI 操作の質問**: `log.start`・`log.replace`

### 3.10 `sft mcp`

sft の毎日の操作を、MCP（AI エージェントとの連携）の道具として出す（標準入出力）

### 3.11 `sft menu`

画面（ランチャー・VS Code の拡張機能）に出す項目の表を、JSON で出す（読み取りだけ）

**オプション**

| オプション | 内容 |
|---|---|
| `--json` | JSON で出す（必須。いまは、この形だけ） |

### 3.12 `sft metasync`

組織のメタデータを、main ブランチへ同期する（手で動かすのは管理者だけ。どこで実行してもよく、警告と確認が出る）

**オプション**

| オプション | 内容 |
|---|---|
| `-n, --dry-run` | 計画の表示までで終了する（反映・コミット・push はしない。main への切り替え・取り込みと、組織からの取得は行う。未コミットの変更は退避する） |
| `-y, --yes` | --dry-run のときだけ、続行の確認を省く |
| `--allow-mass-delete` | 削除の保留（S3・S4）を解く（手元で実行したときだけ） |
| `--full` | 変更の検知が「変更なし」でも、全件取得する |
| `-j, --json` | 取得の応答（JSON）の先頭を、ログにも記録する |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `1` | 中断（追加の取得が on なのに、その表がないときも） |
| `3` | 同期したが、削除の保留（取得結果に問題がある・フォルダの中身が全部消える・削除の件数が多い）か、除外の設定でコミットに入らないファイルがある（除外を確かめられないときも。--dry-run では返さない） |
| `4` | 秘密の検査が on で、疑いか検査の失敗があり、止めた（何もコミット・push していない。既定は on。shadow にすると、警告と通知だけで止めない） |
| `5` | 公開リポジトリ、または公開・非公開を確認できず、取得せずに止めた |

### 3.13 `sft pr`

次の段階へ PR を出す（出し先を確かめる）

**オプション**

| オプション | 内容 |
|---|---|
| `--create` | ブラウザを開かずに、gh pr create で PR を作る（--title と --body-file が要る） |
| `--title <題名>` | PR の題名（--create のときだけ） |
| `--body-file <ファイル>` | PR の本文のファイル（--create のときだけ） |
| `--auto` | 出し先を確かめて聞き、Y なら gh で PR を作る（題名はブランチ名・本文はコミットの一覧。gh が使えなければ、ブラウザで PR 作成の画面を開く。sft push の最後に呼ばれる） |
| `--status` | 判定して next-status.txt を書くだけ（ランチャーが裏で動かす） |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `20` | 確認待ち（AI 操作で、pr.create の答えがない） |

**AI 操作の質問**: `pr.create`

### 3.14 `sft project`

プロジェクトの作成と保守（update-workflows のほかは、どこで実行してもよい）。create（新しい force-* を作る）・update-workflows（ワークフローを雛形に合わせる）・update-secret（JWT の Secrets の更新）・status（診断と接続先の一覧）・verify（実際の組織でリリースと削除を検証）・reconnect（段階の接続先の付け替え）・add-tier・remove-tier（段階を増やす・外す）・upgrade（SF-TOOLS の版を上げる・戻す）

**オプション**

| オプション | 内容 |
|---|---|
| `create [--owner OWNER] [--project XXXX] [--resume N \| --only N]` | 新しい force-XXXX を GitHub に作り、Token・Slack・保護のルール・Salesforce の接続までを進める（作業フォルダ ~/sft-work に作る。どこで実行してもよい。途中で止まったら、続きから再開できる。--resume と --only を両方指定すると、--only だけが効く） |
| `update-workflows` | 違いを表示し、確認のうえ、雛形で上書きする（コミット・プッシュはしない。作業用のブランチのある force-* の中で実行する） |
| `update-workflows --check` | 違いがあるかだけを調べる（警告・確認なし。違えば 1） |
| `update-workflows --remove <ファイル名>` | 雛形から廃止されたワークフローを削除する |
| `status` | セットアップの診断と、段階ごとの Salesforce の接続先を表示する（組織や設定は変更しない。git fetch はする。不足・違反があれば 1） |
| `verify [--plan] [--no-metasync] [--cleanup] [--components [--with-objects \| --validate-only]]` | Hello World を各段階にリリースして削除し、動くことを確かめる（--plan は表示だけ・--cleanup は削除だけ・--components はパターン別のサンプルを develop だけで） |
| `reconnect <main\|staging\|develop>` | 1 つの段階の接続先の組織を付け替える（ブラウザでログインし、外部クライアントアプリを作って、Secrets・Variables を更新する） |
| `add-tier <staging\|develop>` | 段階を増やす（組織につなぎ、ブランチを作り、branches.txt に足す PR を作る。外した段階は、つなぎ直さずに戻せる） |
| `remove-tier <staging\|develop> [--purge-secrets]` | 段階を外す PR を作る（ブランチ・接続情報は残す）。--purge-secrets は、マージ後に接続情報を消す |
| `upgrade [<版>] \| upgrade --rollback \| upgrade --check` | force-* に固定した SF-TOOLS の版を上げる（版を省くと、公開中の最新の安定版。試験版は版を指定する）。予行演習（検証だけ。組織は変えない）のあと、確認して develop → staging → main を一気に上げる。--rollback は、全段階を前の版に一度で戻す。--check は、固定している版・公開されている版・段階と作業ブランチの版を表示する（札を取れなければ、終了コード 2） |
| `update-secret` | GitHub Actions の JWT 認証の Secrets・Variables を更新する（秘密鍵だけの更新は、接続テストなし。ほかは接続テストのうえ） |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `1` | 中断、--check で違いあり、status で不足・違反あり、または verify で失敗した確認がある |
| `2` | upgrade --check で、npm の札を取れない |
| `20` | AI 操作で、人の確認が要る（SF_TOOLS_AI=1） |

### 3.15 `sft pull`

組織で自分が作った部品を取り込み、deploy-target.txt に追記する

**オプション**

| オプション | 内容 |
|---|---|
| `--since 日時` | 対象にする期間の始まり（例: 2026-12-01）。省くと、sft job でジョブを始めた日時（記録がなければ、人は直近 3 日分） |
| `--type 種類` | その種類だけを、日時で絞らずに調べる（期間より前のものは、未選択で並ぶ） |
| `--dry-run` | 候補の一覧を出すだけで、手元を変えない |
| `--org エイリアス` | 接続先の組織（省くと、今の接続先） |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `6` | 衝突（手元では別の場所にある・手元で消したため、取り込まなかった部品がある） |
| `20` | 確認待ち（AI 操作で、pull.select の答えがない） |

**AI 操作の質問**: `pull.select`

### 3.16 `sft push`

カレント配下をコミットしてプッシュする（最後に、次の段階への PR を出せる）

**オプション**

| オプション | 内容 |
|---|---|
| `-m, --message FILE` | VS Code を開かず、FILE の内容をコミットのメッセージにする（AI 操作で使う） |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `20` | 確認待ち（AI 操作で、-m がない） |

**AI 操作の質問**: `push.message`

### 3.17 `sft release`

ターゲットファイルから、組織へ検証（既定）またはリリースする

**オプション**

| オプション | 内容 |
|---|---|
| `--validate, --dry-run` | 検証モード（既定） |
| `-r, --release` | 実際に組織へリリースする |
| `-n, --no-open` | デプロイ状況の画面を、ブラウザで開かない |
| `-f, --force` | コンフリクト検知を無効にして上書きする（--ignore-conflicts） |
| `-t, --target ALIAS` | 接続先組織のエイリアス |
| `-j, --json` | sf のコマンドに --json を付ける |
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

**終了コード（共通のほか）**

| コード | 意味 |
|---|---|
| `20` | 確認待ち（AI 操作で、リリースの確認が要る） |

### 3.18 `sft status`

いまの状況（ブランチ・組織・変更の数・デバッグログ）を、JSON で出す（読み取りだけ）

**オプション**

| オプション | 内容 |
|---|---|
| `--json` | JSON で出す（必須。いまは、この形だけ） |
| `--after-check` | 次の PR 先の判定（sft pr --status）のあとに読み直すとき。まだ使える結果がなければ、理由を出す |

### 3.19 `sft switch-org`

接続する組織を切り替える（接続設定を消して、ログインからやり直す。失敗して新しい接続設定が書かれていなければ、元に戻す）

**オプション**

| オプション | 内容 |
|---|---|
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

### 3.20 `sft update-cli`

npm・Salesforce CLI・SF-TOOLS（パソコンに入れた sft）・Git（Windows のみ）を最新にする（失敗しても続け、最後に一覧する）

**オプション**

| オプション | 内容 |
|---|---|
| `-v, --verbose` | 受け付けるだけで、表示は変わらない |

### 3.21 `sft version`

版を表示する（公開されている版・プロジェクトで使われている版も）

**オプション**

| オプション | 内容 |
|---|---|
| `--history` | このプロジェクトの版の履歴（いつ・どの段階・どの版に・だれ）を表示する |
