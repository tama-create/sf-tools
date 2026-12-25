# SF-TOOLS（sft）

**Salesforce の開発から本番へのリリースまでを、GitHub を使って自動でつなぐ SF-TOOLS を、ボタンで使える VS Code の拡張機能です。**

> Develop and release Salesforce changes safely with buttons: tracked in Git, validated before release, promoted develop → staging → main. UI in Japanese.

組織への変更を Git で記録し、本番の前に自動で検証して、develop → staging → main（本番）の順にリリースします。Git の考え方（変更を記録する・見比べる・戻す）は知っている前提ですが、git や sf のコマンドは打たなくても使えます。

## 使ってみて、ご意見をください

以前の仕事で 4〜5 年ほど使っていた仕組みの経験をもとに、一から作り直したツールです。SF-TOOLS としては公開したばかりで、業務での利用はこれからです。「ここが分かりにくい」「こう変わったら使ってみたい」など、どんな声でも歓迎します。いただいた意見をもとに育てていきたいと考えています。

👉 [意見・感想・不具合を書く](https://github.com/tama-create/sf-tools/issues/new/choose)（GitHub のアカウントが必要です。公開の場なので、組織の名前や接続の情報は書かないでください）

## こんな困りごとに

- 誰が、いつ、何を変えたのかが、あとから分からない
- 部品を 1 つ入れ忘れただけで、変更セットを作り直すことになる
- リリースの手順が人によって違い、順番を飛ばしてしまう
- git や Salesforce CLI のコマンドが難しい

## 開発の流れ

1. **取り込む（Pull）**: 組織の画面で作った項目やフローなどを、手元のファイルに持ってきます
2. **確かめる（Check・Dryrun）**: 書き方の誤りと、組織に反映できるかを調べます。Dryrun では組織は変わりません
3. **自分の組織で試す（Deploy）**: 自分用の組織に反映して、動きを確かめます
4. **出す（Push & PR）**: 変更を記録して、次の環境への PR（取り込みの依頼）を作ります
5. **リリース**: GitHub で PR をマージすると、develop → staging → main の順に自動で反映されます。順番を飛ばした PR は、検査で止まります

## ボタンでできること

| ボタン | すること |
|---|---|
| Pull | 組織で自分が作った部品を取り込む |
| Check | リリースする部品の一覧に、書き方の誤りがないか確かめる |
| Dryrun | いま接続している組織に、反映できるかを検証する |
| Deploy | いま接続している組織（自分用）に反映する |
| Push & PR | 変更を保存して送り、PR を出す |
| SwitchOrg | 接続する自分用の組織（Sandbox・Developer Edition など）を切り替える。本番や、チームで共有している組織（staging・develop）にはつなげません（共有の組織かどうかを GitHub で確かめられないときは、警告が出ます） |

- 「状況」の欄で、プロジェクトで動いている SF-TOOLS の版・いまのブランチ・接続中の組織・変更の数・リリースがどの段階まで進んだかが分かります
- 確認や入力はダイアログで聞きます。Dryrun・Deploy・SwitchOrg は、実行の前に確認します
- AI（Copilot など）に同じ操作を頼めます。確認が要る操作は、あなたが確認するまで進みません

## 始める前に必要なもの

- **SF-TOOLS で作ったプロジェクト**: 管理者が `sft project create` で作ります（GitHub・Salesforce の接続・自動リリースの設定まで、対話で案内します）
- Git・Node.js（24 以上）・Salesforce CLI（npm 版）・GitHub CLI
- `sft job` で作業を始めてあること（使う SF-TOOLS の版は、このとき自動で入ります）
- VS Code でワークスペースを「信頼」していること

手順は、[文書サイト](https://tama-create.github.io/sf-tools/)を見てください。

## アイコンについて

アイコンは、**コマンドのプロンプト（`>_`）を抱えたイカ**です。イカは、まっすぐ泳いで、止まって、また進みます。SF-TOOLS も、変更を develop → staging → main へまっすぐ進め、段階ごとに止まって確かめます。中で動いているのは、コマンドです。

## 注意

- SF-TOOLS は個人が開発しているもので、**Salesforce 社の公式製品ではありません**。Salesforce は、Salesforce, Inc. の商標です
- 組織の内容を変更・削除できるツールなので、まずは Sandbox か Developer Edition でお試しいただき、動きを確かめてから本番でお使いください
- 操作は、右下の通知の「キャンセル」で中断できます。ただし Deploy は、中断しても組織側の反映が続くことがあります
- Windows で git の操作中に中断すると、`.git/index.lock` が残ることがあります。残ったら、そのファイルを削除してください

## ライセンス

Unlicense（パブリックドメイン）
