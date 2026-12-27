# SF-TOOLS 開発・リリースの流れ（開発者向けガイド）

> **本書の位置づけ:** SF-TOOLS 自体を開発・リリースする人向けの手順書です。利用者向けの使い方は、文書サイト（`site/`）にあります。
> 実装の地図と、検証の記録は `doc/dev-reference.md`、AI 向けの作業ルールは `CLAUDE.md` を参照してください。

---

## 1. 全体の流れ

利用者が受け取るのは、npm に公開した版（`@tama-create/sf-tools`）です。各 `force-*` は `sf-tools/package.json` で版を固定します。`main` へのマージは「配布してよい状態」の確定で、公開は別の操作（指示を受けてから）です。

| 手順 | 内容 |
|---|---|
| 1. 修正 | `development` で直し、冒頭コメントと本体のコメントを見直す。手元で `npm run check`（型検査・整形・lint・ビルド・テスト）を通す |
| 2. mm | `development` へ commit・push。GitHub Actions（`test-ts.yml`）が Windows・Linux で検査する。macOS は、rr の前に Mac で `npm run check` を通す。赤なら直す |
| 3. rr | CI が緑なら、`development` → `main` の PR を作ってマージする（手順は `CLAUDE.md` 1.3.2）。e2e は動かさない |
| 4. 安定版の公開 | 公開の前だけ e2e を動かす（要否と手順は `CLAUDE.md` 1.3.3） |

## 2. 手元で試す

- 開発中のコードを直接動かす: `node bin/sft.js …`（先に `npm run build`）。版を固定したプロジェクトの中では、固定した版へ引き継がれるため、開発中の版を動かすときは、環境変数 `SFT_DELEGATED` に `1|<開発中の bin/sft.js の絶対パス>` を設定する。
- `force-*` で新しい版を試す: 公開した試しの版（タグ `next`）を `sft project upgrade <版>` で固定する（コミット・PR を経て反映）。

## 3. 検証で確認すること

| 変更 | 確認 |
|---|---|
| 文書・単体テストだけ | CI（`test-ts.yml`）が緑 |
| e2e の対象のパス（定義は `tools/needs-e2e.ts`。コメント・画面に出す文・文書だけの変更は、数えない） | ふだんは CI。安定版を公開する前に、`e2e.yml` が、公開する中身の試験版で成功（`CLAUDE.md` 1.3.3） |

- 手で確かめるのは e2e で見えないことだけにします。確認が足りないときは e2e を広げます。
- 手で PR を出して確かめるときは、マージせずに閉じます（マージすると `wf-release` が実際にリリースします）。
- `templates/` の変更は、配布済みの `force-*` に自動では反映されません（`sft project update-workflows`）。

## 4. e2e（実環境の通し検証）

実際の GitHub と Salesforce にテスト用のものを作り、`sft project create` から、PR → 検証 → リリース → 削除までを通します。`npm test` には含まれません。

### 4.1 どこで動かすか

通常は GitHub Actions の `e2e.yml`（Windows の通しとシナリオ → macOS のクライアント側。月 1 回、`main` にも動く。直近の手動の実行が 14 日以内に成功していれば、飛ばす）で、その結果が正です。

```powershell
gh workflow run e2e.yml --ref main -f sft_version=<試験版の番号>
```

- 使う sft は、公開した版です（入力 `sft_version`。既定は `next`）。**未公開の変更は、Actions の e2e では確かめられません。**
- 同じテスト用の組織を使うため、**Actions の実行中に手元で動かさない**。
- テスト用の組織（非公開のリポジトリ）の Actions は無料枠が月 2,000 分で、1 回に約 40 分ぶん使います。起動の直後に失敗したら、枠の切れを疑います。

### 4.2 手元で動かす（新しい環境の確認・不具合の調査）

始める前に、次の 3 つを確かめます（理由は 4.6）。

- `E2E_SFT` に、公開した版の `bin/sft.js` を指定する。
- gh は、鍵一式の `E2E_GH_USER` のアカウントで動かす（`GH_TOKEN` に `gh auth token --user <E2E_GH_USER>` を渡す）。
- Windows の PowerShell から動かすときは、PATH に `C:/Git/usr/bin` を足す。

最初の 1 回だけ（鍵一式を `~/.sf-tools-e2e/fixture.env` に作る。リポジトリには入れない）:

```powershell
gh auth refresh -h github.com -s delete_repo
```

```powershell
node tests/e2e/doctor.ts
```

```powershell
node tests/e2e/bootstrap.ts
```

2 層・3 層には段階ごとに別の組織が要ります（`bootstrap.ts --add-orgs`）。認証 URL が失効したら `--refresh-orgs`、PAT が失効したら `--refresh-pat`。

実行:

```powershell
node tests/e2e/run.ts
```

| オプション | 内容 |
|---|---|
| `--layout 1\|2\|3` | 段階の数（既定 1）。段階ごとにワークフローを動かして確認 |
| `--resume` | 前回残したリポジトリで、Hello World の部分だけ |
| `--interrupt` | `sft project create` をわざと途中で失敗させ、再開を確認 |
| `--with-args` / `--no-add-tier` / `--no-actions` | 引数で指定 / `add-tier` の確認を省く / Actions の確認を省く |
| `--cleanup` | 終了時にテスト用のものを削除（既定は残し、次回の最初に削除） |
| `-y` | 開始の確認を省く |

手元で公開版を使うときは、環境変数 `E2E_SFT` に、その版の `bin/sft.js` のパスを指定します（未指定は、この作業ツリーの `bin/sft.js`。未指定のままでは、Actions の wf-metasync は、公開した版を使わず失敗する場合がある）。

### 4.3 シナリオ

`run.ts` が残したリポジトリに、名前で選んで実行します。

```powershell
node tests/e2e/scenario.ts --list
```

| 名前 | 確かめること |
|---|---|
| `log-secrets` | Actions のログと PR のコメントに秘密が出ていない（読み取りのみ） |
| `manual-delete` | 手で消した Secret・Variable を `sft project status` が見つける |
| `cross-os` | clone した記録の改行・フック・ワークフローが OS をまたいでも正しい |
| `update-secret` / `sync-wf` | `sft project update-secret` / `update-workflows` |
| `restart-org` | `sft switch-org` で接続先を切り替えて戻す |
| `shared-org` | 共有の組織（組織 ID が段階と同じ）には、別の名前でログインしていても、手元の `sft dryrun` が断られる |
| `metasync-diff` | 組織だけの変更が `wf-metasync` で `main` に入る |
| `one-way` | 一方通行の決まり（2 段階以上） |
| `validate-fail` | 壊れた Apex で検証が失敗し、直すと成功する |
| `pull` | 組織で作った部品を `sft pull` で取り込める。手元を変えたあとは衝突になる |
| `upgrade` | `sft project upgrade` で版を変え、`--rollback` で戻せる |
| `tier-switch` | 段階を外すと止まり、戻すと動く |

書き込んだものは終了時に元へ戻します。実行の前後でリポジトリの状態を比べ、違えば後続を実行しません。

### 4.4 後片付けと安全

```powershell
node tests/e2e/cleanup-cli.ts
```

一覧を表示するだけです。`--yes` を付けると、`delete` の入力のあとに削除します。

- 削除できるのは、`force-e2e-日時` などのテスト用の名前で、オーナーが鍵一式と一致するものだけです。**この守りを緩めないでください。**
- 30 分以内の一時フォルダは、別の実行の途中かもしれないため消しません（認証 URL が入ることがあります）。
- Token の作成と、テスト用組織への最初のログインは自動化できません。
- `sft project create` の質問の順番を変えたら、`tests/e2e/run-input.ts` の入力の台本も直します。

### 4.5 いつ回すか

| 節目 | 回すか |
|---|---|
| 安定版を公開する前（要否は `CLAUDE.md` 1.3.3） | 回す |
| 重い変更を早めに確かめたいとき（試験版を公開して） | 回す |
| mm・rr・試験版の公開のたび | 回さない |

### 4.6 実機で動かすときの注意（run.ts）

- **公開済みの sft を `E2E_SFT` に指定する**。開発中の `bin/sft.js`（版 0.0.0-dev.0）で作ったリポジトリには、固定する sft の版（`sf-tools/package-lock.json`）が入らず、Actions の wf-metasync が失敗する（Node のセットアップが、ロックファイルを探して止まる）。`e2e.yml` と同じく、`npm install --ignore-scripts @tama-create/sf-tools@next` を一時フォルダに入れて使う
- **gh は、鍵一式の `E2E_GH_USER` のアカウントで動かす**（`GH_TOKEN` に `gh auth token --user <E2E_GH_USER>` を渡す）。鍵一式の Classic PAT（`E2E_PAT_TOKEN`）は失効する。`node tests/e2e/bootstrap.ts --refresh-pat` で取り替える（持ち主・Classic・repo と workflow の権限を確かめてから保存）
- **Windows の PowerShell から動かすときは、PATH に `C:/Git/usr/bin`（openssl・sh）を足す**。足りないと、sft の JWT 用証明書の生成と、`hook-install` のテストが失敗する
- **`sft job` の入力は 2 段階に分ける**。`sft job` は、固定した版を入れたあと、同じプロセスのまま中の版に引き継ぐ。このとき、先に読み込まれた入力の残りが失われる（人が端末で打つときは起きない）。① `sft job --name <名前>` に `Y`（作成）だけを流し（固定した版は、聞かれずに入る）（組織のエイリアスの質問で入力が尽きて終わる。終了コードは見ず、固定した版が入ったことを確かめる）、② クローンの中で `sft`（引数なし）に、組織のエイリアス・ログイン先（`2`）を流す
- sft の出力は、画面にも流す（動いている様子を見せるため）。`sft job` の `npm install` は約 3 分かかる
- 一時フォルダの削除が、Windows で `EPERM` になることがある（sf の子プロセスが、少しの間、フォルダを掴む）。e2e の部品は、待ってやり直し、失敗しても成否を失わない。sft 本体（`src/io/temp-dir.ts` の `removeTree`）は、すぐの再試行で消せなければ、保留にして、10 秒おき・最大 1 分やり直し、終了時にも最後の 1 回を試す。それでも消せなかったものだけ、終了時に警告する
- 2 層以上では（1.4.2-dev.4 以前の版。それより新しい版は logout しない）、`sft`（start）の `sf org logout --target-org e2e-job` が、同じユーザー（main の組織）の別名（`sf-tools-e2e-admin`）まで消す。そのため、後ろの段階の組織を調べる前に、管理用ログインをやり直す（run-hello.ts。しないと `NamedOrgNotFoundError` になる）。
