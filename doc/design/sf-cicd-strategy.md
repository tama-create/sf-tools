# Salesforce Git 運用・CI/CD 基本戦略＆設計思想

> **本ドキュメントの範囲:** 設計思想・判断理由・ワークフロー全体像。実装の詳細（ファイルパス・コマンド引数など）は、コードの冒頭コメントが正本。
> 利用者向けの読み物（要点のみ）は、文書サイトの `site/design/cicd.html`。設計を変えたときは、両方を直すこと。

## 1. 目的

Salesforce メタデータの「パッチ形式」の特性を最大限に活かし、Git と各組織（Production / Staging / Dev）の整合性を保つ。

**設計上の 3 つの柱:**

1. **本番が正（Source of Truth）** — 本番組織の変更を定期的（平日 3 時間おき）に検知し、人間を介さず main へ取り込む「自己修復型同期」
2. **一方通行のスター型プロモート** — 作業用ブランチから各環境へ個別に PR を送る。環境ブランチ間の直接マージは禁止。同じコミットを、下位の段階から順に上げる
3. **セルフコンテインド WF** — ワークフローの定義（起動の条件・ジョブ・ステップ）を各プロジェクト（force-*）の `.github/workflows/` に内包し、`sf-tools/templates/` からの配布で管理する。処理の中身は `sft ci <手順>` で、sft の版は各プロジェクトの `sf-tools/package.json` に固定する（`npm ci` で入れる）

---

## 2. 環境構成とブランチ戦略

### 2.1 ブランチ構成の動的設定（branches.txt）

ブランチ階層は、各プロジェクト（force-*）の `sf-tools/config/branches.txt` で **プロジェクトごとに設定可能**。
`sft project create` が雛形（`templates/sf-tools/config/branches.txt`）から作る。あとから階層を足す・外すときは `sft project add-tier` / `remove-tier`（設計: `doc/design/tier-scaling-design.md`）。日常の `sft doctor` は、branches.txt がなければ、生成せずに中断する（プロジェクトの破損として扱う）。

| パターン | branches.txt | 用途 |
| :--- | :--- | :--- |
| **3階層** | main / staging / develop | 標準構成（開発→検証→本番） |
| **2階層** | main / staging | 開発組織を使わない場合 |
| **1階層** | main | 小規模プロジェクト・単独開発 |

main は必須。develop を使う場合は staging も必須（雛形のコメントの規則）。

### 2.2 環境マッピング（3階層の場合）

| 層 | 環境（Org） | ブランチ | エイリアス | 役割 |
| :--- | :--- | :--- | :--- | :--- |
| **本番層** | Production | `main` | `prod` | **正（Source of Truth）**。本番の最新状態。 |
| **検証層** | Staging / UAT | `staging` | `staging` | 結合テスト・顧客確認用。 |
| **開発層** | Development / QA | `develop` | `develop` | 初期検証用。開発のベースライン。 |
| **作業層** | 各 Sandbox | 作業用ブランチ（ジョブ名。例: `JOB-20260323`） | 任意（`sft`（引数なし） で入力） | 作業項目ごとのソースの源泉。 |

- 本書の「feature ブランチ」は、この作業用ブランチを指す。`sft job` が、ジョブ名で、GitHub 上の `main` の最新から作る（ジョブ名は英数字・`-`・`_` だけのため、`feature/xxx` のような `/` を含む名前は作らない。`main` / `staging` / `develop` / `admin` は使えない）
- エイリアス `prod` / `staging` / `develop` / `main` は予約名（共有環境）。ローカルからは、これらの組織へリリース・検証できない。別の名前で接続した共有の組織も、組織 ID で見分けて止める（3.6）

### 2.3 プロジェクトの作成（管理者が先）

プロジェクト（`force-XXXX`）は、**管理者が先に** `sft project create` で作る（リポジトリ・ワークフロー・ブランチ・Ruleset・Secrets / Variables・組織への JWT 接続・最初のメタデータの同期）。管理者用のクローンは `admin/force-XXXX`（`admin` ブランチ。日常の開発には使わない）。

開発者は、管理者から完成の連絡を受けてから、`sft job` で作業を始める。リポジトリがまだなければ、`sft job` は中断するため、**管理者と開発者の作業は、並行して進められない**（詳細は `doc/dev-reference.md`）。

---

## 3. リリース戦略（一方通行のスター型プロモート）

### 3.1 配布ルール

すべてのリリースは作業用ブランチを起点とし、各ターゲットブランチへ **個別に PR** を作成してデプロイする。

```
JOB-xxx ──→ develop   （開発組織へリリース）
JOB-xxx ──→ staging   （ステージング組織へリリース）
JOB-xxx ──→ main      （本番組織へリリース）
```

デプロイ対象は、作業用ブランチにコミットした `sf-tools/release/<作業用ブランチ名>/deploy-target.txt`（追加・更新）と `remove-target.txt`（削除）に記載したコンポーネントのみ（6 章）。同じターゲットファイルが、各環境への PR で使われる。

**設計理由:** 環境ブランチ間でマージすると、意図しない変更が混入するリスクがある。必ず作業用ブランチを経由させることで、各環境に「何がデプロイされたか」を明確に追跡できる。

### 3.2 マージ順序チェック（一方通行。システムで強制）

開発物は、`branches.txt` の逆順（下位 → 上位）に、**同じコミットのまま**上げる（3 階層なら `develop → staging → main`）。staging で問題が出たら、staging では直さず、開発環境で直して develop から出し直す。**推奨ではなく、仕組みで強制する決まり**（設計: `doc/design/one-way-promotion-design.md`。判定の本体は `sft ci promote-check` の 1 か所）。

- **リリースの印**: wf-release は、組織へのリリースが成功したとき、PR の先端のコミットに commit status `sf-tools/released-<段階>` を付ける（信じるのは、wf-release の成功した実行が付けたものだけ）
- **R1 順序**: main / staging への PR で、wf-sequence が、PR の先端のコミットに 1 つ前の段階の印があるかを確かめる。なければ、ジョブ「順序チェック」を**失敗にする**（PR の会話欄に「⛔ 一方通行の決まりにより、この PR はマージできません」・Slack 通知）。警告だけにする扱い・Hotfix の例外はない
- **R2 積み重ね**: wf-validate が、同じブランチから前に同じ段階へ出した（まだ main まで届いていない）リリースの部品が、今回の宣言に全部あるかを確かめる（dry-run の前。破ればジョブ「デプロイ検証」が失敗）
- **R3 環境ブランチ**: 環境ブランチからの PR は失敗（3.4）
- **最後の守り**: wf-release は、マージのあと、R0〜R3 をすべて確かめ直し、破っていれば組織へ出さない（Ruleset が効かない組織でも、組織を守る）。wf-release に手動の実行（workflow_dispatch）はない
- 開発者が `sft pr` を使う限り、順序は守られる（3.3）

**段階の並びは、常に `origin/main` の branches.txt で決める**（読めない・構成が正しくないときは止める）。

| チェック対象（3階層の場合） | 確認内容 |
| :--- | :--- |
| staging への PR | PR の先端のコミットに、develop のリリースの印があるか |
| main への PR | PR の先端のコミットに、staging のリリースの印があるか（staging の印は、develop の印があるコミットにしか付かない） |

### 3.3 sft pr（次の PR 先の自動判定）

`sft pr`（ランチャーの Push & PR が最後に呼ぶ）は、現在のブランチの**先端のコミット**が、どの段階まで出たかを確かめ、次に PR を出してよい段階を表示する。Y 入力で PR を作る（ブラウザの作成画面を開く、または `gh` で作る）。保護ブランチ（branches.txt のブランチ）・detached HEAD の上では、エラーで終了する。判定は `sft ci promote-check --plan` に任せる（自分では計算しない）。詳細は `src/core/daily/pr.ts` の冒頭コメント。

**判定:** 段階を下から順に見て、先端のコミットに印がない最初の段階を「次の PR 先」にする（全部にあれば完了）。develop に出したあとで変更して push すると、先端のコミットが変わるため、次の PR 先は develop に戻る。次の PR 先で R2 も確かめ、破っていれば PR を勧めない。

**表示ステータス:**

| 記号 | 表示 | 意味 |
| :--- | :--- | :--- |
| `✓` | リリース済み（このコミット） | 先端のコミットに、その段階の印がある |
| `▶` | 次のPR先 | 次に PR を出すべき段階 |
| `→` | PR発行中（#N） | 次の PR 先へ、PR を発行済み（マージ待ち） |
| `✗` | （文言なし） | 次の PR 先より上の段階 |

```
  JOB-xxx のリリース状況（先端のコミット）
  ────────────────────────────
    ✓ develop   リリース済み（このコミット）
    ▶ staging   次のPR先
    ✗ main
```

**下りの伝播はしない:** main のマージで、staging・develop へ自動で伝播することはない。main の最新は、開発者の PC で `sft push` が取り込む（3.5）。

### 3.4 マージ禁止制限（システムによる強制ブロック）

**環境ブランチ間の直接 PR** は wf-sequence で検知しエラーにする（ジョブ「順序チェック」が失敗する。PR の会話欄へのコメントと Slack 通知も行う）。
`branches.txt` に記載されたブランチからの main / staging への PR は全てブロック対象。

3階層の場合の例:
- develop → staging
- develop → main
- staging → main

実際にマージを止めるのは、`sft project create` が作る Ruleset（`protect-main` / `protect-staging` / `protect-develop`）の必須チェック（4.2）。Ruleset を作れなかった場合（無料プランの Private リポジトリなど）は、失敗の表示だけで、マージは止まらない（レビュアーが却下する）。リポジトリの Admin は、Ruleset をバイパスできる。

**環境ブランチへの直接プッシュの禁止:** ローカルでは、pre-push フック（3.5）が、保護ブランチ（branches.txt のブランチ。ファイルがない・空なら main）の上からのプッシュと、保護ブランチへのプッシュ（`git push origin feature:main`・削除を含む）を拒否する。`sft push`・`sft pr` も、保護ブランチの上では実行できない。サーバー側では、Ruleset の必須チェックを満たさない main / staging への push が拒否される（そのため、wf-metasync は `PAT_TOKEN` でバイパスする）。

### 3.5 ローカルでのプッシュ前チェック（git フック）

`git push` のとき、pre-push フック（本体は `sft hook run pre-push`。`src/core/daily/hook.ts`）が、次を行う。
1. 保護ブランチの上からのプッシュ・保護ブランチへのプッシュを拒否する（3.4）
2. ターゲットファイルを検証する（`sft check` と同じ。エラーなら中止）
3. リモートの最新 `origin/<現在のブランチ>` と `origin/main`（自動更新された本番の状態）に未取り込みのコミットがあれば、merge で取り込む。取り込んだときは、**そのプッシュを中止する**（git はフックの前にプッシュするコミットを決めているため）。もう一度プッシュすると通る

フック（pre-commit / pre-push）は、`sft`（引数なし） が動かす `sft doctor` が自動でインストールする（`sft hook install` でも入れられる）。pre-commit も、ターゲットファイルを検証する。`sft metasync` の push は、`--no-verify` でフックを通さない。

### 3.6 ローカルでの検証と、共有環境へのリリースの禁止

- **`sft check`（ターゲットファイルの検証）**: `[files]` のパス（存在するか・リポジトリの外を指さないか・書けるディレクトリか）、`[members]` の形式（`種別名:メンバー名`）、種類の可否（`config/metadata-capability.txt`。リリース・削除できない種類はエラー）、テストクラスの不足（警告のみ）を確かめる。`sft push`・pre-commit / pre-push フック・`sft release`・ランチャーの Check から呼ばれる
- **`sft dryrun`（ランチャーの Dryrun）**: `sft release` を検証モード（`sf project deploy start --dry-run`）で実行する。組織には反映しない
- **`sft deploy`（ランチャーの Deploy）**: `sft release --release --force` のラッパー。個人用の Sandbox / Developer Edition / Scratch Org への強制リリース用（確認 Y/N あり）
- **共有環境の保護**: ローカル（本物の GitHub Actions 上でない。`GITHUB_ACTIONS=true` に加えて、ランナーが設定する値もそろうときだけ Actions 上とみなす）からは、接続先のエイリアスが予約名（`prod` / `staging` / `develop` / `main`）の組織へは、dry-run を含めて実行できない。名前を付け替えた本番組織も止めるため、予約名でなくても組織の種類を調べ、本番、または種類を確認できない組織は中断する。別の名前で接続した共有の組織（staging・develop を含む）も、組織 ID が GitHub の Variable `SF_ORG_ID_*` と同じなら中断する（GitHub から読めなければ、警告して、名前と種類だけで判定する）。共有環境へのリリースは、GitHub にコミットし、PR のレビューを通して、GitHub Actions（wf-release）で行う

### 3.7 開発者の日々の流れ（ランチャー）

1. `sft job`: ジョブ名を入力 → GitHub 上の `main` から作業用ブランチを作成 → `./{ジョブ名}/force-XXXX` にクローン → `sft`（引数なし） を実行
2. `sft`（引数なし）: 組織に接続（個人用の Sandbox など）→ VS Code を起動 → `sft doctor`（フック・`sf-tools/release/<ブランチ>/` の準備・LWC の部品）→ デバッグログの取り始め → メニュー（ランチャー）を起動
3. ランチャー: Check / Dryrun / Deploy / Push & PR / SwitchOrg（VS Code のターミナルでは Start は出ない）
4. `sft push`: `origin/main` を取り込み → カレント配下だけをコミット（検証のあと、VS Code でメッセージを入力）→ プッシュ → 次の PR 先があれば PR を出すか聞く
5. `sft pr`: 次の PR 先を判定して、PR を作る（3.3）。PR のマージで、wf-release が対応する組織へリリースする

---

## 4. CI/CD ワークフロー全体像

### 4.1 セルフコンテインド WF パターン

ワークフローの定義は各 Salesforce プロジェクト（force-*）の `.github/workflows/` に **内包**する（reusable workflow を呼ばない）。`sf-tools/templates/.github/workflows/` が唯一の正本であり、`sft project create` がコピーする。

```
sf-tools（テンプレートの正本）                force-* リポジトリ（完全内包版）
templates/.github/workflows/  ─project create→   .github/workflows/
├── wf-validate.yml                        ├── wf-validate.yml
├── wf-sequence.yml                        ├── wf-sequence.yml
├── wf-release.yml                         ├── wf-release.yml
└── wf-metasync.yml                        └── wf-metasync.yml
```

**設計理由:** reusable workflow を通じた SF-TOOLS リポジトリへの依存をなくし、各プロジェクトのワークフローが独立して動作する。WF を変更する場合は `sf-tools/templates/` を更新し、`sft project update-workflows` で各プロジェクトへ反映する（管理者が手動で実行し、作業用ブランチ → PR で入れる。詳細は `doc/design/wf-distribution-strategy.md`）。

処理の中身は `sft ci <手順>`（`src/core/ci/`）。sft の版は、各プロジェクトの `sf-tools/package.json`・`package-lock.json` に固定し、ワークフローは `npm ci --prefix sf-tools --ignore-scripts` で入れる（ローカルの開発者と同じ版が動く）。sft の版の変更は PR で入り、`sft project upgrade` が書き換える。

### 4.2 ワークフロー一覧

ファイル名・トリガーの正本は、各ワークフロー（`templates/.github/workflows/*.yml`）本体の冒頭コメント。ジョブ名・concurrency の一覧は `doc/design/wf-distribution-strategy.md` の 2.1。読み物としての一覧は、文書サイトの `site/admin/workflows.html`。

| ワークフロー（Actions の画面での名前） | 目的 | ブロック |
| :--- | :--- | :--- |
| **wf-validate**（`[validate] デプロイ前検証`） | PR の作成・更新で dry-run 検証 → PR にコメント投稿 | main / staging への PR で、失敗時ブロック（必須チェック） |
| **wf-sequence**（`[sequence] マージ順序チェック`） | main / staging への PR で、一方通行の順序（R1）・環境ブランチ（R3）のチェック | 順序外・環境ブランチからの PR をブロック（必須チェック） |
| **wf-release**（`[release] デプロイ`） | PR のマージで、一方通行の決まり（R0〜R3）を確かめ直し、対応組織へリリース → リリースの印 → Slack 通知 | マージは止められないが、破っていれば組織へ出さない（最後の守り） |
| **wf-metasync**（`[metasync] メタ同期`） | 本番組織のメタデータを main へ定期同期 | — |

**必須チェック:** Ruleset（`protect-main` / `protect-staging` / `protect-develop`）に登録するのは、ワークフローの**ジョブ名だけ**（main / staging は `デプロイ検証`・`順序チェック`、develop は `デプロイ検証` だけ。`順序チェック`（wf-sequence）は main / staging への PR でしか動かず、develop への PR には結果が出ないため。正本は `src/core/shared/branches.ts` の `requiredStatusCheckNames` / `requiredStatusCheckNamesFor`）。`ワークフロー名 / ジョブ名` の形では永久に満たされず、PR がマージできなくなる。ジョブ名を変えるときは、既存の force-* の Ruleset も直す（食い違いは `sft project status` が検出する）。デプロイ対象のない PR は、ジョブは残りの手順を飛ばして成功で終わる（判定を別のジョブにしないのは、Actions の料金がジョブごとに 1 分単位のため）。

### 4.3 Slack 通知

| イベント | 通知内容 |
| :--- | :--- |
| リリース成功/失敗（wf-release） | リリース先・PR 情報・Actions ログへのリンク（デプロイ対象がなくスキップしたときは通知しない） |
| 順序外・環境ブランチからの PR（wf-sequence） | 理由（どの段階に出ていないか）・PR 情報 |
| 一方通行の決まりでリリースを止めた（wf-release） | 「リリースを止めました」・PR 情報・Actions ログへのリンク（組織は変わっていない） |

wf-validate の結果は、Slack ではなく PR のコメントで知らせる。wf-metasync が Slack に通知するのは、秘密の疑い・公開リポジトリ・除外の設定でコミットに入らないファイルがあるときだけ（ほかの失敗は、ジョブが失敗するだけ）。

---

## 5. 各ワークフロー詳細

### 5.1 wf-validate（PR 検証）

PR の作成・更新（opened / synchronize / reopened。マージ先は問わない）をトリガーに、`sft release` を **検証モード（`--release` なし = dry-run）** で実行する。

**処理フロー:**
1. 手順「デプロイ対象ファイルを確認」: `sf-tools/release/<ソースブランチ名>/` のターゲットファイルに実質的な行がなければ、検証をスキップする
2. ジョブ「デプロイ検証」: PR の先端のコミットを `force-promote-check/` に取得し、`sft ci validate-stack`（`promote-check --only stack` = R0・R2。積み重ね）を実行する。**組織にログインする前に終える**（PR の作者が書き換えられる sft を、組織の認証情報がある環境で動かさないため）
3. マージ先ブランチに応じて接続する Salesforce 組織を選択し、JWT でログイン。2 の確認で破っていれば、dry-run をせずに失敗する
4. `branch_name.txt` にソースブランチ名を書き、`sft release` を検証モードで実行
5. 検証結果を **PR にコメントとして投稿**（成否・ログ付き。毎回、新しいコメントを追加）
6. 検証失敗時はジョブが失敗する。main / staging への PR では、必須チェックのため、マージできない（それ以外への PR は、表示だけ）

**接続先の切り替え:**
| マージ先 | 認証情報（Secret / Variable） | 接続組織 |
| :--- | :--- | :--- |
| main | `SF_CONSUMER_KEY_PROD` / `SF_USERNAME_PROD` / `SF_INSTANCE_URL_PROD` | 本番組織 |
| staging | `SF_CONSUMER_KEY_STG` / `SF_USERNAME_STG` / `SF_INSTANCE_URL_STG` | ステージング組織 |
| develop / その他 | `SF_CONSUMER_KEY_DEV` / `SF_USERNAME_DEV` / `SF_INSTANCE_URL_DEV` | 開発組織 |

`SF_CONSUMER_KEY_*` は Secret、`SF_USERNAME_*`・`SF_INSTANCE_URL_*` は Variable。全組織共通: `SF_PRIVATE_KEY`（JWT Bearer Flow 用 PEM 秘密鍵を 1 行の Base64 にした値。Secret）。
DEV の組織を登録していない構成（main のみ・main + staging）で、main / staging 以外へ PR を出すと、ログインで失敗する。

### 5.2 wf-sequence（マージ順序チェック）

main / staging への PR 時（opened / synchronize / reopened）にプロモーション順序を検証する（develop への PR では動かない）。
**branches.txt は常に `origin/main` から読み込む**（PR のマージコミットには含まれない場合があるため）。
順序チェックの判定の手順は、ソースブランチのターゲットファイルに実質的な行がなければ、順序チェックをスキップする（ソースが環境ブランチのときは、スキップしない）。

**動作:**
- マージ元が branches.txt 記載のブランチ（環境ブランチ）→ **エラーでブロック**（PR へのコメント + Slack 通知も行う）
- 順序外（PR の先端のコミットに、1 つ前の段階のリリースの印がない。例: develop に出したあとで変更したコミットを staging へ）→ **エラーでブロック**（「⛔ 一方通行の決まりにより、この PR はマージできません」のコメント（同じ PR では既存のコメントを更新）+ **Slack 通知**）
- branches.txt が見つからない・構成が正しくない場合 → **エラーでブロック**（判断できないときは止める。R0）
- 順序 OK → 正常終了（以前の ⛔ のコメントがあれば「✅ 問題ありません」に更新）
- 判定は `sft ci promote-check --pr <番号> --only sequence --json`（PR の先端のコミットを `force-promote-check/` に取得して、その中で実行）

**設計判断:** 順序は、開発者がランチャー（`sft pr`）を使う限り守られる。ランチャーを使わずに GitHub 上で直接 PR を作った場合も、警告ではなく失敗で止める。前の段階を飛ばしたリリースで本番だけが失敗する事故を、仕組みで防ぐため（`doc/design/one-way-promotion-design.md`）。判定は、PR を作った時点で行う（push だけでは、どの段階へ出すか分からないため）。

### 5.3 wf-release（リリース実行）

PR が main / staging / develop にマージされたあとに、マージ先ブランチに対応する Salesforce 組織へリリースを実行する。手動の workflow_dispatch はない（PR を通らずに組織へ出す道をなくすため）。失敗したリリースのやり直しは、その実行の「Re-run jobs」。

**処理フロー:**
1. 手順「デプロイ対象ファイルを確認」: ターゲットファイルに実質的な行がなければ、リリースをスキップする（Slack にも通知しない）
2.  リリース先情報を GitHub Actions Summary に記録
3. **一方通行の確認（最後の守り）**: PR の先端のコミットを `force-promote-check/` に取得し、`sft ci promote-check --pr <番号>`（`--only` なし = R0〜R3）を実行する。破っていれば、組織へ出さずに失敗する。PR の先端の sft は、**組織にログインする前に**動かして終える（ログイン後だと、組織の認証情報がある環境で PR のコードが動くため）
4. マージ先に応じた組織だけに JWT で認証（main → prod、staging → staging、develop → develop）
5. `sf-tools/release/branch_name.txt` にソースブランチ名を書く（ローカルでは `sft doctor` が書く）
6. `sft release --release --no-open --target <alias>` を実行
7. 成功したら、PR の先端のコミットに、リリースの印（commit status `sf-tools/released-<段階>`）を付ける（3 回まで試し、だめならジョブを失敗にする。権限 `statuses: write`）
8. 成否に関わらず **Slack へ結果を通知**（止めたときは「リリースを止めました」）

同時実行の制御: マージ先のブランチごとに、1 つずつ動く（待機中のものも、すべて残す）。ジョブ名「リリース実行」は、必須チェックと重ならない名前にしてある（同じコミットが次の段階の PR にも使われるため。`doc/design/wf-distribution-strategy.md` の 2.1）。

### 5.4 下流ブランチへの伝播はしない

main の変更を staging・develop へ自動でマージするワークフローはない。サーバーで全員のブランチへ一斉にマージすると、作業中の手元と食い違い、コンフリクトを解けないため。main の最新は、開発者の PC で `sft push` が取り込む。環境のブランチは、PR で上がってくる作業用ブランチだけで更新され、main とずれてよい（組織と中身の一致は、上りの PR の一方通行の決まりで守る。`doc/design/one-way-promotion-design.md` 2.7）。

### 5.5 wf-metasync（本番組織の自動同期）

**実行スケジュール:** `cron: "0 0 * * 1-5"`（UTC 0:00 = JST 9:00、平日、毎日 1 回。`--full` 付き）と `cron: "0 3-10/3 * * 1-5"`（UTC 3:00 / 6:00 / 9:00 = JST 12:00 / 15:00 / 18:00、平日のみ、3 時間おき）。変更の検知（Variable `SF_METASYNC_DETECT` が on のとき。shadow は、判定を記録するだけで、取得は省かない）が「変更なし」なら、全件取得を省く（`--full` の回と手動の実行は、省かない）。手動の workflow_dispatch もある（`sft project create` のセットアップの最後と、`sft project verify` が起動する）。同時実行は、1 つずつ（concurrency `metasync`）。

**処理フロー:**
1. main ブランチを全履歴付きでチェックアウト（直近のマージの確認（削除の守り S5）に、履歴が要るため。`PAT_TOKEN` で checkout することで、後続の push が Ruleset `protect-main` / `protect-staging` をバイパス可能。PAT の持ち主が Admin のとき）
2. Node.js / Salesforce CLI / sft をインストール
3. 本番組織（エイリアス `prod`）に JWT Bearer Flow で認証（`SF_PRIVATE_KEY` / `SF_CONSUMER_KEY_PROD` / `SF_USERNAME_PROD` / `SF_INSTANCE_URL_PROD`）
4. `sft metasync` を実行
5. `sf-tools/config/metadata.txt` に定義されたメタデータタイプを、一時プロジェクトへ一括 retrieve（一時的なエラーは 1 回だけやり直す）→ main の「同期の対象のフォルダ」を、取得結果と同じにする（追加・変更・**削除**。削除には安全の守り S2〜S5 があり、当たったものは保留）。設計: `doc/design/sf-metasync-redesign.md`
6. 変更がある場合: git commit → push（main へ直接 push。`--no-verify`）。staging・develop のブランチへは伝播しない。削除の保留（S2〜S4）か、除外の設定でコミットに入らないファイルがあるときは、これらを行ったあと終了コード 3（ジョブは失敗として表示される）
7. 変更がない場合: 何もせず正常終了（削除の保留があるとき・除外の設定でコミットに入らないファイルがあるときは、終了コード 3）

詳細は `src/core/daily/metasync.ts` の冒頭コメントと `doc/dev-reference.md`。

**対象メタデータタイプ:**
force-* の `sf-tools/config/metadata.txt` の設定に従う。このファイルは force-*（Salesforce プロジェクト）の管理者が、同期するメタデータタイプを定義する。1 行 1 タイプ、`#` でコメント、空行は無視。雛形（`templates/sf-tools/config/metadata.txt`）は、Developer Edition でリリース・削除を確認した標準セットを有効にしている（種類ごとの可否は `config/metadata-capability.txt`・`sft admin test-types`）。

---

## 6. デプロイ定義ファイル

### 6.1 ファイル配置

```
sf-tools/release/<作業用ブランチ名>/   ← force-* のリポジトリの中（作業用ブランチと一緒にコミットする）
├── deploy-target.txt    # 追加/更新対象
└── remove-target.txt    # 削除対象
```

作業用ブランチで `sft doctor`（`sft`（引数なし） が動かす）が、ディレクトリを作り、ファイルがなければ雛形（`config/install/release/`。`sft project create` が丸ごとコピーする `templates/` には置かない）からコピーする。`main` では作らない。

`sf-tools/release/branch_name.txt` にブランチ名を書き込むことで、どの release ディレクトリを参照するかを `sft release`・`sft check` に伝える（Git の管理外の手元のファイル。ローカルでは `sft doctor`、GitHub Actions では wf-validate・wf-release が、ソースブランチ名を書く）。

### 6.2 deploy-target.txt の形式

書き方の詳細は、文書サイトの `site/reference/target-files.html` を参照。

内部動作:
- `[files]` セクション（最初のマーカーより前の行を含む）→ `sf project generate manifest --source-dir` 引数に変換
- `[members]` セクション（`種別名:メンバー名`）→ `sf project generate manifest --metadata` 引数に変換（部分デプロイ用）
- 両者は別々にマニフェストを生成して 1 つの `package.xml` に統合し、`sf project deploy start --manifest` で検証・リリースする（同時に渡すと、sf CLI が共通部分だけを返すため）。remove-target.txt は `destructiveChanges.xml` にして `--pre-destructive-changes` で渡す（削除が先）
- deploy-target.txt の `[files]` の `.cls` に `@isTest` があれば、`--test-level RunSpecifiedTests` と `--tests <クラス名>` を付ける
- 検証の内容（`sft check`）は 3.6

### 6.3 デプロイ対象なしの扱い

deploy-target.txt と remove-target.txt の両方が空（コメント・空行・`[files]`・`[members]` のみ）の場合、wf-validate・wf-sequence・wf-release は判定の手順で、残りの手順を飛ばす（必須チェックとしては成功）。`sft release` を直接実行した場合も、「デプロイ対象なし。正常終了します。」で終了コード `0` で終わる。CI でも失敗扱いにはならない。
deploy-target.txt が空で remove-target.txt にだけ対象があれば、削除だけを行う。

---

## 7. セットアップ要件

### 7.1 GitHub Secrets / Variables（force-* リポジトリに設定）

すべて `sft project create` が登録する（再登録は `sft project update-secret`・`reconnect`・`add-tier`）。手で設定する必要はない。

| 名前 | 種別 | 用途 |
| :--- | :--- | :--- |
| `SF_PRIVATE_KEY` | Secret | JWT Bearer Flow 用 PEM 秘密鍵を 1 行の Base64 にした値（全組織共通） |
| `SF_CONSUMER_KEY_PROD` | Secret | 本番組織のアプリ（外部クライアントアプリケーション）のコンシューマー鍵 |
| `SF_CONSUMER_KEY_STG` | Secret | ステージング組織のアプリのコンシューマー鍵（`add-tier` でも登録） |
| `SF_CONSUMER_KEY_DEV` | Secret | 開発組織のアプリのコンシューマー鍵（`add-tier` でも登録） |
| `PAT_TOKEN` | Secret | GitHub Classic PAT（`repo` + `workflow` スコープ。持ち主はリポジトリの Admin）— wf-metasync が main に直接 push するために必要（main・staging の Ruleset のバイパスと、`.github/workflows/` の変更を含む push のため） |
| `SLACK_BOT_TOKEN` | Secret | Slack API の Bot Token |
| `SF_USERNAME_PROD` / `_STG` / `_DEV` | Variable | 各組織の接続ユーザー名 |
| `SF_INSTANCE_URL_PROD` / `_STG` / `_DEV` | Variable | 各組織の接続 URL（例: `https://login.salesforce.com`） |
| `SLACK_CHANNEL_ID` | Variable | 通知先 Slack チャンネル ID |
| `SF_ORG_*` | Variable | 組織の情報（`sft project status` の表示用） |
| `SF_METASYNC_*` | Variable | metasync の変更検知などの設定（任意。設計: `doc/design/sf-metasync-redesign.md`） |

JWT の秘密鍵・証明書は、`sft project create` が `openssl` で生成し（`~/.sf-jwt/<リポジトリ名>/`）、外部クライアントアプリケーションを組織ごとに自動作成して、コンシューマー鍵を取得する（設計: `doc/design/jwt-auth-spec.md`）。
PAT の作成は、Note・Scopes・Expiration を入力済みの作成ページをブラウザで開き、貼り付けた Token のスコープと Admin 権限を確かめてから登録する。

### 7.2 GitHub リポジトリ設定

`sft project create` が自動で設定する（どれが失敗しても WARNING で続行する）。
- **基本設定（`gh repo edit`）:** 既定のブランチ main・マージの方法をすべて許可・マージ後のブランチの自動削除を無効 など
- **Ruleset `protect-main` / `protect-staging` / `protect-develop`:** 削除の禁止・強制プッシュの禁止・必須のステータスチェック（ジョブ名だけ: main / staging は `デプロイ検証`・`順序チェック`、develop は `デプロイ検証` だけ。4.2）。バイパスはリポジトリの Admin。ブランチ構成に関係なく 3 つを作る。無料プランの Private リポジトリなど、Ruleset が使えない場合は、マージは止まらない
- **ブランチ構成:** `sf-tools/config/branches.txt` に記載されたブランチが存在すること

### 7.3 ローカル環境

`sft project create` と `sft doctor` が、`git` / `gh` / `node` / `npm` / `sf` / `code` の有無を確認する（利用者向けの手順は `site/guide/install.html`）。
- Git（Windows は Git Bash）。対象は Windows と macOS
- GitHub CLI（`gh` コマンド。認証済みであること）
- Node.js 24 / npm
- Salesforce CLI（`sf` コマンド。**npm 版が前提**。Windows の Git Bash で公式インストーラー版を使うと、成功しても終了コード 1 になるため）
- Visual Studio Code（`code` コマンドが PATH に含まれること）
- 管理者のみ: `openssl`（JWT の鍵の生成）

---

## 8. 設計上のトレードオフと判断

| 判断 | 理由 |
| :--- | :--- |
| 本番同期を PR なしの直接 push にした | 数時間おき（平日の日本時間 9・12・15・18 時）の同期に承認は不要。ボットコミットで手動コミットと区別可能。管理者の負担を最小化。PAT_TOKEN で Ruleset（必須チェック）をバイパスする（PAT の持ち主が Admin のとき）。 |
| 下りの伝播（main → staging・develop）をしない | サーバーでの一斉のマージは、作業中の手元と食い違い、コンフリクトを解けない。main の最新は、開発者の PC で `sft push` が取り込む。 |
| ローカルから共有環境（本番・staging・develop の組織）へは、dry-run を含めて実行させない | 共有環境への反映は、GitHub にコミットし、PR のレビューを通して、GitHub Actions だけで行う。名前を付け替えた共有の組織も、組織 ID と種類の確認で止める（誤操作の防止。共有環境の認証情報は GitHub Secrets にあり、手元にはない）。 |
| 一方通行の決まりを、仕組みで強制する | 前の段階を飛ばしたリリースで、本番だけが失敗する事故を防ぐため。Hotfix の例外・wf-release の手動の実行はない。Ruleset が効かない組織でも、wf-release が組織を守る。 |
| 環境ブランチ間の直接マージはブロック | 意図しない変更の混入を防止。作業用ブランチ経由を強制し、各環境のデプロイ内容を追跡可能にする。 |
| ターゲットファイルが空なら正常終了（WF はスキップ。終了コードは 0） | CI でリリース定義だけ先に準備する運用を許容するため。 |
| セルフコンテインド WF + `sf-tools/templates/` 一元管理 + sft の版をプロジェクトに固定 | reusable workflow を通じた SF-TOOLS への依存をなくし、各プロジェクトのワークフローが独立して動作する。ローカルと Actions で同じ版の sft が動くため、再現性がある。版の更新・WF の更新は、管理者が PR で入れる。 |
| sft の版をプロジェクトに固定し、自動更新しない | 開発者ごとに版がずれると、ローカルと Actions で結果が変わるため。更新は管理者が `sft project upgrade` で PR に入れる。開発者のパソコンに入れた sft は、その版に自動でそろう。Salesforce CLI などの更新は、人が `sft update-cli` で行う。 |
| 本番の変更を定期同期（平日 3 時間おき）で main へ取り込む | 古いコードベースでの開発によるデグレを防止する（作業用ブランチは、`sft push` で main を取り込む）。 |
| branches.txt でブランチ構成を動的化 | プロジェクト規模に応じて 1〜3 階層を選択可能にする。wf-sequence は origin/main から読み込む。 |
| `sft pr` で次の PR 先を自動判定 | マージ順序の間違いを防止。PR の作成まで進められる。 |
