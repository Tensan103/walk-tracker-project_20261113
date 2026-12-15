# 歩きスマホ検知システム（Walk Tracker）仕様書

## 1. 概要・目的
本システムは、Android端末のセンサーを用いて「歩行中のスマートフォン操作（歩きスマホ）」を自動検知・警告し、その発生履歴をクラウド上で一元管理・可視化するためのシステムである。
スモールスタートかつ低コスト・高保守性を実現するため、AWSサーバーレスアーキテクチャおよびモノレポ構成を採用している。

---

## 2. システム構成要素
本システムは以下の3つのコンポーネントで構成される。

| コンポーネント | 技術スタック | 役割 |
| :--- | :--- | :--- |
| **Androidアプリ** (`/android-app`) | Kotlin, Jetpack Compose, Foreground Service | 画面ON時の歩行検知、警告表示、検知/解除イベントのAWS送信 |
| **バックエンド** (`/backend`) | AWS CDK (TypeScript), API Gateway, Lambda (Node.js 22.x), DynamoDB, Cognito, S3, CloudFront | API提供、認証・認可、データ永続化、管理画面ホスティング |
| **Web管理画面** (`/admin-web-viewer`) | React, TypeScript, Vite, aws-amplify, Leaflet (OpenStreetMap), Vitest | 管理者ログイン、検知タイムライン・実績・検知地点マップの可視化、デバイス管理 |

---

## 3. 機能要件

### 3-1. Androidアプリ
- **常駐・バックグラウンド監視**:
  - Foreground Service（`START_STICKY`）により、アプリのスワイプアウト後も監視を継続する。
  - 画面ON（`ACTION_SCREEN_ON`）で監視を開始し、画面OFF（`ACTION_SCREEN_OFF`）で監視を停止する。
- **歩きスマホ検知・警告**:
  - センサー（加速度・歩数検知）により設定された時間ウィンドウ・歩数しきい値を超過した場合に「検知中（`DETECT`）」へ遷移する。
  - 警告表示は設定により4種類（オーバーレイ、トースト等）から選択可能。
  - 全画面オーバーレイ警告の手動解除方式は設定で2種類から選択できる（`SharedPreferences` に永続化）。
    - **「閉じる」ボタン（デフォルト）**: 画面下部のボタンでのみ解除。背景タップは消費して背面アプリへ通さない。
    - **3回タップ（ひび割れ演出）**: タップごとにひび割れが進行し、3回目で拡大＋フェードアウトして解除。
  - 手動解除は画面表示のみを閉じ、`RELEASE` 送信は行わない（`RELEASE` は歩行停止または画面OFF時のみ）。
- **解除処理と画面OFF時の確実な送信**:
  - 歩行停止時、または検知中の画面OFF（`onDestroy`）時に「解除（`RELEASE`）」へ遷移し、長寿命CoroutineScopeを用いてAWSへ確実にPOST送信する。
- **設定の永続化と検証用スイッチ**:
  - 検知パラメータ、警告タイプ、監視ON/OFF状態は `SharedPreferences` に永続化する。
  - 検証端末での利便性のため、設定画面に監視機能のON/OFF（稼働中 ⇔ 待機中）切り替えスイッチを備える。
- **検知時の位置情報送信（任意）**:
  - 設定画面の「検知時に位置情報を送信」トグル（デフォルトOFF、`SharedPreferences` に永続化）をONにすると、位置情報権限（精密/おおよそ）を要求する。拒否された場合はOFFのまま。
  - ON時は `DETECT` 発生時のみ現在地を1回取得する（常時測位はしない）。警告表示は測位を待たずに即時行い、バックグラウンドで最大3秒の高精度測位 → 取得できなければ直近の位置（最大1秒）にフォールバックして `POST /events` に `latitude` / `longitude` / `accuracy` を添える。取得できない場合・OFF時・`RELEASE` は座標なしで送信する。`DETECT` の `timestamp` は測位待ちに関係なく検知時刻とする。
  - Android 14 以降は位置情報権限がある場合のみ Foreground Service に `location` タイプを付与する（バックグラウンド起動で拒否された場合は `health` のみで起動し、座標なしで送信を継続）。
- **歩行検知の比較検証（Activity Recognition、シャドーモード）**:
  - 設定画面の「比較検証を有効にする」トグル（デフォルトOFF、`SharedPreferences` に永続化）をONにすると、監視サービス稼働中に Google Play Services の Activity Recognition Transition API（`WALKING` / `RUNNING` / `IN_VEHICLE` の開始・終了）を並行稼働させる。Android 10 以降は「身体活動」権限が必要で、拒否時はOFFのまま。
  - AR 側の判定は比較ログへの記録のみで、警告表示・AWS送信・既存の歩数計検知ロジックには一切影響しない。
  - 歩数計の `DETECT` / `RELEASE` と AR の遷移を時刻付きで比較ログ（メモリ上に直近200件、アプリ終了で消去）に記録する。AR は OS が判定した時刻で記録し、受信までの遅延も残す。
  - 「比較ログを見る」画面で2系統の現在状態・ログ一覧（STEP / AR を色分け）を確認でき、CSV（`timestamp,time_jst,source,event,detail`）としてクリップボードへコピー、またはクリアできる。
- **生存信号（ハートビート）**:
  - `WorkManager` の定期ジョブ（1時間ごと、ネットワーク接続時のみ）で `POST /heartbeat` に `deviceId`・送信時刻・監視ON/OFF状態を送信する。
  - 5xx・通信エラー時は WorkManager のバックオフで再試行する。`DEVICE_ID` / `API_URL` が空、または 4xx の場合は再試行せず失敗とする（設定不備はリトライで直らないため）。設定画面の「生存信号を今すぐ送信（テスト）」で即時に1回送信し、結果をトーストで確認できる。

### 3-2. Web管理画面
全4画面構成（タイムライン／実績／マップ／デバイス管理）とし、ペアリング・フィルタ・ソート・実績集計・20件ページネーションはすべてフロントエンド側で処理する。日付境界はすべて日本時間（JST: `00:00:00.000` 〜 `23:59:59.999`）基準とする。

1. **画面1「タイムライン」**
   - 同一 `deviceId` ごとに時系列昇順で `DETECT` と直後の `RELEASE` をペアリングして1行表示する。
   - 経過時間は「45秒」「2分15秒」のような時分秒形式で表示する。
   - 異常系1（対になる `RELEASE` がない `DETECT`）は解除日時・時間を `-` 表示、異常系2（単独 `RELEASE`）は非表示とする。
   - 検知日時（日付範囲指定）、デバイス名・ユーザー名（部分一致）による検索フィルタ、および各列ソート（`-` は常に末尾）を提供する。
2. **画面2「実績」**
   - デバイスごとの `DETECT` 件数を集計・一覧表示する（デフォルト期間：JST当月初日〜末日）。
   - `DevicesTable` 登録済みで検知0件のデバイス、および未登録 `deviceId` の検知もすべて表示対象とする。
   - 検知件数による昇順/降順ソート（デフォルト降順）を提供する。
3. **画面3「マップ」**
   - `GET /events` をタイムラインと同じ処理でペアリングし、検知日時（JST日付範囲）・デバイス名・ユーザー名（部分一致）で絞り込む。
   - 有効な座標（緯度 -90〜90・経度 -180〜180 の有限数値）を持つ検知のみ、`leaflet` / `react-leaflet` + OpenStreetMap タイルの地図にピン表示する。「位置情報あり: X件 / 絞り込み結果: Y件」で座標なしの件数も把握できる。
   - 表示範囲はピンに合わせて自動調整する（0件: 東京駅・ズーム12、1件: その地点・ズーム16、2件以上: 全ピンが収まる範囲・最大ズーム16）。
   - ピンのポップアップに検知日時（JST）・ユーザー名・デバイス名・継続時間・測位精度（ある場合のみ「約±Nm」）を表示する。
4. **画面4「デバイス管理」**
   - `DevicesTable` に対する新規登録・一覧表示・編集・削除（CRUD）を行う。
   - 最終ハートビートからの経過時間で死活状態をバッジ表示する：2時間以内「正常」（緑）／2時間超〜24時間以内「注意」（黄）／24時間超・未受信「途絶」（赤）。監視OFFの端末には「監視OFF」バッジを併記する。
   - 最終通信日時（JST）を表示する（未受信は `-`）。
   - 未登録の端末もハートビート受信時に `DevicesTable` へ自動作成され、一覧に表示される。
   - **生存管理モニタリング**: 画面表示時と「最新データに更新」押下時に `GET /devices` と `GET /heartbeats?days=31` を並列取得する（履歴の取得に失敗してもデバイス一覧は表示する）。
     - 一覧に「失敗率（直近7日）」列を表示する（10%未満 緑／30%未満 橙／それ以上 赤、対象枠なしは `-`）。
     - 一覧上部の「営業時間設定」で開始時刻・終了時刻（開始 < 終了 の選択肢のみ）・土日除外を変更でき、失敗率とグラフが即時に再計算される。設定はブラウザの `localStorage`（`walk_tracker_business_hours`）に保存し、不正値はデフォルト（平日 9:00〜16:59）に戻す。
     - 「詳細」ボタンでモーダルを開き、直近7日・30日の失敗率、過去1週間×24時間のヒートマップ、過去30日の日別成功率の棒グラフを表示する。
   - 失敗率の算出ルール（`src/utils/heartbeatAnalytics.ts`）:
     - JST の1時間枠を1スロットとし、枠内に1件以上の受信があれば成功、0件なら失敗とする（同一枠の複数受信は1回）。
     - 分母から除外する枠: 進行中・未来の枠、登録（`createdAt`）前に終了した枠、営業時間外の枠。分母0なら失敗率は `null`。
     - 直近N日（既定7日）の失敗率、過去1週間×24時間のヒートマップ（受信・監視ON／受信・監視OFF／未来／登録前／営業時間外／未受信）、過去30日の日別成功率・失敗率を算出する。

---

## 4. 基本設計

### 4-1. データモデル（DynamoDB）
運用をシンプルにするため、ユーザー情報と端末情報は単一テーブル（`DevicesTable`）で統合管理する。

| テーブル名 | パーティションキー | ソートキー | 主な属性 |
| :--- | :--- | :--- | :--- |
| **WalkEventsTable** | `deviceId` (String) | `timestamp` (Number / Unix ms) | `category` (`DETECT` / `RELEASE`)、任意で `latitude` / `longitude`（度）・`accuracy`（測位誤差 m）。座標なしの過去イベントは属性なし |
| **DevicesTable** | `deviceId` (String) | なし | `userName`, `deviceModel`, `status`, `createdAt`, `lastHeartbeatAt` (Unix ms), `isMonitoringEnabled` |
| **HeartbeatsTable** | `deviceId` (String) | `timestamp` (Number / Unix ms) | `isMonitoringEnabled`, `ttl`（Unix秒。受信時刻の40日後に自動削除） |

### 4-2. API設計（API Gateway + Lambda Node.js 22.x）
管理画面用APIとAndroid用APIで認証方式を明確に分離する。

| メソッド & パス | 担当Lambda | 認証方式 | 概要 |
| :--- | :--- | :--- | :--- |
| `POST /events` | `WriteEventLambda` | **API Key (`x-api-key`)** | Android端末からの検知・解除イベント登録。位置情報は任意：`latitude` / `longitude` は両方指定時のみ保存（片方のみ・範囲外・非数値は400）、`accuracy` は0以上の数値かつ座標指定時のみ（座標なしの `accuracy` は400）。両方未指定・`null` は従来どおり位置情報なしで保存 |
| `POST /heartbeat` | `WriteHeartbeatLambda` | **API Key (`x-api-key`)** | 端末の生存信号。`HeartbeatsTable` に履歴を追加し、`DevicesTable` の `lastHeartbeatAt` / `isMonitoringEnabled` を部分更新（未登録なら作成。`isMonitoringEnabled` 省略時は `true`） |
| `GET /heartbeats?days=N` | `ReadHeartbeatsLambda` | **Cognito Authorizer (JWT)** | 直近N日（既定31、1〜40に丸め）のハートビート履歴を返す（失敗率・期間グラフ用） |
| `GET /events` | `ReadEventLambda` | **Cognito Authorizer (JWT)** | イベント一覧取得（`DevicesTable` と結合して返却。位置情報は保存されているイベントのみキーを含む） |
| `GET/POST/PUT /devices` | `DevicesApiLambda` | **Cognito Authorizer (JWT)** | デバイス（所有者）一覧取得・登録・更新 |
| `DELETE /devices/{deviceId}` | `DevicesApiLambda` | **Cognito Authorizer (JWT)** | デバイス削除 |

### 4-3. ホスティング・運用自動化設計
- **ホスティング**: 非公開 S3 バケット + CloudFront（OAC）による HTTPS 配信。SPAルーティング対応（403/404 → `/index.html` 200返却）。
- **環境変数管理**: 実URLやAPI KeyはGit管理外（`.env`, `.env.local`, `local.properties`）とし、CloudFormation Outputs から `scripts/sync-env.sh` 経由で一括同期する。
- **運用コマンド**: ルートの `Makefile` により、`make deploy`（バックエンド反映＋環境同期）、`make deploy-web`（Reactビルド＋S3同期＋CloudFrontキャッシュ削除）、`make test-heartbeat`（ハートビート疎通確認）、`make test-post`（イベント疎通確認。`LAT` / `LNG` / `ACCURACY` 指定で座標付き）、`make test-post-location`（座標付きの疎通確認）を自動化している。
- **品質担保**: 管理画面のコアロジック（ペアリング・JST境界・集計・死活判定・生存管理の失敗率計算）に対して Vitest によるユニットテストを導入済み。

---

## 5. TODO（本番運用に向けた未実施項目）
現在は検証フェーズのため、以下の項目は意図的に未実施としている。本番移行前に順次対応すること。

### データ保護・コスト管理
- [ ] **RemovalPolicy の変更**: DynamoDB テーブルおよび Cognito User Pool を `DESTROY` から `RETAIN` へ変更する。
- [ ] **PITR（ポイントインタイムリカバリ）有効化**: DynamoDB の誤削除・破損に備え35日間の復元機能を有効化する。
- [ ] **過去ログの自動削除（TTL）**: `WalkEventsTable` の肥大化と Scan コスト増を防ぐため、保持期限（例：1年）による TTL を導入する。
- [ ] **CloudWatch Logs の保持期間設定**: 各 Lambda のロググループを無期限保存から 1〜3ヶ月保持へ変更する。
- [ ] **AWS Budgets / 障害アラート**: 月額予算アラートおよび Lambda エラー検知（CloudWatch Alarm + SNS）を設定する。

### セキュリティ強化
- [ ] **CORS オリジンの限定**: 検証用ローカル画面の利用終了後、`Access-Control-Allow-Origin: "*"` を CloudFront の `WEB_URL` のみに限定する。
- [ ] **管理者アカウントの MFA 有効化**: Cognito User Pool にて TOTP による多要素認証を必須化する。
- [ ] **Android端末認証の本格化**: 全端末共通の `x-api-key` から、端末単位で失効可能な認証方式（Cognito / 端末固有トークン等）への移行を検討する。

### 運用・配布自動化
- [ ] **CI/CD パイプライン構築**: 本番リポジトリ（GitHub / GitLab）確定後、`Makefile` のデプロイ処理をパイプラインへ移植する。
- [ ] **地図タイルの提供元見直し**: マップ画面は OpenStreetMap 公式タイルサーバーを直接利用している。公式サーバーは利用ポリシー上、大量・業務利用向けではないため、利用規模に応じて商用タイル提供元（または自前ホスティング）へ切り替える。
- [ ] **Androidアプリの配布・自動アップデート**: 社内配布規模に応じて、S3 + `version.json` による自前アップデート機構または MDM の導入を検討する。