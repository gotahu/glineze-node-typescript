# Glineze

Discordの通知やコマンド、Notionのデータ取得、Cronによる定期処理をまとめたTypeScriptアプリケーションです。ExpressでWeb APIとステータスページ、設定・管理画面を提供します。

## 開発環境の準備

Node.jsのバージョンはDockerfileとCIの設定を参照してください。依存パッケージをインストールし、環境変数のサンプルをコピーしてください。

```sh
npm ci
cp .env.example .env
```

`.env`にDiscordとNotionの認証情報を設定し、`NOTION_CONFIGURATION_DATABASEID`に設定用データベースのIDを指定してください。設定用データベースでは`key`と`value`プロパティを読み取ります。利用する機能の設定キーは[src/config/definitions.ts](./src/config/definitions.ts)で確認できます。

Discordへのログ送信が必要な場合は、`DISCORD_LOG_CHANNEL_ID`に送信先のチャンネルIDを設定してください。未設定の場合はDiscordへログを送信しません。

`DISCORD_VOID_GUILD_ID`にDiscordのサーバーIDを設定すると、Botが受け取ったメッセージをそのサーバーへ中継します。中継の対象にはDMも含まれます。未設定の場合は中継せず、起動時にその旨をログに記録します。

```sh
npm run dev
```

開発環境では管理画面を利用できます。本番環境での有効化、認証設定、ログイン回数の制限（`TRUSTED_PROXY_SOURCE_IP`）は[管理画面の運用手順](./ADMIN_CONSOLE.md)を参照してください。練習連絡の編集方法は[練習連絡テンプレート](./PRACTICE_TEMPLATE.md)に記載しています。

## ビルドと検証

```sh
npm run typecheck
npm run lint
npm test
```

ビルドと型チェックにはTypeScript 7を使います。ESLint（typescript-eslint）は従来のコンパイラAPIを必要とするため、[Microsoftが案内する併用構成](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)に従い、`@typescript/native`にTypeScript 7、`typescript`に公式のTypeScript 6互換パッケージをnpmエイリアスで割り当てています。`tsc`は7系、`tsc6`は6系です。開発起動の`npm run dev`は[tsx](https://tsx.is/)でTypeScriptを直接実行し、型は検査しません。型の確認には`npm run typecheck`を使ってください。

ESLint関連の間接依存であるminimatchは、[11.0.1未満に影響するDoSの修正](https://github.com/advisories/GHSA-g3hv-75wg-m249)を取り込むため、`overrides`で11系を指定しています。ESLintとtypescript-eslintの依存指定が11系に対応したら、この指定を削除できます。

`npm test`はビルド後にテストを実行します。テストは`.env`を読み込まないため、必要な値がなければ失敗します。環境変数には[CIの設定](./.github/workflows/ci.yml)と同じダミーの値を使ってください。本番起動には次のコマンドを使用してください。

```sh
npm run build
npm start
```

本番起動では、`.env`があれば読み込みます。Dockerなどで環境変数を外部から渡す場合は、`.env`がなくても起動できます。Dockerビルドに渡すのは、ソース、パッケージ定義、TypeScript設定だけです。実行用のイメージには、ビルド結果と本番用の依存パッケージだけを入れます。

## 停止

`SIGINT`または`SIGTERM`を受けると、HTTPの受付、定期処理、Discordへの接続の順に停止して終了します。実行中のリクエストと定期処理は終わるまで待ちますが、段階ごとに最大3秒で次へ進みます。すべて正常に停止できれば終了コードは0、失敗や時間切れがあれば1です。

## 一般向けの稼働状況ページ

`/`でサービス状態とDiscordの利用状況を公開します。管理画面と同じDADSの配色・フォーカス表示を採用し、システム指標は「システムの詳細」から確認できます。自動更新は15・30・60秒から選択でき、停止や手動更新も可能です。取得に失敗した場合は、前回の表示を維持して再試行の案内を表示します。時刻と日次集計は日本時間です。

## デプロイ

shin-vpsのpull-deployタイマーが`main`を定期的に確認します。CIが成功したコミットを見つけると、shin-vps上のCoolify APIにデプロイを依頼します。GitHub Actionsからはデプロイしません。

手順は次のとおりです。

1. 変更をPRで`main`にマージします。
2. `main`のCIが成功するまで待ちます。CIが失敗したコミットはデプロイされません。
3. タイマーの次回の確認で、Coolifyがイメージをビルドして入れ替えます。

デプロイ後は、`https://glineze.hinyari.net/health`に表示されるコミットが`main`の最新コミットと一致するかを確認します。コミットを表示するには、Coolifyのアプリ設定で「Include Source Commit in Build」を有効にします。無効の場合、コミットは`unknown`と表示されます。

## 公開するファイル

ソース、テスト、依存パッケージのロックファイル、設定サンプル、運用手順を追跡します。認証情報を含む`.env`、エディタ設定、作業台帳、QA記録と画面キャプチャ、生成物は追跡から除外します。
