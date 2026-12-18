# 一方通行のリリース（develop → staging → main） 設計書

> 実装の正本は、`src/core/daily/promote.ts`・`promote-check.ts`・`manifest-build.ts`・`pr.ts` と、雛形の `wf-sequence.yml`・`wf-validate.yml`・`wf-release.yml` の冒頭コメント。食い違うときは、コードが正。
> 目的: 開発物は一方通行で、開発環境 → develop → staging → main と、**同じものを**順に上げる。この大原則を、警告ではなく、**仕組みで破れないようにする**。
> 守る相手: 開発者の**誤操作**（`CLAUDE.md` 1.1）。書き込みの権限を持つ人の悪意までは防がない（権限のある人は、ワークフローの雛形そのものも書き換えられるため）。ただし、手で付けた印などの、うっかりの抜け道はふさぐ（2.1）。

## 1. 原則

1. 開発物は、開発環境 → develop → staging → main の順に、**同じコミットのまま**上げる
2. develop で障害が出たら、開発環境と develop を行き来して直す（develop には何度出してもよい）。直してから staging へ
3. staging で問題が出たら、staging では直さない。開発環境で直し、develop → staging とやり直す
4. 1 周（main まで）が終わる前に、同じブランチから develop に出し直すときは、あとの一覧が、前の一覧の項目を全部含む（消すものは remove-target.txt へ移す）。上の段階には、最後の一覧だけが 1 回で出るため
5. 禁止: develop に出したあとに改変して staging に出す・前の段階を飛ばす・段階を重ねて main だけまとめて出す・main の変更を下の段階のブランチへ直接流す
6. 例外は作らない。緊急の修正（Hotfix）も、手動のリリースも、同じ順で上げる

## 2. 方針

### 2.1 「どの段階に出したか」を、コミットに記録する（リリースの印）

- wf-release は、組織へのリリースが**成功したとき**、PR の先端のコミット H（`pull_request.head.sha`）に、コミットの状態（commit status）を付ける
  - context: `sf-tools/released-develop`・`sf-tools/released-staging`・`sf-tools/released-main`、state: `success`
  - target_url: その wf-release の実行の URL（`${server}/${repo}/actions/runs/${run_id}`）。description: PR 番号・日時
  - 権限: `statuses: write`（自動の GITHUB_TOKEN）。付けるのに失敗したら、3 回まで試し、だめならジョブを失敗にする（組織には出ているが、印がない状態。次の段階が R1 で止まる側に倒れる。やり直しは 2.5）
- 判定は、マージ方式（merge / squash / rebase）によらない。ブランチの履歴（祖先）ではなく、**先端のコミット H に付いた印**だけを見る。同じブランチの同じコミットを、次の段階の PR でも先端として出すため
- **印を信じる条件**（すべて満たすときだけ、印があるとみなす）:
  1. 付けたのが `github-actions[bot]`（status の `creator.login`）
  2. target_url から実行の ID が取り出せ（取り出せなければ R0 で止める）、その実行（`gh api repos/{o}/{r}/actions/runs/{id}`）が、**このリポジトリ**の実行で、`path` が `.github/workflows/wf-release.yml`、`event` が `pull_request`、`conclusion` が `success`、**`head_sha` が H と同じ**（別のコミットの成功した実行を、H の印と取り違えないため）
  3. 同じ context の状態の一番新しいものが `success`（古い success と新しい failure が混ざっていれば、印なし）
  - 人が PAT や画面で付けた印、ほかのワークフローが付けた印は、無視する（うっかりの抜け道をふさぐ）
- 印の名前は、必須チェックの名前（「対象ファイル確認」など）と重ならない（同じコミットの次の段階の PR で、先の成功が必須チェックを満たしてしまわないため）

### 2.2 確かめる規則

ブランチ B の先端のコミット H を、段階 T へ出すとき。段階の並びは、**origin/main の `branches.txt`**（有効な段階）で決める。P = T の 1 つ前の段階（なければ「なし」）、TOP = 一番上の段階（main）。

| 規則 | 内容 | 破ったとき |
|---|---|---|
| R0 前提 | origin/main と `branches.txt` が読める・段階の並びが正しい（厳密に読む）・B がフォークでない（`head.repo` と `base.repo` が同じ） | 失敗（判断できないときは止める） |
| R1 順序 | P があるなら、H に P のリリースの印（2.1 の条件を満たすもの）がある | 失敗 |
| R2 積み重ね | B から T へ前に出したリリースのうち、**まだ TOP まで届いていないもの**の部品が、すべて、今回の反映（package.xml）か削除（destructiveChanges.xml）に入っている。前のリリース＝マージ済みの PR で、`head.ref` が B・`base.ref` が T・同じリポジトリのもの、かつ、その PR の先端のコミット（`headRefOid`）に T の印があり、TOP の印がないもの（別のブランチのリリースは、対象にしない） | 失敗（抜けた部品を一覧で出す） |
| R3 環境ブランチ | B が `branches.txt` のブランチなら失敗 | 失敗 |

- 対象が空のとき（deploy-target.txt・remove-target.txt の両方に実質的な行がない）: どの規則も確かめず、リリースもせず、印も付けない。何も組織に出ないので害がない。**ただし、版・ワークフローを変える PR は除く（2.2.1）**
- R2 の「TOP まで届いていないもの」に絞る理由: 1 周が終わった分は、上の段階にも出ているので、次の一覧に含める必要がない。ブランチ名を後で使い回したとき、前の別の開発のリリースは、ほぼ必ず TOP まで届いているので、対象にならない
- R2 は、ファイルの行ではなく、**部品（種類:メンバー）で比べる**。前のリリースの先端のコミットの作業ツリー（`git worktree add --detach`。一時フォルダ。終わったら必ず消す）で、そのときの deploy-target.txt・remove-target.txt から、`sft release` と同じ方法でマニフェストを作って比べる。作れない・空になるときは、止める（判断できないときは止める）。`*` のメンバーは、種類ごとに「全部」として扱う（今回に同じ種類の `*` があれば含む、とみなす）
- R1 と R2 で、原則 1〜4 が守られる: develop の中では、あとの一覧が前の一覧を含む（R2）。上の段階には、前の段階に出したものと同じコミットしか出せない（R1）
- マニフェストの生成は、`src/core/daily/manifest-build.ts` の 1 か所（`sft release` と R2 が共有）。R2 が比べる部品は、両方とも「宣言した対象」（deploy-target.txt・remove-target.txt。組織への問い合わせをしない）。組織にない削除の対象を外す処理は、組織に出すときの処理なので、R2 では使わない（使うと、組織の状態で結果が変わるため）
- 前のリリースの部品は、コミットが変わらないので、`sf-tools/logs/promote-cache/` に保存して使い回す（**手元だけ。GitHub Actions の上では、保存を読まず、書かない**: Actions の作業ツリーは PR の先端で、作者が `git add -f` で偽の保存を入れて R2 を素通りさせられるため）。印の確認と部品の作成は、数を絞って同時に動かす。`[members]` の行は、`sf` を使わずに読む
- 段階の並びは、厳密に読む（`tierList` の strict）:

  | `branches.txt` の中身 | 結果 |
  |---|---|
  | ファイルがない・読めない | 判断できない（R0） |
  | 段階の行が 1 つもない（空・コメントだけ） | 判断できない（R0） |
  | main の行がない（staging・develop はある） | 判断できない（R0） |
  | develop はあるが staging がない | 判断できない（構成の誤り） |
  | 段階の名前でない行（保護だけのブランチ） | 無視する |
  | 同じ名前が 2 行 | 1 つにする |
  | main・main＋staging・main＋staging＋develop | その段階を、main → staging → develop の順に出す |

- 用語: 「先端のコミット」は、PR の head のブランチの先端（tip）のコミットのこと（`pull_request.head.sha` = `headRefOid` = 2.1 の H）。最初のコミットではない

#### 2.2.1 版・ワークフローの変更

リリースの対象が空の PR でも、sft の版（`sf-tools/package.json`・`package-lock.json`）と `.github/workflows/` を変える PR は、順序チェック（R1 を含む）の対象にする。対象にしないと、これらの変更が、develop を飛ばして main に入ってしまう。`sf-tools/config/` は含めない（`branches.txt` は main のものが唯一のスイッチで、段階を足す・外す PR が成り立たなくなるため。実装: `src/core/daily/promote.ts` の `isToolingPath`）。

- 変更の一覧は、`gh api repos/<リポジトリ>/pulls/<番号>/files`（移動の前のパスも見る）で読む。読めない・3000 件で切れて見つからないときは、素通りさせない（順序チェックを行う）
- 対象が空で、これらを変える PR は、マージ後、組織へは何も出さずに、**リリースの印だけ**を付ける（wf-release のジョブ「印だけ付ける」。context は同じ `sf-tools/released-<段階>`）。付けないと、次の段階の PR が、R1 で止まる。**印を付ける前に、リリースのジョブと同じく、R0〜R3 をすべて確かめる**。一覧を読めないときは、印を付けない（止まる側に倒す）
  - 対象のファイル（`sf-tools/release/<ブランチ>/` の deploy-target.txt・remove-target.txt）がない PR も、版・ワークフローを変えるなら、「空」として扱う（check-branch は、ファイルがないことを「対象なし」として通すため）。版・ワークフローの変更がなく、ファイルもないときは、判断できない（2）
  - マージ後は、PR の先端がマージ先の祖先になり、`git diff` では変更を読めない。そのため、「印だけ付ける」ジョブは、`sft ci promote-check --pr <番号> --tooling` で呼ぶ（check-branch が API で確かめた結果を、そのまま受け取り、差分を見ずに R1 を確かめる）
- `force-app/` などの変更が混ざる PR も、対象が空なら、同じ扱いにする（`force-app/` の変更は、対象に書かれていないので、組織へ出ない。印は、「この PR が、順序を通って、取り込まれた」ことを示す）

### 2.3 段階の構成ごとの決まり

| 構成（`branches.txt`） | develop への PR | staging への PR | main への PR |
|---|---|---|---|
| main だけ | ―（段階でない） | ― | R0・R2・R3（R1 は P がないので確かめない） |
| main・staging | ― | R0・R2・R3 | R0・R1（staging の印）・R2・R3 |
| main・staging・develop | R0・R2・R3 | R0・R1（develop の印）・R2・R3 | R0・R1（staging の印）・R2・R3 |

- 段階を足した直後: 進行中のブランチは、新しい段階の印を持たないので、新しい段階から出し直す（原則どおり）。段階を外した直後: 外した段階は P として数えない（origin/main の `branches.txt` だけで決まる）
- `branches.txt` がない: 判断の材料がないので、R0 で止める。`sft project create` が必ず作るので、通常は起きない

### 2.4 確かめる場所

判定の本体は `sft ci promote-check`（2.6）の 1 か所。ワークフローは、固定した版の sft を使って呼ぶ。

| 場所 | 規則 | 破ったとき | 守るもの |
|---|---|---|---|
| `wf-sequence.yml`（staging・main への PR） | R0・R1・R3（git と gh で足りる） | ジョブ「順序チェック」を失敗にする。PR へのコメント・Slack は補助 | Ruleset が効く組織では、マージを止める |
| `wf-validate.yml`（すべての段階への PR） | R2（sf が要る。dry-run の前） | ジョブ「デプロイ検証」を失敗にする | 同上。develop への PR でも効く |
| `wf-release.yml`（マージのあと） | R0〜R3（すべて） | **組織へ出さない**。ジョブを失敗にし、Slack に「❌ リリースを止めました（理由）」 | Ruleset が効かない組織でも、組織を守る（**最後の守り**。マージは止められないが、組織は変わらない） |
| `sft pr`（ランチャーの Push & PR が最後に呼ぶ） | R1・R2 の結果を `sft ci promote-check --plan --json` から受け取って表示する（自分では計算しない） | 原則に反する出し先を勧めない。勧める先で R2 を破るなら、PR を作る前に止める | 開発者が迷わない（補助。強制は CI がする） |

- 必須チェックの名前（「対象ファイル確認」「デプロイ検証」「順序チェック」）は、ジョブ名だけで登録する
- wf-release は、マージのあとに動くため、マージを止めることはできない。Ruleset が効かない組織では、「マージはされたが、組織には出ていない」状態がありうる。その状態は、印がないので、次の段階でも R1 で止まる（先へは進まない）

### 2.5 手動のリリース・Hotfix・フォーク

- wf-release の手動の実行（workflow_dispatch）はない。PR を通らずに組織へ出せてしまうため。失敗したリリースのやり直しは、その実行の「Re-run jobs」で行う（同じイベント・同じコミットのため、R0〜R3 も同じく確かめられる）
  - やり直しで二重に出す危険は小さい: Salesforce のデプロイは「全部成功するか、何もしないか」（途中まで出ない）。削除は、組織にない対象を外す処理があるため、やり直しても「No … named」で失敗しない
- 緊急の修正（Hotfix）の例外はない。develop → staging → main の順に上げる
- フォークからの PR: R0 で止める（force-* は組織の非公開リポジトリで、フォークからの PR は想定しない）

### 2.6 `sft ci promote-check` の使い方

```
sft ci promote-check --pr <PR 番号> [--only sequence|stack] [--tooling] [--json]    # ワークフロー用
sft ci promote-check --plan [--json] [--quick]                                       # sft pr・ランチャー用
```

- `--pr`: PR の情報（先端のコミット H・`head.ref`（B）・`base.ref`（T）・フォークか）は、引数でなく、`gh pr view <番号>` で GitHub から読む（呼ぶ側が違う H や T を渡して通すことができないように）。リポジトリは、作業ツリーの `origin` から決め、GitHub の応答のリポジトリと一致することを確かめる（違えば R0 で止める）
- `--only`: 利用者が規則を選ぶ機能ではなく、**ワークフローの間の分担**（sf がない wf-sequence で R2 を省くため）だけ。値は `sequence`（R0・R1・R3。wf-sequence）と `stack`（R0・R2。wf-validate）の 2 つに限る。ほかの値・複数の指定・空は、終了コード 2 で拒否する。R0 は必ず確かめる。wf-release は、`--only` を付けずに、すべて（R0〜R3）を確かめる
- `--tooling`: 2.2.1 のとおり。`--pr` とだけ使える
- `--plan`: 手元のブランチについて、次に出してよい段階を返す。PR は作らない（`sft pr` が作る）。`sft pr` は、表示と PR の作成だけを行い、R1・R2 を自分では計算しない（判定の本体は 1 か所）
  - 前提（満たさなければ、終了コード 2 = 判断できない。`sft pr` は、理由を出して止める）: `origin` を取得できる・HEAD とその `origin` の先端が同じ（違えば「push していない変更がある」）・PR の一覧を取得できる・段階の並びが厳密に読める
  - `next_tier`: 段階を下から順に（develop → staging → main。構成にある段階だけ）見て、H にその段階の印がない最初の段階。全部にあれば `none`（1 周が済んだ）。上の段階に印があるのに下の段階にない（原則に反する状態）は、終了コード 2
  - `next_tier` に R2 を当てた結果も返す（破っていれば、`sft pr` は PR を作らずに、抜けた部品を出す）
  - 表示との対応: 「マージ済み」= その段階の印がある／「マージ済み・その後の変更が未反映」= その段階へ出した PR はマージ済みだが、今の H には印がない（次の出し先はその段階になる）／「PR あり」= `next_tier` へ開いている PR がある（新しく作らず、その PR を表示する）／「順序外」= 表示しない（`--plan` は、順序外の出し先を返さないため）
- `--quick`（`--plan` と）: 表示用（ランチャーの見出し）。時間のかかる R2 を省く。直近 60 秒以内に取得していれば、`git fetch` も省く（`sf-tools/logs/last-fetch.txt`）。次の段階・PR の有無・対象が空かだけを求める
- 実行する場所: force-* のプロジェクトのルート（ワークフローでは、PR のマージ結果ではなく、PR の先端のコミット H を取得した作業ツリー。H と作業ツリーの HEAD が同じことを確かめる）
- 依存: git・gh（`GH_TOKEN`）・R2 だけ sf（npm 版）
- 終了コード: 0 = すべて満たす（または対象が空でスキップ）／ 1 = 破った（理由を ERROR で出す。事実だけ）／ 2 = 判断できない（R0。止める側として扱う）
- `--json`: `{"ok":…, "skipped":…, "violations":[{"rule":"R1","detail":…}], "next_tier":…}`。形は変えない（古い雛形のワークフローが呼ぶため）
- 読み取りのみ。組織・GitHub を変えない。管理者向けのコマンドではなく、手元でも動かせる

### 2.7 下りの伝播をしない

- `main` の変更を、staging・develop のブランチへ、サーバーで自動で伝えることはしない（`wf-propagate.yml` は雛形にない。プロジェクトに残っていれば、`sft project update-workflows --remove wf-propagate.yml` で消す）。`sft metasync` も、main への同期だけを行う
- main の最新は、開発者の PC で、`sft push` が push のたびに取り込む。サーバーで全員のブランチへ一斉にマージはしない（作業中の手元と食い違い、コンフリクトを解けないため）。これは利便のためで、整合性は R1・R2 が守る（GitHub の画面で直接 push しても、R1・R2 で確かめられる）
- 注意: develop に出したあとで push すると、main の新しい変更が入り、先端のコミットが変わる。R1 で、develop から出し直しになる（原則どおり。`sft pr` がそう案内する）
- 環境のブランチ（develop・staging）は、PR で上がってくる開発のブランチだけで更新される。main とずれてよい（ずれは、組織とブランチの一致を崩さない。上り PR の R1・R2 で確かめる）。main の手での変更（本番の画面での変更を `sft metasync` が取り込んだもの）は、開発のブランチ経由で上がる

## 3. テスト

**単体テスト**（`tests/ts/daily/promote.test.ts`・`promote-check.test.ts`・`manifest-build.test.ts`・`pr.test.ts`。偽の gh・git・sf）:

- R1: 印あり → 通る／印なし → 失敗／人（`creator` が bot でない）が付けた印 → 無視して失敗／target_url が、ほかのワークフロー・ほかのリポジトリ・失敗した実行・`head_sha` が H と違う成功した実行 → 無視して失敗／target_url が壊れている・実行の ID が取れない → 止める（2）／古い success と新しい failure が混ざる → 失敗
- R2: 前のリリースの部品が全部ある → 通る／本体が抜けた → 失敗し、抜けた部品を出す／抜けた部品が remove-target にある → 通る／前のリリースが TOP まで届いている → 対象外／ブランチ名の使い回し → 対象外／別のブランチから T へ出た、まだ TOP に届いていないリリースが混ざる → 対象外／`base.ref` が T と違う前の PR → 対象外／`*`／マニフェストが作れない・空 → 止める（2）
- R0: main を取得できない・`branches.txt` がない・並びが不正・フォーク・作業ツリーの HEAD が H と違う・`origin` と GitHub の応答のリポジトリが違う → 止める
- `--only`: `sequence` で R2 を見ない・`stack` で R1・R3 を見ない・どちらでも R0 は見る。ほかの値・複数・空は終了コード 2
- `--plan`: 下から順に印のない最初の段階を返す・全部にあれば `none`・上にあって下にない → 2・push していない変更 → 2・`origin` や PR の一覧が取れない → 2・R2 を破る段階 → 破った部品を返す
- R3: 環境ブランチ → 失敗
- 構成: main だけ・main＋staging・3 段階（2.3 の表のとおり）
- 対象が空 → スキップ（0）（版・ワークフローを変える PR は除く。2.2.1）
- `--json` の形・終了コード

**ワークフローの雛形の静的テスト**（`tests/ts/workflow-templates.test.ts`）: wf-release に workflow_dispatch がない・`statuses: write` がある・印を付けるのは成功のあとだけ・wf-release は `sft ci promote-check --pr` を `--only` なしで呼ぶ・wf-sequence は `--only sequence`・wf-validate は `--only stack`・wf-propagate がない・wf-sequence が順序外で失敗する

**e2e**（`tests/e2e/run.ts`・`scn-oneway.ts`。Actions の `e2e.yml`）:

- 正常系: develop → staging → main の各 PR で、印が付き、次の段階の R1 が通る
- 伝播しないこと: main へのマージのあと、staging・develop のブランチが変わらない
- 順序外: develop に出したあと変えて staging へ PR → wf-sequence の「順序チェック」が失敗する
- 最後の守り: 順序外の PR をマージする → wf-release が組織へ出さない（組織に Hello World が増えない）
- 積み重ね: develop に 2 回出し、2 回目で 1 回目の部品を抜く → wf-validate の「デプロイ検証」が失敗する

## 4. 残る危険（分かっていて、直していないもの）

- **リリースの印の段階:** 印（commit status）を信じる条件は、印を付けた実行の確認まで。実行と PR の base の段階の対応は確かめていない（書き込み権限のある人が、わざと別の段階の印を作る場合が残る。印の説明には PR 番号と段階が残るので、あとから確かめられる）。
- **PR の先端の sft（悪意のある変更には耐えない）:** 順序・積み重ねの確認（`wf-validate`・`wf-release`・`wf-sequence`）は、PR の先端の版の sft を動かす。
  - 組織にログインする前のステップで動かすが、同じジョブの中なので、隔離ではない。あとのステップ（`SF_PRIVATE_KEY` を使うステップを含む）に、`$GITHUB_ENV`・`$GITHUB_PATH`・sft の置き換え・裏に残したプロセスで影響できる。
  - このステップには `GH_TOKEN` を渡す。`actions/checkout` は既定で token を `.git/config` に残すので、`GH_TOKEN` を渡していないステップからも読める。確認が `git fetch` をするため、残している。
  - `wf-sequence` の Slack の通知のステップは、この sft に `SLACK_BOT_TOKEN` を渡す。
  - `wf-release` の印だけのジョブは、この sft に `statuses: write` の `GH_TOKEN` を渡すので、次の段階の印を偽造できる。
  - 防ぐには、PR の先端のコードを動かすジョブを、Secrets と書き込み権限のないジョブに分け、判定は base の版で行う。脅威は「誤操作」を前提にしているため、分けていない（`sf-tools/package.json` の版を変える PR は、人がレビューしてからマージする）。
