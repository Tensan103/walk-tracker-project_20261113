# タスク: Androidアプリへの WorkManager 導入とハートビート定期・手動送信 (Step 4-2-2)

## 1. 目的と背景
Step 4-2-1 で構築した `POST /heartbeat` エンドポイントに対し、Android 端末から定期的に生存信号（ハートビート）を送信する仕組みを実装する。
Doze モードやアプリ終了状態でも OS により安定実行されるよう **WorkManager** を採用し、実機検証をスムーズに行うための「手動送信テストボタン」を設定画面に追加する。

## 2. 対象コンポーネント
- `/android-app` 配下のファイル
  - `app/build.gradle.kts` (`androidx.work:work-runtime-ktx` の追加)
  - 既存の API クライアント（`POST /heartbeat` メソッドの追加、または `HeartbeatWorker` 内での利用）
  - `HeartbeatWorker.kt` (新規作成: `CoroutineWorker` 実装)
  - `WalkTrackerApplication.kt` (または既存の `Application` クラス / `MainActivity.kt`：定期ワークの登録)
  - `SettingsScreen.kt` (「生存信号を今すぐ送信（テスト）」ボタンの追加)

## 3. 実装要件

### 3-1. WorkManager の依存関係追加 (`app/build.gradle.kts`)
- `dependencies` に `androidx.work:work-runtime-ktx`（現行の安定版、例: `2.9.1` 以上）を追加する。

### 3-2. ハートビート送信処理 (`HeartbeatWorker.kt`)
- `CoroutineWorker` を継承した `HeartbeatWorker` を作成する。
- `doWork()` 内で以下を実行する。
  1. `SharedPreferences`（または既存のリポジトリ）から現在の `deviceId` および監視状態 `isMonitoringEnabled`（Boolean）を取得する。
     - `deviceId` が未設定・空文字の場合は送信せず `Result.failure()` を返す（ログ出力）。
  2. `BuildConfig.API_URL` が空の場合は `Result.failure()` を返す。
  3. 既存の `POST /events` と同じ HTTP クライアント方式で