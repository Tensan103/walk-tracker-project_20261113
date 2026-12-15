# タスク: 端末の生存管理（ハートビート）機能の実装 (Phase 4-2)

## 1. 目的と背景
配布端末でアプリが勝手にアンインストールされたり、監視機能がOFFのまま放置されたりしていないかを管理画面から把握できるようにする。
Android 端末から `WorkManager` で定期的に生存信号（ハートビート）を送信し、バックエンドの `DevicesTable` に記録、Web 管理画面の「デバイス管理」で死活状態と最終通信日時を可視化する。

## 2. 対象コンポーネント
- `/backend`:
  - `lambda/heartbeat.ts` (または `.mjs` / 既存Lambdaの形式に合わせる): 新規作成
  - `lib/walk-tracker-backend-stack.ts`: `HeartbeatLambda` と `POST /heartbeat`（API Key必須）の追加
- `/android-app`:
  - `app/build.gradle.kts`: `androidx.work:work-runtime-ktx` の追加
  - `HeartbeatWorker.kt` (新規作成): 定期送信ワーカー
  - `WalkTrackerApplication.kt`: `WorkManager` への定期ジョブ登録
  - `SettingsScreen.kt`: 検証用の「生存信号を手動送信」ボタン追加
- `/admin-web-viewer`:
  - `src/utils/heartbeatStatus.ts` & `heartbeatStatus.test.ts` (新規作成): 死活判定ロジックとVitestテスト
  - デバイス管理画面コンポーネント: 「死活状態」「最終通信日時 (JST)」「監視状態」列の追加

## 3. 実装要件

### 3-1. バックエンド (`/backend`)
- **`HeartbeatLambda` の作成 (Node.js 22.x)**:
  - リクエストボディ `{ deviceId: string, timestamp?: number, isMonitoringEnabled?: boolean }` を受け取る（`deviceId` 必須）。
  - `DevicesTable` に対して `UpdateItemCommand` を実行し、`lastHeartbeatAt`（指定がなければサーバー現在時刻の Unix ms）および `isMonitoringEnabled` を更新する。
  - 既存の `userName` / `deviceModel` 等の属性は上書きしないこと。未登録の `deviceId` の場合も Upsert として記録されること。
- **API Gateway 設定 (`walk-tracker-backend-stack.ts`)**:
  - `POST /heartbeat` を追加し、`HeartbeatLambda` に統合する。
  - `apiKeyRequired: true` を設定する（Cognito Authorizer は付けない）。
  - `devicesTable.grantWriteData(heartbeatLambda)` を付与する。

### 3-2. Android アプリ (`/android-app`)
- **WorkManager の導入**:
  - `androidx.work:work-runtime-ktx` を依存関係に追加する。
- **`HeartbeatWorker` (`CoroutineWorker`) の実装**:
  - `BuildConfig.API_URL` の `/heartbeat` に対して、`x-api-key: BuildConfig.API_KEY` ヘッダー付きで `POST` 送信する。
  - ペイロードには `deviceId`, `System.currentTimeMillis()`, 現在の `isMonitoringEnabled`（`SharedPreferences` から取得）を含める。
  - 成功時は `Result.success()`、一時的なネットワークエラー時は `Result.retry()` を返す。
- **定期スケジューリング (`WalkTrackerApplication.onCreate`)**:
  - `PeriodicWorkRequestBuilder<HeartbeatWorker>(1, TimeUnit.HOURS)`（ネットワーク接続制約 `NetworkType.CONNECTED` 付き）を `ExistingPeriodicWorkPolicy.KEEP` で登録する。
- **検証用ボタン (`SettingsScreen.kt`)**:
  - 設定画面に「生存信号を今すぐ送信（テスト）」ボタンを配置し、`OneTimeWorkRequest` で即座に1回送信できるようにする。

### 3-3. Web 管理画面 (`/admin-web-viewer`)
- **死活判定ロジック (`src/utils/heartbeatStatus.ts`)**:
  - `evaluateHeartbeatStatus(lastHeartbeatAt?: number, nowMs?: number)` を純粋関数として実装する。
    - `lastHeartbeatAt` が未定義、または経過時間が 24時間超 → `"OFFLINE"`（途絶）
    - 経過時間が 2時間超 〜 24時間以内 → `"WARNING"`（注意）
    - 経過時間が 2時間以内 → `"ONLINE"`（正常）
  - `heartbeatStatus.test.ts` に境界値（2時間ちょうど、24時間ちょうど、未受信）の Vitest テストを作成する。
- **デバイス管理画面の表示拡張**:
  - 一覧テーブルに以下の列を追加する。
    - **死活状態**: `正常`（緑）/ `注意`（黄）/ `途絶`（赤・グレー）のバッジ表示。`isMonitoringEnabled === false` の場合は `監視OFF` バッジも併記する。
    - **最終通信日時 (JST)**: `lastHeartbeatAt` を日本時間フォーマットで表示（未受信時は `"-"`）。

## 4. 実行手順
1. ブランチ `feature/device-heartbeat` を作成して切り替える。
2. `/backend` を改修し、`npx cdk diff` で既存テーブルに影響がないことを確認のうえ `make deploy` を実行する。
3. `curl` で `POST /heartbeat`（`x-api-key` ありで `200`、なしで `403`）を疎通確認する。
4. `/admin-web-viewer` を改修し、`npm test`（Vitest）と `npm run build` が通ることを確認する。
5. `/android-app` を改修し、ビルドエラーがないことを確認する。
6. 変更をコミットし、完了報告および実機でのテスト手順（設定画面の手動送信ボタン → 管理画面での緑バッジ確認）を提示する。