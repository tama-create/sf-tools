# 段階（tier）の増減 設計書

> 実装の正本は、`src/core/project/project-tier.ts`（add-tier・remove-tier）・`src/core/shared/branches.ts`（段階の判定）・`src/core/ci/ci-check-branch.ts`（ワークフローでの判定）・`src/core/project/project-status.ts`（診断）の冒頭コメント。食い違うときは、コードが正。
> 目的: `sf-tools/config/branches.txt` を、段階（main / staging / develop）の**唯一のスイッチ**にする。行を足せば段階が動き、消せば止まる。セットアップのやり直しなしに、増やしたり減らしたりできる。

## 1. 方針

1. **段階の正本は、origin/main の `branches.txt` だけ。** ワークフローも手元のコマンドも、origin/main の `branches.txt`（PR のマージ結果ではなく、常に main）を読んで、段階が有効かを決める
   - main は、常に有効（`branches.txt` に main の行がなくても有効）
   - `branches.txt` にない段階は、**ブランチや Secrets が残っていても、リリース・検証をしない**
2. **`sft project remove-tier` は、`branches.txt` から行を消す PR を作るだけ。** ブランチも Secrets / Variables も、既定では残す（残しても、段階が無効なら使われない。残しておけば、戻すときに行を足すだけで済む）。ブランチを消さないのは、まだ main に入っていない変更を失わないため
3. **戻すときは `sft project add-tier`。** ブランチと接続情報が残っていれば、**つなぎ直さずに、`branches.txt` に行を戻す PR だけを作れる**（4 章）。残っていなければ、つなぎ直す
4. 接続情報を本当に消したいとき（組織を別の用途に回すなど）は、**行を消す PR をマージしたあとに**、`remove-tier <段階> --purge-secrets` で消す（3.3）。PR のマージ前に消すと、PR をやめたときに接続情報だけが失われるため
5. **段階は、最初に作った構成に縛られない。** 1 段階で作ったプロジェクトも、`add-tier` で 2・3 段階に増やせる。上限は 3 段階（名前は main / staging / develop の固定）。順番の決まり（develop には staging が要る）と、段階ごとに別の Salesforce 組織が要ることだけが条件
6. ワークフローの変更は、雛形（`templates/.github/workflows/`）を直し、各 force-* には `sft project update-workflows` で配る

**不変条件**（実装とテストで守る）:

- 無効の段階へは、**どの経路でも**（PR のマージ・PR の検証）、組織に書き込まない
- main は、常に有効
- 段階を判定できない（main を取得できない）ときは、書き込む側に倒さない（ジョブを失敗にする）

## 2. 段階の判定

### 2.1 `branches.txt` の中身の規則

段階の有効・無効を決めるところは、すべてこの規則で読む（`src/core/shared/branches.ts`）。

- 段階の名前は `main` / `staging` / `develop` だけ。ほかの名前の行は、段階としては無視する（警告）
- 同じ名前が 2 行あっても 1 つとして扱う。`main` の行がなくても main は有効
- **develop は、staging が有効なときだけ有効。** develop があって staging がない誤った構成では、develop を止める（`sft project status` は ERROR を出す）。止める側に倒すのは、不変条件（迷ったら書き込まない）のため
- 戻り値は main・staging・develop の順に並べ直す（`branches.txt` の並びには頼らない）

| `branches.txt` | 有効な段階 | 表示 |
|---|---|---|
| ない・空（段階の行がない） | main だけ | 警告 |
| main / staging / develop | main・staging・develop | ― |
| main / staging | main・staging | ― |
| main / develop（staging がない） | main だけ（develop は無効） | 警告「develop は、staging がないため、段階として無効です」 |
| 名前でない行（例: `uat`）を含む | その行を除いたもの | 警告「uat は段階の名前ではないため、無視します」 |
| 同じ名前が 2 行 | 1 つ | ― |
| main の行がない（staging だけなど） | `main` を先頭に足したもの | ― |

- 一方通行の確認（`sft ci promote-check`）は、同じ規則を**厳密に**読む（`branches.txt` がない・main の行がない・構成の誤りは、判断できないとして止める。`doc/design/one-way-promotion-design.md` 2.2）
- **保護するブランチの判定**（`sft push`・pre-push フックなど）は、`branches.txt` の全行を使う。段階を外したブランチも、誤って直接 push しないよう、保護は外さない（保護を緩めない側に倒す）

### 2.2 ワークフローでの判定

- 判定は、`sft ci check-branch`（wf-validate の「対象ファイル確認」・wf-release の「リリース対象確認」）が行う。入力は PR の元のブランチとマージ先で、結果は `skip=true|false`。`skip=true` のとき、組織に書き込むジョブ（wf-validate の「デプロイ検証」・wf-release の「リリース実行」）は動かない
- **PR のマージの経路も、PR の検証の経路も、必ずこの判定を通る**。無効の段階には、リリースも検証もしない
- main を取得できないときは、段階を判定できないので、ジョブを失敗にする（有効か分からないまま、組織に書き込まない）。`branches.txt` が main にないときは、判断の材料がないので、警告を出して今までの動き（3 つの段階を有効とみなし、各ワークフローの判定に任せる）にする

| ワークフロー | マージ先 | 使う組織 | 無効のとき |
|---|---|---|---|
| wf-validate | main | PROD | （常に有効） |
| | staging | STG | `skip=true`（検証しない） |
| | それ以外（develop・feature など） | DEV | develop が無効なら `skip=true`（「develop の段階がないため、この PR は検証しません」） |
| wf-release | main・staging・develop | マージ先の組織 | `skip=true`（リリースしない） |

- 必須チェックへの影響: main への PR は、判定で止まらない。staging への PR は、staging が有効なら通常どおり。staging が無効なのに staging への PR が出たときは、検証が skip され、必須チェックは GitHub の仕様で「スキップ」の扱いになる（staging を外したあとは、staging への PR を出さない運用。`sft pr` は `branches.txt` で次の PR 先を案内するので、staging を案内しない）
- `wf-sequence.yml`（順序の確認）は、`branches.txt` を読んで順序を確かめるだけで、組織にもブランチにも書き込まない。`wf-metasync.yml` は、main の同期だけを行う（段階の判定は要らない）

## 3. `sft project remove-tier`

管理者向けのコマンド（警告ボックス＋確認。GitHub Actions の上でも省かない）。

```
sft project remove-tier develop                  # develop の段階を外す
sft project remove-tier staging                  # staging の段階を外す（develop がないときだけ）
sft project remove-tier develop --purge-secrets  # 接続情報を消す（行を消す PR のマージ後）
```

### 3.1 配る順番（大事）

`remove-tier` で行を消しても、force-* のワークフロー（wf-release・wf-validate）が古いままだと、リリース・検証が止まらない。そのため、次の順にする。

1. sf-tools を新しい版にして、各 force-* で `sft project update-workflows` を実行し、新しいワークフローを、通常の変更と同じ順序（develop → staging → main）で main まで入れる
2. `sft project remove-tier develop` を実行する。**origin/main のワークフローが段階の切り替えに対応していなければ、止める**（3.2 の 2）
3. できた PR（`branches.txt` から develop を消す）をマージする。この時点から、develop のリリース・検証が止まる

### 3.2 処理の流れ

1. 段階が staging / develop か・force-* か・origin から owner/repo を求める
2. origin/main の `branches.txt` を読む（読めなければ止める）。その段階の行がない → 止める（すでに外れている）。staging を外すのに develop の行がある → 止める（develop を先に外す）
3. origin/main の `.github/workflows/` が、段階の切り替えに対応しているかを確かめる（`tierSwitchWfProblems`）。wf-release・wf-validate は、`sft ci check-branch` を呼んでいること。wf-metasync は、`sft metasync` を呼び、コメント以外に `git push` がないこと。`wf-propagate.yml` が残っていれば、対応していない扱い。していなければ、「sf-tools を更新し、`sft project update-workflows` でワークフローを main まで入れてから、実行してください」と出して止める
4. 影響を表示する（読み取りのみ）:
   - その段階にだけあって、main にない変更（最大 20 行と件数）。「ブランチは消さないので、この変更は失われません。ただし、段階を外すと、リリースされなくなります」
   - その段階をマージ先にする、開いている PR。「マージしても、リリースされなくなります（PR の検証もされません）」
   - その段階の Secrets / Variables の名前（値は出さない）。「残します（使われません）。消すには、PR のマージ後に `--purge-secrets`」
   - その段階のブランチを対象にする Ruleset（名前と対象だけ）。「残します。段階が無効のあいだは、その段階への PR を出さないでください」
5. 管理者向けの警告 → gh の認証ユーザーの確認 → 「続行しますか？」→ 未コミットの変更があれば止める
6. 作業用ブランチ `system-remove-tier-<段階>-<YYYYMMDDHHMMSS>` を origin/main から作り、`branches.txt` から、その段階の行（前後の空白・CR を除いて一致する行）だけを除いて、commit → push → `gh pr create --base main`。実行前のブランチ（管理者用のクローンでは admin）に戻る
7. 次にすることを表示する: PR をマージすると止まる・ブランチと接続情報は残した（戻すときは `add-tier` で、行を戻すだけで済む）・接続情報を消すなら、マージ後に `--purge-secrets`・ブランチを消すなら手で（消す前に 4 の「その段階にだけある変更」を確かめる）・組織の外部クライアントアプリは残した・Ruleset は残した

- **組織には触れない**（外部クライアントアプリ・ユーザーは残す）。組織を別の用途に回すとき、CI 用のアプリが残っていても害はない。消すかは人が決める
- **GitHub の設定（Secrets / Variables・Ruleset・ブランチ）も変えない。** 変えるのは、`branches.txt` の PR だけ。PR をやめれば（閉じれば）、何も変わっていない状態に戻る
- 途中の失敗で残ったもの（作業用ブランチなど）は、自動では戻さない。何が残るかは、`project-tier.ts` の冒頭コメントにある

### 3.3 `--purge-secrets`（接続情報を消す）

1. 3.2 の 1・2 と同じ確かめ。ただし、origin/main の `branches.txt` に、その段階の行が**ない**こと（PR がマージ済み）を求める。ある → 止める
2. その段階の Secrets / Variables の一覧（名前だけ）を表示する。1 つもなければ、その旨を表示して終了する
3. 管理者向けの警告 → gh の認証ユーザーの確認 → 確認（「消すと、この段階の組織に、CI からつながらなくなります。戻すときは `add-tier` で、つなぎ直します」。Secret の値は、消すと戻せない）
4. 1 つずつ消し、それぞれの結果（消した・なかった・失敗）を表示する。失敗が 1 つでもあれば終了コード 1。もう一度実行すると、残っているものだけを消す（何度実行しても同じ結果になる）

- 消す名前は、決まった一覧（`SF_CONSUMER_KEY_<接尾辞>`・`SF_USERNAME_<接尾辞>`・`SF_INSTANCE_URL_<接尾辞>`・`SF_ORG_ID_<接尾辞>`・`SF_ORG_NAME_<接尾辞>`・`SF_ORG_KIND_<接尾辞>`・`SF_ORG_CHECKED_<接尾辞>`。`add-tier` が登録するもの）だけ。ほかの名前は消さない
- 段階が無効になってから消すので、消している途中に、その段階へのリリース・検証が動くことはない

### 3.4 やらないこと

- **ブランチを消さない**
- **main を外すことはできない**（main は必須）
- 組織の中のもの（外部クライアントアプリ・DebugLevel など）は消さない

## 4. `sft project add-tier`（戻すとき）

- **つなぎ直さずに戻す**: Salesforce 組織への接続の前に、その段階の接続情報（`SF_CONSUMER_KEY_<接尾辞>`（Secret）・`SF_USERNAME_<接尾辞>`・`SF_INSTANCE_URL_<接尾辞>`（Variable））が GitHub に残っているか（名前の有無だけ。Secret の値は読めない）を確かめる
  - 3 つとも残っている → 残っている接続情報（組織名・ユーザー名・確認日時）を表示し、「つなぎ直さずに、段階だけ戻しますか？」と聞く。はい → 接続を飛ばして、ブランチ・PR の手順へ進む（`branches.txt` に行を戻す PR だけを作る）。いいえ → つなぎ直す（ブラウザでログイン）
  - 1 つでも欠けている → 聞かずに、つなぎ直す
  - 残っている接続情報が、今も使えるか（組織のアプリが消されていないか・ユーザーが無効になっていないか）は、ここでは確かめられない（Secret の値を読めないため）。PR をマージしたあとの最初の検証・リリースで分かる。そのことを表示する
- リモートにブランチがすでにある（`remove-tier` で残したもの）ときは、作らずに進み、**main より遅れている本数**を表示する

## 5. `sft project status` の診断

- 段階が `branches.txt` にないのに、その段階の**ブランチ**がリモートにある → INFO「develop ブランチは残っていますが、段階としては無効です」
- 段階が無効なのに、その段階の **Secrets / Variables** が残っている → INFO「develop の接続情報が残っています（使われません）」
- origin/main のワークフローが、段階の切り替えに対応していない → WARNING（`branches.txt` から行を消しても、リリース・検証は止まらない。`sft project update-workflows` で更新する）
- 段階が無効なのに、その段階のブランチを対象にする Ruleset が残っている → INFO
- `branches.txt` に、段階の名前でない行がある・develop があって staging がない → WARNING / ERROR（2.1 の規則）

## 6. テスト

- **段階の判定**（`tests/ts/shared/branches.test.ts`）: 2.1 の表の行ごと。保護するブランチの判定が、全行を使うこと
- **ワークフローの判定**（`tests/ts/ci/`）: マージ先ごとの `skip` と使う組織／`branches.txt` がある・ない・main を取得できない・段階の名前でない行がある・CR や前後の空白がある／無効の段階で、PR のマージも手動の実行も、`skip=true`／ワークフローの雛形で、組織に書き込むジョブの条件が `skip` を見ていること
- **`add-tier`・`remove-tier`**（`tests/ts/project/project-tier.test.ts`）: 段階がない・develop があるのに staging を外す・ワークフローが対応していない → 止まる／影響の表示（main にない変更・開いている PR・接続情報の名前。値を出さない）／作る PR の `branches.txt` から、その段階の行だけが消える（コメント・ほかの行は残る。CR・前後の空白があっても一致する）／Secrets / Variables・Ruleset・ブランチを変えない／`--purge-secrets`: 行がまだある（PR が未マージ）と止まる・決まった一覧の名前だけを消す・一部の失敗で終了コード 1・もう一度実行すると残りだけを消して 0／`add-tier`: 接続情報が 3 つとも残っているとき、はいでつなぎ直さずに PR だけ作る・いいえでつなぎ直す・1 つでも欠ければ聞かずにつなぎ直す・既存のブランチが遅れているとき本数を表示する
- **`status`**: 5 章の表示
- **e2e のシナリオ `tier-switch`**（`tests/e2e/scn-tier.ts`）: 対象は、`run.ts` が残したテスト用リポジトリ。新しい組織は使わない。外して戻す段階は、いちばん下の有効な段階（3 段階なら develop・2 段階なら staging）。段階を変えるため、ほかのシナリオのあと、最後に動かす

  | # | 操作 | 合格の条件 |
  |---|---|---|
  | 1 | 管理者用のクローンで `remove-tier <対象の段階>`（確認に Y） | PR ができる。Secrets / Variables・Ruleset・ブランチが、実行の前と同じ |
  | 2 | その PR をマージする | origin/main の `branches.txt` に対象の段階がない |
  | 3 | feature ブランチから対象の段階への PR（デプロイ対象のある、小さな Apex）を作る | wf-validate の「対象ファイル確認」のログに「段階として無効」。「デプロイ検証」は skipped |
  | 4 | 3 の PR をマージする | wf-release の「リリース対象確認」のログに「段階として無効」。「リリース実行」は skipped |
  | 5 | 対象の段階のブランチの SHA | 変わらない（伝播しない） |
  | 6 | `add-tier <対象の段階>`（接続情報が残っているので、「つなぎ直さずに戻す」に Y） | ブラウザのログインなしで PR ができる |
  | 7 | 6 の PR をマージする | origin/main の `branches.txt` に対象の段階がある |
  | 8 | feature ブランチから対象の段階への PR をもう一度作る | wf-validate の「デプロイ検証」が動き、成功する。PR は、マージせずに閉じる |

  - 組織に書き込まないことは、組織に書き込むジョブ（「デプロイ検証」「リリース実行」）が skipped であることで確かめる
  - 後始末（中断・失敗を含め、必ず行う）: 対象の段階の行が origin/main にないまま終わったら、元の `branches.txt` の中身で書き戻す。3・8 の PR とブランチは閉じて消す。終了時に、Secrets / Variables・Ruleset が、実行の前と同じであることを確かめる
