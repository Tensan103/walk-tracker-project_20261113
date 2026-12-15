# タスク: AndroidアプリのGPS位置情報取得・設定トグル・DETECT時送信の実装 (Step 4-3-2)

## 1. 目的と背景
Step 4-3-1 でバックエンドの `POST /events` が位置情報（`latitude`, `longitude`, `accuracy`）を受け取れるようになったため、Android アプリ側で歩きスマホ検知（`DETECT`）発生時にオンデマンドでGPS座標を取得・送信できるようにする。
また、プライバシー配慮や検証用途のため、設定画面に「位置情報送信のON/OFFトグル」を追加する。

## 2. 対象コンポーネント
- `/android-app` 配下のファイル
  - `app/build.gradle.kts` (`play-services-location` の追加)
  - `app/src/main/AndroidManifest.xml` (位置情報権限および `foregroundServiceType` の更新)
  - `SensorRepository.kt`（または `SettingsPreferences.kt`）: `isLocationEnabled` の `SharedPreferences` 永続化
  - `SettingsScreen.kt` (位置情報送信トグルUIと権限リクエスト連携)
  - `LocationProvider.kt` (新規作成: タイムアウト付きオンデマンド測位ヘルパー)
  - `SensorTrackingService.kt` (`startForeground` の型ガード、および `DETECT` 時の位置情報取得・送信)
  - API送信処理を担当する Kotlin ファイル（`POST /events` ペイロードへの任意フィールド追加）

## 3. 実装要件

### 3-1. 依存関係とマニフェスト設定
- `app/build.gradle.kts` に `com.google.android.gms:play-services-location`（安定版、例: `21.3.0`）を追加する。
- `AndroidManifest.xml` に以下の権限を追加する。
  - `android.permission.ACCESS_FINE_LOCATION`
  - `android.permission.ACCESS_COARSE_LOCATION`
  - `android.permission.FOREGROUND_SERVICE_LOCATION`
- `SensorTrackingService` の `android:foregroundServiceType` に `location` を追加する（既存のタイプと `|` で結合すること）。
- **Android 14+ クラッシュ防止ガード (`SensorTrackingService.kt`)**:
  - `Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE` で `startForeground()` を呼ぶ際、`ACCESS_FINE_LOCATION` または `ACCESS_COARSE_LOCATION` が許可されている場合のみ `ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION` をビット論理和（`or`）で含めること（未許可時に指定すると `SecurityException` が発生するため）。

### 3-2. 位置情報送信トグルと権限リクエスト (`SettingsScreen.kt` / `SharedPreferences`)
- `SharedPreferences` に `isLocationEnabled: Boolean`（デフォルト `false`）を保存・復元できるようにする。
- `SettingsScreen.kt` に **「検知時に位置情報を送信」** トグルスイッチを追加する。
- **トグル操作時の挙動**:
  - OFF → ON に切り替えた際、位置情報権限（`ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION`）が未許可であれば、`ActivityResultContracts.RequestMultiplePermissions` で権限リクエストを実行する。
  - いずれかの位置情報権限が許可されたら `isLocationEnabled = true` を保存し、拒否された場合は OFF のまま維持して権限が必要である旨を簡易表示する。
  - ON → OFF に切り替えた場合は即座に `isLocationEnabled = false` を保存する。

### 3-3. タイムアウト付きオンデマンドGPS取得 (`LocationProvider.kt`)
- 常時測位によるバッテリー消費を避けるため、`DETECT` 発生時のみ座標を取得する `suspend fun fetchLocationOrNull(timeoutMs: Long = 3000L): LocationData?` を実装する。
  - `data class LocationData(val latitude: Double, val longitude: Double, val accuracy: Float?)`
- **取得フロー**:
  1. `isLocationEnabled == false` または位置情報権限が未許可の場合は即座に `null` を返す。
  2. `FusedLocationProviderClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cancellationTokenSource.token)` を `withTimeoutOrNull(timeoutMs)` で待機する（タイムアウト時は `cancellationTokenSource.cancel()` を呼ぶ）。
  3. タイムアウトまたは `null` の場合は、`fusedLocationClient.lastLocation` へフォールバックする（こちらも短いタイムアウト付きで安全に取得）。
  4. それでも取得できない場合や例外発生時はログを出力して `null` を返す（クラッシュさせない）。

### 3-4. `DETECT` 時の警告表示と非同期POST送信 (`SensorTrackingService.kt` / APIクライアント)
- **警告表示をブロックしないこと**:
  - `DETECT` 発生時は、まず従来通り即座にオーバーレイ等の警告を表示する。
  - バックグラウンドのコルーチン内で `fetchLocationOrNull(3000L)` を呼び出し、取得結果（`LocationData?`）を添えて `POST /events` を送信する。
- **ペイロード仕様**:
  - `LocationData` が取得できた場合のみ、`POST /events` の JSON ボディに `"latitude"`, `"longitude"`（および `accuracy != null` なら `"accuracy"`）を含める。
  - 取得できなかった場合やトグルOFF時、および `RELEASE` イベント送信時は、これら位置情報キーを含めず従来通りの JSON で送信する。

## 4. 実行手順
1. ブランチ `feature/android-location-gps` を作成して切り替える。
2. `app/build.gradle.kts` と `AndroidManifest.xml` を更新する。
3. `SharedPreferences` 永続化、`SettingsScreen` のトグル＆権限リクエスト、`LocationProvider`、`SensorTrackingService` および API クライアントを実装する。
4. コンパイルエラーがないことを確認する（可能な場合は `./gradlew :app:compileDebugKotlin` で検証）。
5. 変更をコミットし、Android Studio での実機テスト手順（設定画面でトグルON → 権限許可 → 検知発生 → AWS側での座標受信確認）とともに完了を報告する。