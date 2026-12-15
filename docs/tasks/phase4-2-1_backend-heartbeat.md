# タスク: 生存管理（ハートビート）用テーブル・API の構築 (Step 4-2-1)

## 1. 目的と背景
端末の生存報告履歴を蓄積・参照するためのバックエンド基盤を構築する。
直近の死活状態は既存の `DevicesTable` に反映しつつ、失敗率算出や過去1週間・1か月の可視化グラフに必要な時系列履歴を保持するため、TTL付きの新規テーブル `HeartbeatsTable` と送受信APIを追加する。

## 2. 対象コンポーネント
- `/backend` 配下のファイル
  - `lib/walk-tracker-backend-stack.ts` (`HeartbeatsTable`, Lambda 2関数, API Gateway エンドポイント追加)
  - `lambda/write-heartbeat.ts` (または既存Lambdaの拡張子・形式に合わせる): `POST /heartbeat` 用
  - `lambda/read-heartbeats.ts` (同上): `GET /heartbeats` 用
- `/Makefile` (`test-heartbeat` 疎通確認ターゲットの追加)

## 3. 実装要件

### 3-1. DynamoDB テーブル新設 (`HeartbeatsTable`)
`walk-tracker-backend-stack.ts` に以下を追加すること。
- **パーティションキー**: `deviceId` (`AttributeType.STRING`)
- **ソートキー**: `timestamp` (`AttributeType.NUMBER` / Unixミリ秒)
- **TTL設定**: `timeToLiveAttribute: "ttl"`
- **課金モード**: `BillingMode.PAY_PER_REQUEST`
- **RemovalPolicy**: 既存テーブルと同様に `RemovalPolicy.DESTROY`（検証環境のため）

### 3-2. `POST /heartbeat` Lambda (`WriteHeartbeatLambda`, Node.js 22.x)
- **リクエストボディ**:
  - `{ deviceId: string, timestamp?: number, isMonitoringEnabled?: boolean }`
  - `deviceId` が未指定または空文字の場合は `400 Bad Request` を返す。
  - `timestamp` 未指定時はサーバー現在時刻（`Date.now()`）を使用。
  - `isMonitoringEnabled` 未指定時は `true` をデフォルトとする。
- **書き込み処理**:
  1. **`HeartbeatsTable` へ `PutItem`**:
     - `deviceId`, `timestamp`, `isMonitoringEnabled`, `ttl` を保存する。
     - `ttl` は `Math.floor(timestamp / 1000) + 40 * 24 * 60 * 60`（受信時刻の40日後、Unix**秒**）とする。
  2. **`DevicesTable` へ `UpdateItem`**:
     - `lastHeartbeatAt`（`timestamp`）と `isMonitoringEnabled` を更新する。
     - 既存の `userName` / `deviceModel` / `createdAt` 等の属性は上書きしないこと。未登録の `deviceId` の場合も Upsert として動作すること。
- **API Gateway 設定**:
  - `POST /heartbeat` に統合し、`apiKeyRequired: true` を設定する（Cognito Authorizer は付けない）。
  - 必要な IAM 権限（`heartbeatsTable.grantWriteData`, `devicesTable.grantWriteData`）を付与する。

### 3-3. `GET /heartbeats` Lambda (`ReadHeartbeatsLambda`, Node.js 22.x)
- **クエリパラメータ**:
  - `days`: 取得対象の日数（デフォルト `31`、不正値や上限超過時は `1〜40` の範囲に丸める）。
- **取得処理**:
  - `since = Date.now() - days * 24 * 60 * 60 * 1000` を算出し、`HeartbeatsTable` に対して `#ts >= :since` の `FilterExpression` 付き `Scan` を実行する（`LastEvaluatedKey` がある場合はページングループで全件取得）。
  - レスポンス形式: `{ heartbeats: [{ deviceId, timestamp, isMonitoringEnabled }, ...] }`（CORSヘッダー付与）。
- **API Gateway 設定**:
  - `GET /heartbeats` に統合し、既存の **Cognito Authorizer (`AuthorizationType.COGNITO`)** を適用する。
  - `heartbeatsTable.grantReadData` を付与する。

### 3-4. `Makefile` の更新
- `.PHONY` に `test-heartbeat` を追加する。
- `test-heartbeat`: `check-url` と `check-api-key` に依存させ、`x-api-key` ヘッダー付きで `POST $(API_URL)/heartbeat` にテストデータ（`deviceId=$(DEVICE_ID)`, `isMonitoringEnabled=true`）を送信するターゲットを実装する。
- `help` のコマンド一覧にも `test-heartbeat` を反映する。

## 4. 実行手順
1. ブランチ `feature/backend-heartbeat` を作成して切り替える。
2. `walk-tracker-backend-stack.ts` および Lambda 2関数（Node.js 22.x / AWS SDK v3）を実装する。
3. `/Makefile` に `test-heartbeat` を追加する。
4. `cd backend && npx cdk diff` で既存テーブルや既存APIに破壊的変更がないことを確認し、`make deploy` を実行する。
5. 以下の疎通確認を実施する。
   - `make test-heartbeat` → `HTTP Status: 200` になること。
   - APIキーなしで `POST /heartbeat` → `403 Forbidden` になること。
   - 認証ヘッダーなしで `GET /heartbeats` → `401 Unauthorized` になること。
6. 変更をコミットし、動作確認結果とともに完了を報告する。