---
name: verify
description: Glinezeの変更が動くことを、テスト・型・Lintと、Discord・Notionにつながないプレビューで確かめる。コードの変更を終えたとき、依存パッケージの更新（Dependabotを含む）を確認するとき、管理画面やステータスページを見た目まで確かめるとき、「検証して」「動くか確認して」と頼まれたときに使う。本番のDiscordやNotionに触れる確認は、このスキルだけでは行わない。
---

# Glineze の検証

変更の種類に合う確認を選び、結果を根拠つきで報告する。「テストが通った」だけで完了とせず、変更した機能を実際に動かしたかどうかを分けて書く。

## 前提

- このリポジトリの`.env`には本番のDiscordとNotionの認証情報が入っている。`npm run dev`と`npm start`は本番のボットでログインし、本番の設定データベースを読み書きする。利用者の明示の指示がない限り起動しない。
- 動作の確認には、ダミーの環境変数で起動する`npm run preview`を使う。設定はメモリ上だけで保持し、外部には通信しない。
- `npm test`と`npm run preview`は`.env`を読まない。`.env`を読むのは`npm start`と`npm run dev`だけである。シェルで設定した環境変数はテストにも渡るため、失敗時は影響していないか確かめる。
- Nodeのバージョンは、CI（`.github/workflows/ci.yml`）とDockerfileでそろえる。片方だけを更新しない。

## 手順

### 1. 静的な確認（毎回）

```bash
npm run lint
npm run typecheck
npm test
```

CIはこの3つと同じ内容を実行する。すべて通ることを確かめ、件数（`tests N / pass N`）を報告に含める。

### 2. ブラウザテスト（管理画面に触れたとき）

CIでは実行されない。macOSではPlaywrightのキャッシュにあるChromiumを指定する。

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$(ls -d ~/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell | tail -1)" npm run test:browser
```

### 3. プレビューで動かす（画面・Web API・依存更新に触れたとき）

1. プレビューを起動する。アプリ内ブラウザでは`.claude/launch.json`の`preview`を`preview_start`で開く。ターミナルでは`npm run preview`を使う。ポートは4310。10080はChromiumが安全でないポートとして拒否するため使わない。
2. アセットの取得を確かめる。HTMLとCSSが参照するファイル（フォントを含む）がすべて200で返るかを調べる。

   ```bash
   npm run verify:assets
   ```

3. 画面を見る。`/`（ステータスページ）と`/admin/settings`（管理画面）を開き、スクリーンショットとコンソールのエラー、ネットワークの失敗を確かめる。管理画面は、ループバックからの接続ならログインなしで開ける。
4. 変更した操作を実際に行う。たとえば設定の保存、「確認」ボタン、再読み込みである。チャンネルIDが`0`で始まると、チャンネルを確認できない場合の動きを再現できる。
5. 終わったらプレビューを止める。

### 4. 本番の連携が要る確認

Discordのスラッシュコマンド、Notionへの実際の読み書き、Sesame、Notion Automationのwebhookは、プレビューでは動かせない。単体テストで確かめられる範囲を報告し、本番での確認が必要なことは「未確認」として利用者に伝える。自分で本番に接続しない。

## 機能と確認方法の対応

| 機能 | 主なファイル | テスト | プレビューでの確認 |
|---|---|---|---|
| 設定（Notionの設定DB） | `src/config/*` | `config`、`configDefinitions`、`reload`、`queryUtils` | 管理画面で値の表示と保存 |
| 管理画面 | `src/services/admin/*` | `admin*`、`browser/admin` | `/admin/settings`、`verify:assets` |
| ステータスページ・Web API | `src/services/webapi/statusPage.ts`、`webServerService.ts` | `statusPage`、`webServerLifecycle` | `/`、`/api/status`、`/health` |
| ログイン回数の制限・接続元の判定 | `src/services/webapi/clientAddress.ts` | `loginRateLimit` | 不可（前段のプロキシがない） |
| Notion Automationのwebhook | `src/services/webapi/notion*` | `notionWebhookSecurity`、`notionAutomationService`、`notionAutomationHttp` | 不可（プレビューでは無効） |
| Discordのコマンド | `src/services/discord/commands/*`、`slashCommands.ts` | `slashCommands`、`slashCommandRegistry`、`breakoutRoom*`、`deleteChannelCommand`、`reload` | 不可 |
| Discordの補助機能 | `src/services/discord/functions/*`、`threadMember.ts`、`allMembersRole.ts`、`messageHandler.ts`、`discordInteraction.ts`、`sesameDiscordService.ts` | `relayFunction`、`countdownFunctions`、`threadMember`、`allMembersRole`、`discordInteraction`、`sesameDiscordService` | 不可 |
| 練習連絡 | `src/services/notion/practice*` | `practice`、`practiceTemplate` | 管理画面のテンプレート表示のみ |
| 集金の照会 | `src/services/notion/shukinService.ts` | `shukinService` | 不可 |
| Sesame | `src/services/sesame/sesameService.ts`、`sesameDiscordService.ts` | `sesameService`、`sesameDiscordService` | 不可 |
| リマインダー | `src/services/reminder/*`、`reminderInteractions.ts` | `reminderService`、`reminderInteractions` | 不可 |
| 定期処理 | `src/services/cron/CronService.ts` | `cronService` | 不可 |
| 環境変数・起動・停止 | `src/env.ts`、`src/app.ts`、`src/shutdown.ts` | `env`、`appBootstrap`、`shutdown`、`disabledIntegrations` | プレビューの起動ログ |
| ログ | `src/utils/logger.ts`、`logMetadata.ts` | `logger` | 不可 |

テストのファイル名は`test/<名前>.test.cjs`である。

### テストのない部分

次のモジュールは、テストから直接読み込まれていない。変更したときは、テストを追加するか、未確認として報告する。

- Discordのコマンド: `PracticeCommand`、`ShukinCommand`

## 依存パッケージを更新したとき

Dependabotの更新は、CIが通っても画面が壊れることがある。2026年12月の`@tabler/icons-webfont`3.53への更新では、フォントが分割ファイルになった。管理画面は`tabler-icons.woff2`しか配信していなかったため、アイコンが表示されなくなった。CIでは検出できず、`npm run verify:assets`で見つかった。

- 管理画面で使うパッケージ（`@tabler/icons-webfont`）の更新では、手順3を必ず行う。
- `discord.js`と`@notionhq/client`の更新では、型と単体テストに加え、変更履歴で破壊的変更を確かめる。実際の通信は確かめられないため、その旨を報告する。

## 報告の形

- 実行したコマンドと結果（件数、終了コード）
- プレビューで確かめた画面と操作、見つかった問題
- 確かめられなかったこととその理由（本番の連携が要る、テストがない、など）

## このスキルの保守

確認方法が変わったときや、この手順で見逃した問題があったときは、このファイルを更新する。特に、機能と確認方法の対応表と、テストのない部分の一覧は、テストの追加に合わせて直す。
