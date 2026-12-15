# タスク: バックエンドおよびMakefileの位置情報フィールド対応 (Step 4-3-1)

## 1. 目的と背景
Phase 4-3（位置情報の地図表示）の第1段階として、既存のイベント登録・取得API（`POST /events`, `GET /events`）を任意の位置情報フィールド（`latitude`, `longitude`, `accuracy`）に対応させる。
DynamoDB（`WalkEventsTable`）はスキーマレスのためテーブル定義の変更は行わず、既存の座標なしイベントとの後方互換性を完全に維持する。

## 2. 対象コンポーネント
- `/backend/lambda/` 配下の該当ファイル
  - `WriteEventLambda` (`POST /events` 処理)
  - `ReadEventLambda` (`GET /events` 処理)
- `/Makefile` (`test-post` での座標付きテスト送信対応)

## 3. 実装要件

### 3-1. `WriteEventLambda` (`POST /events`) の拡張
リクエストボディで既存の `deviceId`, `timestamp`, `category` に加え、以下の任意フィールドを受け取れるようにする。
- `latitude?: number | null`（緯度）
- `longitude?: number | null`（経度）
- `accuracy?: number | null`（測位誤差・メートル）

**バリデーションおよび保存ルール**:
1. **未指定・`null` の扱い（後方互換性）**:
   - `latitude`・`longitude` がともに未指定または `null` の場合は、従来通り位置情報なしで正常保存する（屋内等で取得できなかった端末をブロックしない）。
2. **ペア指定と範囲チェック**:
   - `latitude` と `longitude` の片方だけ指定された場合は `400 Bad Request` を返す。
   - 両方指定された場合、いずれも有限数値（`typeof v === "number" && Number.isFinite(v)`）であり、かつ `-90 <= latitude <= 90`、`-180 <= longitude <= 180` の範囲内であることを検証する。範囲外または型不正の場合は `400 Bad Request` を返す。
3. **`accuracy` のチェック**:
   - 未指定または `null` の場合は保存しない。
   - 指定された場合は `typeof v === "number" && Number.isFinite(v) && v >= 0` を満たすことを検証し、不正値なら `400 Bad Request` を返す（座標が未指定で `accuracy` のみ送られた場合は無視または `400` で統一）。
4. **DynamoDB への保存**:
   - 有効な値が渡されたフィールドのみ `PutItem` の `Item` に追加する（`undefined` を含めないこと）。

### 3-2. `ReadEventLambda` (`GET /events`) の拡張
- `WalkEventsTable` から取得した各イベントオブジェクトに `latitude`, `longitude`, `accuracy` が存在する場合、レスポンス JSON の各要素にそのまま含めて返却する。
- 過去の座標なしイベントでは未設定（キー省略または `null` なし）のまま返却し、既存の `DevicesTable` との結合処理（`userName`, `deviceModel`）に影響を与えないこと。

### 3-3. `Makefile` の更新
- `test-post` ターゲットで、オプション変数 `LAT`, `LNG`, `ACCURACY`（デフォルト空）を指定できるようにする。
  - `LAT` と `LNG` がともに指定された場合のみ、送信 JSON に `"latitude": $(LAT), "longitude": $(LNG)`（および `ACCURACY` 指定時は `"accuracy": $(ACCURACY)`）を含めて `POST /events` を実行する。
  - 未指定時は従来通り座標なしで送信し、後方互換性のテストとして機能させる。
- 座標付きテストを手軽に実行できるよう、`test-post-location` ターゲット（例: `LAT=35.681236 LNG=139.767125 ACCURACY=12.5` を渡して `test-post` を呼ぶ）を追加し、`help` にも記載する。

## 4. 実行手順
1. ブランチ `feature/backend-location-fields` を作成して切り替える。
2. `WriteEventLambda` と `ReadEventLambda` を改修する（Node.js 22.x / AWS SDK v3 準拠）。
3. `/Makefile` に座標送信オプションおよび `test-post-location` を追加する。
4. `cd backend && npx cdk diff` を実行し、テーブルやAPI定義に意図しない変更がなく、Lambdaコードの更新のみであることを確認したうえで `make deploy` を実行する。
5. 以下の疎通確認を実施する。
   - `make test-post`（座標なし） → `HTTP Status: 200`
   - `make test-post-location`（座標あり） → `HTTP Status: 200`
   - 範囲外の座標（例: `LAT=999 LNG=139.7 make test-post`） → `HTTP Status: 400`
6. 変更をコミットし、動作確認結果とともに完了を報告する。