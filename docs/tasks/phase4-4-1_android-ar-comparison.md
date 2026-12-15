# タスク: Activity Recognition Transition API の並行稼働と比較ログ画面の実装 (Step 4-4-1)

## 1. 目的と背景
将来の歩行検知精度向上（乗り換え・ハイブリッド化）の判断材料を得るため、既存の歩数センサーによる検知・警告・AWS送信ロジックは一切変更せず、裏側で **Google Play Services の Activity Recognition Transition API**（`WALKING`, `RUNNING`, `IN_VEHICLE`）を並行稼働（シャドーモード）させる。
屋外での歩行テスト（PC未接続）でも反応速度や誤検知耐性を評価できるよう、両系統のイベントをタイムスタンプ付きで記録し、アプリ内でリアルタイム確認・CSVコピーできる画面を実装する。
※本タスクは `/android-app` のみで完結し、バックエンドおよび管理画面は変更しない。

## 2. 対象コンポーネント
- `/android-app` 配下のファイル
  - `app/build.gradle.kts` (`com.google.android.gms:play-services-location` が導入済みであることを確認、未導入なら追加)
  - `app/src/main/AndroidManifest.xml` (権限追加および `ActivityTransitionReceiver` の登録)
  - `SensorRepository.kt`（または `SettingsPreferences.kt`）: `isArComparisonEnabled` の `SharedPreferences` 永続化
  - `ComparisonLogger.kt` (新規作成: 比較ログの保持・リアルタイム購読・CSV整形)
  - `ActivityTransitionReceiver.kt` (新規作成: Transition イベント受信用 `BroadcastReceiver`)
  - `ActivityRecognitionManager.kt` (新規作成: Transition API の登録・解除ヘルパー)
  - `SensorTrackingService.kt` (既存センサーの `DETECT` / `RELEASE` ログ記録、およびAR監視のライフサイクル連携)
  - `SettingsScreen.kt` (比較検証トグル・権限リクエスト・「比較ログを見る」導線の追加)
  - `ComparisonLogScreen.kt` (新規作成: 2系統ステータス表示・ログ一覧・CSVコピー・クリアUI)

## 3. 実装要件

### 3-1. 権限とマニフェスト設定 (`AndroidManifest.xml`)
- 以下の権限を追加する。
  - `android.permission.ACTIVITY_RECOGNITION`（Android 10 / API 29 以上用）
  - `com.google.android.gms.permission.ACTIVITY_RECOGNITION`（API 28 以下互換用）
- `ActivityTransitionReceiver` を `<receiver android:exported="false" />` として登録し、専用のアクション名（例: `"${applicationId}.ACTION_ACTIVITY_TRANSITION"`）の `<intent-filter>` を設定する。

### 3-2. 比較ログ管理 (`ComparisonLogger.kt`)
- シングルトン（`object ComparisonLogger`）としてスレッドセーフに実装する。
- **ログエントリ型 (`ComparisonLogEntry`)**:
  - `timestampMs: Long`
  - `source: String`（`"STEP"` または `"AR"`）
  - `event: String`（例: `"DETECT"`, `"RELEASE"`, `"WALKING_ENTER"`, `"WALKING_EXIT"`, `"IN_VEHICLE_ENTER"`）
  - `detail: String`（任意メモ、例: 歩数や経過時間）
- **保持と購読**:
  - 直近 200 件をリングバッファ（新しい順または古い順）で保持し、`StateFlow<List<ComparisonLogEntry>>` で UI からリアルタイム購読できるようにする。
  - 現在の2系統の最新状態（`stepStatus: StateFlow<String>`, `arStatus: StateFlow<String>`）も公開する。
- **エクスポート・クリア**:
  - `toCsvString(): String`（ヘッダー: `timestamp,time_jst,source,event,detail`）でクリップボードコピー用の CSV 文字列を生成する。
  - `clear()` でログを全消去する。

### 3-3. Activity Recognition Transition API の登録・受信 (`ActivityRecognitionManager.kt` / `ActivityTransitionReceiver.kt`)
- **監視対象トランジション**:
  - `DetectedActivity.WALKING`: `ACTIVITY_TRANSITION_ENTER`, `ACTIVITY_TRANSITION_EXIT`
  - `DetectedActivity.RUNNING`: `ACTIVITY_TRANSITION_ENTER`, `ACTIVITY_TRANSITION_EXIT`
  - `DetectedActivity.IN_VEHICLE`: `ACTIVITY_TRANSITION_ENTER`, `ACTIVITY_TRANSITION_EXIT`
- **`PendingIntent` の重要注意点**:
  - `ActivityTransitionResult` は OS が Intent の extras に結果を書き込んで配送するため、Android 12 (API 31) 以上では必ず **`PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE`** を指定すること（`FLAG_IMMUTABLE` にすると結果が空になる）。
  - 明示的 Intent（`Intent(context, ActivityTransitionReceiver::class.java)`）を使用する。
- **登録・解除のガード**:
  - Android 10 (API 29) 以上で `ACTIVITY_RECOGNITION` 権限が未許可の場合は登録せず安全にリターンする。
  - `ActivityTransitionReceiver.onReceive` では `ActivityTransitionResult.hasResult(intent)` を確認し、受信した各 `ActivityTransitionEvent` を `ComparisonLogger.log("AR", ...)` に記録して `arStatus` を更新する。
  - ※AR 側のイベントでは警告表示や AWS への POST 送信は**一切行わないこと**。

### 3-4. 既存センサーとの連携 (`SensorTrackingService.kt`)
- 既存の歩数センサーによる状態遷移箇所（`DETECT` 発生時・`RELEASE` 発生時）に、`ComparisonLogger.log("STEP", "DETECT", ...)` / `ComparisonLogger.log("STEP", "RELEASE", ...)` を追加する。
- `isArComparisonEnabled == true` かつ権限許可済みの場合、監視サービス稼働中（または画面ON中）に `ActivityRecognitionManager.start(context)` を呼び出し、サービス終了時やトグルOFF時に `stop(context)` で確実に解除する。

### 3-5. 設定画面と比較ログ画面 (`SettingsScreen.kt` / `ComparisonLogScreen.kt`)
- **`SettingsScreen.kt`**:
  - 「歩行検知の比較検証（Activity Recognition）」セクションを追加する。
  - **比較検証トグル（`isArComparisonEnabled`、デフォルト `false`）**:
    - OFF → ON にした際、API 29 以上で `ACTIVITY_RECOGNITION` 権限が未許可なら `ActivityResultContracts.RequestPermission` で権限リクエストを行う。許可されたら ON を保存し、拒否されたら OFF のまま維持する。
  - **「比較ログを見る」ボタン**: `ComparisonLogScreen` へ遷移（またはダイアログ/モーダル表示）する。
- **`ComparisonLogScreen.kt`**:
  - 上部に現在の2系統ステータスカード（「歩数計: 検知中 / 待機中」「AR: WALKING / IN_VEHICLE / 静止等」）を並べて表示する。
  - アクションボタン: **「CSVコピー」**（`ClipboardManager` へコピーし Toast 等で通知）および **「クリア」**。
  - 下部に `LazyColumn` で比較ログを時系列表示する（`"STEP"` と `"AR"` でバッジ色を変えて一目で区別できるようにする）。

## 4. 実行手順
1. ブランチ `feature/android-ar-comparison` を作成して切り替える。
2. `AndroidManifest.xml` に権限とレシーバーを追加する。
3. `ComparisonLogger`, `ActivityTransitionReceiver`, `ActivityRecognitionManager` を実装し、`SensorTrackingService` へ組み込む。
4. `SettingsScreen` のトグル・権限リクエストおよび `ComparisonLogScreen` を実装する。
5. コンパイルエラーがないことを確認する（可能な場合は `./gradlew :app:compileDebugKotlin` で検証）。
6. 変更をコミットし、実機での比較検証手順（トグルON → 権限許可 → 屋外歩行・停止・乗り物乗車 → CSVコピー）とともに完了を報告する。