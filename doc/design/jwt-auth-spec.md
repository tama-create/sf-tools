# JWT 認証方式 仕様書

> 実装の正本は、`src/core/project/eca.ts`（外部クライアントアプリの自動作成と登録）・`create-connect.ts`（`sft project create` の Phase 6〜10）・`update-secret.ts`・`project-tier.ts`・`project-reconnect.ts`・`src/core/ci/ci-login-steps.ts`（ワークフローのログイン）の冒頭コメント。食い違うときは、コードが正。
> 範囲: GitHub Actions が Salesforce 組織へ入る認証（JWT Bearer Flow）の設計・仕様。

## 1. 方針

GitHub Actions（CI/CD）は、OAuth 2.0 JWT Bearer Flow（RFC 7523）で Salesforce 組織にログインする。

| 項目 | 内容 |
|---|---|
| 有効期限なし | 秘密鍵そのものには期限がなく、トークンの再登録が不要（ただし、証明書は 10 年。3.2） |
| ヘッドレス認証 | ブラウザ不要で CI/CD に最適 |
| 利用者の限定 | アプリのポリシーで、使えるユーザーを、管理者が承認したプロファイルに限定できる（「事前承認済み」＋接続ユーザーのプロファイル。スコープはフルアクセス + refresh_token） |
| 業界標準 | OAuth 2.0 JWT Bearer Flow |

- **CI/CD（GitHub Actions）だけ**が JWT を使う。ローカル環境（`sft` の起動）は、`sf org login web`（ブラウザ認証）を使う。JWT の鍵・Secrets は使わない
- Salesforce 側のアプリは、**「外部クライアントアプリケーション（External Client App。以下 ECA）」だけで、自動で作成する**（接続アプリケーション（Connected App）は使わない）

## 2. GitHub Secrets / Variables の設計

機密の値（秘密鍵・コンシューマー鍵）だけを Secret にし、ユーザー名・ログイン先・組織の情報は Variable（平文）にする。接尾辞は段階（ブランチ）で決まる: `PROD` = main / `STG` = staging / `DEV` = develop（組織の種類とは結びつけない。本番組織は main のみ: 4.3）。STG は段階が 2 つ以上、DEV は 3 つのとき（または `add-tier` で段階を足したとき）だけ登録する。

### 2.1 JWT の Secrets / Variables

| 名前 | 種別 | 共通/組織別 | 内容 | 登録元 |
|---|---|---|---|---|
| `SF_PRIVATE_KEY` | Secret | **プロジェクト共通（1 つ）** | 秘密鍵 `server.key`（PEM）から CR を除き、1 行の Base64 にした値。全組織のアプリに同一の証明書を登録するため共通 | `sft project create` の Phase 10（毎回上書き）／ `update-secret` のメニュー 1・4 |
| `SF_CONSUMER_KEY_PROD` / `_STG` / `_DEV` | Secret | 組織別 | その組織のアプリ（ECA）のコンシューマー鍵 | Phase 10 ／ `add-tier`（`_STG`・`_DEV`）／ `reconnect` ／ `update-secret` のメニュー 2・4 |
| `SF_USERNAME_PROD` / `_STG` / `_DEV` | Variable | 組織別 | 接続ユーザー名 | Phase 10 ／ `add-tier` ／ `reconnect` ／ `update-secret` のメニュー 3・4 |
| `SF_INSTANCE_URL_PROD` / `_STG` / `_DEV` | Variable | 組織別 | ログイン先の URL（`sf org login jwt --instance-url` に渡す。2.3） | Phase 10 ／ `add-tier` ／ `reconnect` ／ `update-secret` のメニュー 4 のみ |
| `SF_ORG_ID_*` / `SF_ORG_NAME_*` / `SF_ORG_KIND_*` / `SF_ORG_CHECKED_*` | Variable | 組織別 | 組織 ID・組織名・種類（production / sandbox / developer / trial / unknown）・確認日時。`sft project status` の表示と、`reconnect` の「前の組織」の判定に使う（ワークフローは使わない） | `eca.ts`。組織の情報を読み取れたときだけ（保存の失敗は WARNING で続行） |

JWT のログインに使うのは、Secret 4 つ（`SF_PRIVATE_KEY` + `SF_CONSUMER_KEY_*` × 3）と Variable 6 つ（`SF_USERNAME_*` × 3 + `SF_INSTANCE_URL_*` × 3）。段階が main だけなら、Secret 2 つ・Variable 2 つ。

### 2.2 JWT 以外の Secrets / Variables（参考）

| 名前 | 種別 | 用途 | 登録元 |
|---|---|---|---|
| `PAT_TOKEN` | Secret | wf-metasync の checkout / push | Phase 6 |
| `SLACK_BOT_TOKEN` | Secret | Slack への通知（wf-release・wf-sequence・wf-metasync） | Phase 7 |
| `SLACK_CHANNEL_ID` | Variable | 通知先の Slack チャンネル ID | Phase 7 |

### 2.3 組織ごとの違いと、ログイン先

- アプリ（ECA）は各 Salesforce 組織に個別に作成するため、コンシューマー鍵は組織ごとに固有の値となる。ただし **証明書（公開鍵）は共通**なので、各組織のアプリに同一の `server.crt` を登録することで、秘密鍵 1 つで全組織に認証できる
- ログイン先は、組織の種類ではなく **URL で選ぶ**（`src/core/project/login-url.ts`）。3 択で、Enter は [2]（Sandbox。本番に影響しない安全な既定）

  | 選択肢 | 値 | 目安 |
  |---|---|---|
  | [1] | `https://login.salesforce.com` | 本番・Developer Edition・Trial など（main 以外の段階では、本番は不可） |
  | [2]（Enter） | `https://test.salesforce.com` | Sandbox |
  | [3] | 組織の URL（My Domain。例: `https://会社名.my.salesforce.com`） | https で、ホストが `salesforce.com` / `force.com` のサブドメインであること。末尾の `/` は除く。正しい形式になるまで再入力（q で中断） |

  環境変数 `SF_INIT_LOGIN_URL_<PROD|STG|DEV>`（`login` / `test` / URL）があれば、質問しない（URL が正しくなければ中断。自動実行・テスト用）。`update-secret` も同じ選び方をする

## 3. 証明書の管理

### 3.1 生成場所

```
~/.sf-jwt/<REPO_NAME>/        ← フォルダの権限 700
  server.key   ← 秘密鍵（RSA 2048 ビット・PKCS#1。権限 600。Base64 にして Secret SF_PRIVATE_KEY に登録）
  server.crt   ← 公開鍵証明書（メタデータに入れて deploy で登録）
```

- 秘密鍵はプロジェクトリポジトリには含めない（リポジトリの外、`sft project create` を実行した管理者の PC のホームに保管する）
- 各組織のアプリに同一の `server.crt` を登録する
- `add-tier`・`reconnect`・`update-secret`（メニュー 2〜4 の既定）も、このフォルダの鍵・証明書を使う（`add-tier`・`reconnect` は、なければ中断）

### 3.2 生成（openssl）

`sft project create` の Phase 10 の Step 1 で自動実行する（`generateJwtCert`・`ensureCertSubject`）。

```
openssl genrsa -out server.key.tmp 2048
openssl rsa -traditional -in server.key.tmp -out server.key   # OpenSSL 3.x の PKCS#8 を PKCS#1 にする（失敗したら 1.x とみなし、tmp をそのまま使う）
openssl req -new -x509 -days 3650 -key server.key -out server.crt -subj "/CN=sf-jwt-${REPO_NAME}"     # Git Bash では "//CN=sf-jwt-${REPO_NAME}"
```

- 有効期限は 10 年（3650 日）。自己署名
- 発行先（subject）は `CN=sf-jwt-<REPO_NAME>` だけ。Git Bash は `-subj` の先頭の `/` を Windows のパスと取り違えるため `//` で書き、それ以外（macOS・Linux）は `/` で書く。`//` を Git Bash 以外に渡すと、openssl は発行先が空の証明書を終了コード 0 で作り、Salesforce が「証明書ではありません」と拒否する
- そのため、生成後に発行先が空でないことを確かめる（空なら中断）。発行先が空の証明書が既にあるときは、再利用時に、秘密鍵はそのままで証明書だけを作り直す（`SF_PRIVATE_KEY` はずれない）
- 鍵・証明書が両方あるときは、再利用するかを聞く（はい: 再利用 / いいえ: 両方を削除して作り直す（秘密鍵も変わる）/ q: 中断）。どちらかがないときは、両方を作る

## 4. 組織ごとの設定（Phase 10・`add-tier`・`reconnect`）

### 4.1 Phase 10 の流れ

```
[Step 1] 証明書の用意（共通。3.2）
[Step 2] アプリの案内（共通・1 回）: ECA を組織ごとに自動で作成する旨を表示するだけ（質問はしない）
[Step 3] SF_PRIVATE_KEY を GitHub Secrets に登録（共通・毎回上書き。秘密鍵をログに残さず、標準入力で渡す）
[Step 4] 組織ごとの設定（PROD は常に / STG は段階が 2 つ以上 / DEV は 3 つ）
  ├─ 前回完了済みの段階はスキップ（4.4）
  └─ registerJwtSecretEca（4.2）
```

### 4.2 外部クライアントアプリの自動作成（`registerJwtSecretEca`）

1. ログイン先（URL）を選ぶ（2.3）
2. 一時エイリアス `sf-tools-<接尾辞>` を外してから（前回の古い認証で「ログイン済み」と誤判定しないため）、`sf org login web --instance-url <URL> --alias sf-tools-<接尾辞>`（接続ユーザー = 管理者権限のユーザー。約 2 分で時間切れ。失敗・時間切れ・ブラウザを閉じたときは中断）
3. `sf org display --json` からユーザー名を取得 → 組織の種類を読み取り、本番は main のみの確認（4.3。**アプリを作る deploy の前**）→ 接続ユーザーのプロファイル名（表示名。言語依存。日本語の組織では「システム管理者」）を取得
4. メタデータ（ソース形式）と `sfdx-project.json`（`sourceApiVersion` 64.0）を一時フォルダに作り、`sf project deploy start` でアプリを作成する。アプリ名は `SF_TOOLS_<REPO_NAME の英数字以外を _>`（名前が決まっているため、やり直しても重複しない）
5. `sf project retrieve start --metadata ExtlClntAppGlobalOauthSettings:<アプリ名>_glbloauth` で、`<consumerKey>` を取り出す（値はログに出さない）。そのあと、一時フォルダを消し、一時エイリアスを `sf alias unset` で外す（`sf org logout` は、同じユーザー名の全エイリアスの認証を消すため使わない）
6. JWT 接続テスト（一時的なホームの中。`sf org login jwt ...`）。作成直後は反映待ちで失敗するため、最大 `SF_INIT_JWT_RETRIES`（既定 20）回、`SF_INIT_JWT_INTERVAL`（既定 30）秒おきに試す（既定で最大 約 10 分）。最後まで失敗したら、スキップして登録だけ行うかを聞く（いいえ・q は中断。アプリは作成済みのまま残る）
7. `SF_CONSUMER_KEY_<接尾辞>`（Secret）・`SF_USERNAME_<接尾辞>`・`SF_INSTANCE_URL_<接尾辞>`（Variable）を登録し、`SF_ORG_*_<接尾辞>` を保存する

手順 2 のログインのあと、手順 3〜5 のどこで失敗しても、一時エイリアスを外して・一時フォルダを消してから中断する。Ctrl+C などのシグナルで止めたときは外さず、次回の手順 2 の最初に外す。

メタデータ（5 ファイル。`force-app/main/default/` 配下）:

| フォルダ / ファイル | 種類 | 主な設定 |
|---|---|---|
| `externalClientApps/<名前>.eca-meta.xml` | ExternalClientApplication | 連絡先メール（接続ユーザー名）・`distributionState` Local |
| `extlClntAppGlobalOauthSets/<名前>_glbloauth.ecaGlblOauth-meta.xml` | ExtlClntAppGlobalOauthSettings | コールバック URL・**証明書**（`server.crt` の BEGIN/END 行を除いた本文）。`consumerKey` は出力項目のため書かない（deploy 後に retrieve で取得） |
| `extlClntAppOauthSettings/<名前>_oauth.ecaOauth-meta.xml` | ExtlClntAppOauthSettings | スコープ `Full, RefreshToken` |
| `extlClntAppOauthPolicies/<名前>_oauthPlcy.ecaOauthPlcy-meta.xml` | ExtlClntAppOauthConfigurablePolicies | `permittedUsersPolicyType` AdminApprovedPreAuthorized（管理者が承認したユーザーは事前承認済み）・事前承認するプロファイル（手順 3 のプロファイル名） |
| `extlClntAppPolicies/<名前>_plcy.ecaPlcy-meta.xml` | ExtlClntAppConfigurablePolicies | 有効化（`isEnabled`・`isOauthPluginEnabled`） |

### 4.3 本番は main のみ

段階と組織の種類は、基本的に独立している（ログイン先は URL で選ぶ）。ただし、**Salesforce の本番組織は main（`PROD`）にしかつなげない**（`orgGuardProblem`）。

- 組織の種類は、ログインした組織の `Organization`（`Id`・`Name`・`IsSandbox`・`OrganizationType`・`TrialExpirationDate`）を読み取って判定する。上から順に: 読み取れない → unknown / `IsSandbox` が true → sandbox / `OrganizationType` に Developer → developer / `TrialExpirationDate` あり → trial / `OrganizationType` が空 → unknown / それ以外 → production（推測しない）
- staging・develop に production または unknown をつなごうとしたら、登録する前に中断する。main は、unknown でも WARNING を出して続行する
- 確認のタイミング: ECA は deploy の前（誤って本番にアプリを作らないため）。`update-secret` は JWT 接続テストのあと、登録の前（接続テストをスキップしたときは unknown として扱う）

### 4.4 再開（`--resume`）時の考慮

- Phase 10 を再実行する（中断後の「続きをやる」・`--resume N`）と、Step 1 から実行する（鍵・証明書の再利用の確認、Step 3 の `SF_PRIVATE_KEY` の上書きも、毎回行う）
- Step 4 は段階ごとに再開できる。段階が完了するたびに、進捗ファイル（`admin/.sf-init-XXXX.progress`）に `SF_INIT_DONE_TIER_<接尾辞>=1` を追記し、再実行では、その記録があり、かつ `gh secret list` に `SF_CONSUMER_KEY_<接尾辞>` がいまもあるときだけ、その段階をスキップする（ブラウザのログインをやり直さなくてよいように。一覧を取得できなければスキップしない）
- 記録とスキップは、`--only` 以外のときだけ。`--only 10` では、記録も、スキップもしない
- Step 1 で「作り直し」を選んだ実行では、スキップしない（`SF_PRIVATE_KEY` が新しい鍵に置き換わり、古い証明書が残る組織が JWT 接続できなくなるため）
- Phase 10 が成功すると、進捗ファイルが書き直され、段階の記録は消える

### 4.5 段階の追加・接続先の付け替え（`add-tier`・`reconnect`）

セットアップ後に、1 つの段階だけを Phase 10 と同じ関数で設定する（force-* の中で実行する管理者向けのコマンド。管理者向けの警告・gh の認証ユーザーの確認・確認のあと）。どちらも `registerJwtSecretEca` を使う。鍵・証明書は `~/.sf-jwt/<REPO_NAME>/` のものを使う（新しくは作らない）。

| コマンド | 登録するもの | 補足 |
|---|---|---|
| `sft project add-tier staging\|develop` | `*_STG` または `*_DEV` | 組織への接続を先に行い、そのあとブランチを作り、`branches.txt` の変更を PR にする。接続で中断したときは、ブランチ・`branches.txt` は変更しない（deploy 済みの ECA は組織に残る）。設計は `doc/design/tier-scaling-design.md` |
| `sft project reconnect main\|staging\|develop` | その段階の `*_<接尾辞>` | いまの接続（Variables）を表示してから付け替える。前の組織 ID と違う組織につないだときは、前の組織に残るアプリ（ECA `SF_TOOLS_<…>`）と削除の場所を表示する（自動では削除しない）。登録は 1 つずつ行うため、途中で止まると新旧の値が混在する（もう一度 `reconnect` でそろえる） |

鍵・ユーザー名だけの部分的な更新は `sft project update-secret`（6 章）。

## 5. GitHub Actions のログイン

`wf-validate.yml`・`wf-release.yml`・`wf-metasync.yml` は、CI/CD のロジックを完全に内包する。ログインは、`sft ci select-org`（接続先の選択）と `sft ci login`（JWT ログイン）で行う（`src/core/ci/ci-login-steps.ts`）。

- 接続先: マージ先のブランチで決める（main → `*_PROD`・staging → `*_STG`・それ以外 → `*_DEV`）。`SF_CONSUMER_KEY`・`SF_USERNAME`・`SF_INSTANCE_URL` を `GITHUB_ENV` に書く
- 秘密（秘密鍵・コンシューマー鍵）は、環境変数でだけ受け取り、画面にもログにも出さない。`SF_PRIVATE_KEY` は 1 行の Base64 のため、元の PEM に戻す。秘密鍵のファイルは、本人だけが読める権限で作り、ログインの成否にかかわらず（失敗しても・例外でも）、必ず消す
- `sf org login jwt --client-id --jwt-key-file --username --instance-url --set-default --alias` で入る

| ワークフロー | ログインする組織 | エイリアス |
|---|---|---|
| `wf-validate.yml` | PR のマージ先で選ぶ: main → `*_PROD`、staging → `*_STG`、それ以外 → `*_DEV` | `ci-org` |
| `wf-release.yml` | マージ先のブランチに対応する組織だけ（main → `*_PROD` / staging → `*_STG` / develop → `*_DEV`） | `prod` / `staging` / `develop` |
| `wf-metasync.yml` | main の組織（`*_PROD`）のみ | `prod` |
| `wf-sequence.yml` | Salesforce にはログインしない | — |

ワークフローは、固定した版の sft（`sf-tools/package.json`）を `npm ci` で入れて使う。雛形（`templates/.github/workflows/`）が正本で、変更したときは、`sft project update-workflows` で各プロジェクトへ反映する（管理者が手動で実行する）。

## 6. `sft project update-secret`

force-* で実行する管理者向けのコマンド。値は、ログにも画面にも出さない（コンシューマー鍵は伏せ字。秘密鍵とコンシューマー鍵は、gh の標準入力で渡す）。

```
前処理: 管理者向けの警告と確認（GitHub Actions 上では省略）→ origin からリポジトリ名 → gh の認証ユーザーがオーナー（または組織の管理者）か → sf の確認

選択メニュー:
  1. 秘密鍵を更新（SF_PRIVATE_KEY）
     → ファイルパスを入力（常に入力。~ は展開）→ 確認 → Secret 登録（接続テストは行わない）
  2. コンシューマーキーを更新（SF_CONSUMER_KEY_xxx）
     → 組織を選択 → コンシューマー鍵を入力 → 接続ユーザー名（SF_USERNAME_xxx があれば使うかを確認）
     → ログイン先を選ぶ → JWT 接続テスト → Secret 登録
  3. ユーザー名を更新（SF_USERNAME_xxx）
     → 組織を選択 → コンシューマー鍵（接続テスト用。登録しない）・新しいユーザー名を入力
     → ログイン先を選ぶ → JWT 接続テスト → Variable 登録
  4. すべて更新
     → 確認で はい なら SF_PRIVATE_KEY を先に登録（接続テストより前）
     → 組織ごとに: コンシューマー鍵・ユーザー名を入力 → ログイン先を選ぶ → JWT 接続テスト
       → SF_CONSUMER_KEY_xxx（Secret）・SF_USERNAME_xxx・SF_INSTANCE_URL_xxx（Variable）を登録
```

- 組織の選択肢は `sf-tools/config/branches.txt` の有効な行数で決まる（1 行: PROD / 2 行: + STG / 3 行以上: + DEV。ファイルがなければ PROD のみ）
- 秘密鍵ファイルは、メニュー 2〜4 では `~/.sf-jwt/<リポジトリ名>/server.key` があればそれを使う（なければパスを入力）
- メニュー 2・3 で選んだログイン先は接続テストにだけ使い、`SF_INSTANCE_URL_xxx` は更新しない

### 6.1 JWT 接続テスト（更新前に必ず実施）

一時的なホームの中で `sf org login jwt --client-id <鍵> --jwt-key-file <鍵ファイル> --username <ユーザー> --instance-url <URL> --alias <prod|staging|develop>` を実行し、続けて、同じ一時的なホームの中で、組織の種類（`Organization`）を読み取る。

- テストに失敗したら、その組織の値を更新せず止める（スキップの確認はない。それより前に登録した値（メニュー 4 の `SF_PRIVATE_KEY`・前の組織の値）は、そのまま残る）
- 成功したら、本番は main のみの確認（4.3）をし、違反なら更新せずに中断する。続けて `SF_ORG_*_<接尾辞>` を保存してから、Secret / Variable を更新する

## 7. ローカル環境への影響

- `sft`（起動）のローカルログインは、`sf org login web` を使う。ログイン先は 2.3 と同じ 3 択（環境変数 `SF_INIT_LOGIN_URL_START`）。JWT の鍵・Secrets は使わない
- 管理者の PC で JWT を使うのは、接続テストだけ（Phase 10・`add-tier`・`reconnect`・`update-secret`）。一時的なホームの中で実行するため、利用者の `sf` の認証・エイリアスは変わらない
- ECA の自動作成のための `sf org login web` は、一時エイリアス `sf-tools-<接尾辞>` で行い、終わったら外す（4.2）
