# タスク: 生存管理の失敗率計算・グラフ用集計ロジックとVitestテスト実装 (Step 4-2-3)

## 1. 目的と背景
次ステップ（Step 4-2-4）で管理画面に実装する「直近の生存報告失敗率」「過去1週間ヒートマップ」「過去1か月日別棒グラフ」のデータ処理ロジックを純粋関数として切り出し、Vitest によるユニットテストで境界値・エッジケースを担保する。
※本タスクでは UI コンポーネントおよびバックエンドは変更しない。

## 2. 対象コンポーネント
- `/admin-web-viewer` 配下のファイル
  - `src/utils/heartbeatAnalytics.ts` (新規作成: 死活判定・失敗率計算・1週間ヒートマップ・1か月日別集計)
  - `src/utils/heartbeatAnalytics.test.ts` (新規作成: 上記すべての純粋関数に対する Vitest ユニットテスト)

## 3. 実装要件

### 3-1. 型定義とデフォルト設定 (`src/utils/heartbeatAnalytics.ts`)
以下の型・定数を定義しエクスポートすること。

- `HeartbeatRecord`: `{ deviceId: string; timestamp: number; isMonitoringEnabled: boolean }`
- `BusinessHoursConfig`:
  - `startHour: number`（0〜23、デフォルト `9`）
  - `endHour: number`（1〜24、デフォルト `17` → `9:00〜16:59` の8スロットを対象とする `startHour <= hour < endHour`）
  - `excludeWeekends: boolean`（デフォルト `true`：JST基準で土曜・日曜を営業時間外とする）
- `DEFAULT_BUSINESS_HOURS: BusinessHoursConfig = { startHour: 9, endHour: 17, excludeWeekends: true }`

※日時・曜日・時間帯の判定は、実行環境のタイムゾーンに依存しないよう**すべて JST（UTC+9）基準**で厳密に計算すること。

### 3-2. 死活ステータス判定 (`evaluateHeartbeatStatus`)
- 入力: `lastHeartbeatAt?: number | null`, `nowMs: number = Date.now()`
- 戻り値: `"ONLINE" | "WARNING" | "OFFLINE"`
  - `lastHeartbeatAt` が未定義/`null`、または `nowMs - lastHeartbeatAt > 24時間`: `"OFFLINE"`
  - `2時間 < nowMs - lastHeartbeatAt <= 24時間`: `"WARNING"`
  - `nowMs - lastHeartbeatAt <= 2時間`: `"ONLINE"`

### 3-3. 1時間スロット方式の失敗率計算 (`calculateHeartbeatFailureRate`)
- 入力:
  - `heartbeats: HeartbeatRecord[]`（対象デバイス1台分の履歴）
  - `options: { days?: number; businessHours?: BusinessHoursConfig; deviceCreatedAt?: number; nowMs?: number }`
    - `days`: 集計対象日数（デフォルト `7`：今日を含む直近7日間）
- **1時間スロットの判定ルール**:
  - 対象期間内の各「1時間枠（`YYYY-MM-DD HH:00:00〜HH:59:59` JST）」を1スロットとする。
  - **分母から除外するスロット**:
    1. **現在進行中および未来のスロット**: スロット終了時刻が `nowMs` より後の枠（例: 現在 `10:20` の場合、`10:00` 枠以降は未確定のため除外し、`9:00` 枠までを評価対象とする）。
    2. **デバイス登録前のスロット**: `deviceCreatedAt` が指定されている場合、スロット終了時刻が `deviceCreatedAt` より前の枠。
    3. **営業時間外のスロット**: `hour < startHour` または `hour >= endHour`、あるいは `excludeWeekends === true` かつ JST 土日の枠。
  - **成功 / 失敗の判定**:
    - 対象スロット内に1件以上のハートビートがあれば「成功（`receivedSlots`）」、0件なら「失敗（`missedSlots`）」。
    - 同一スロット内に複数回受信があっても、カウントは `1` とする。
- **戻り値 (`FailureRateResult`)**:
  - `totalSlots: number`（分母）
  - `receivedSlots: number`
  - `missedSlots: number`
  - `failureRate: number | null`（`totalSlots === 0` の場合は `null`、それ以外は `missedSlots / totalSlots * 100` を小数第1位等で丸めた値）

### 3-4. 過去1週間ヒートマップ用データ変換 (`buildWeeklyHeatmapData`)
- 入力: `heartbeats: HeartbeatRecord[]`, `options: { businessHours?: BusinessHoursConfig; deviceCreatedAt?: number; nowMs?: number }`
- 出力: JST基準で直近7日間（古い日付 → 今日）の配列。各日は `{ date: "YYYY-MM-DD", dayOfWeek: number, cells: HeatmapCell[] }`（`0` 時〜 `23` 時の24セル）。
- 各 `HeatmapCell` の `status` 優先順位:
  1. スロット内に受信あり & いずれかが `isMonitoringEnabled === true` → `"RECEIVED_ON"`（緑）
  2. スロット内に受信あり & すべて `isMonitoringEnabled === false` → `"RECEIVED_OFF"`（黄）
  3. 現在進行中または未来のスロット → `"FUTURE"`（薄灰）
  4. `deviceCreatedAt` より前のスロット → `"BEFORE_REGISTERED"`（薄灰）
  5. 営業時間外のスロット → `"OUT_OF_HOURS"`（灰）
  6. 上記以外（営業時間内かつ未受信） → `"MISSED"`（赤）

### 3-5. 過去1か月日別棒グラフ用データ変換 (`buildMonthlyDailyStats`)
- 入力: `heartbeats: HeartbeatRecord[]`, `options: { days?: number; businessHours?: BusinessHoursConfig; deviceCreatedAt?: number; nowMs?: number }`（`days` デフォルト `30`）
- 出力: JST基準で過去 `days` 日間（古い日付 → 今日）の日別配列 `DailyHeartbeatStat[]`。
  - 各要素: `{ date: "YYYY-MM-DD", isBusinessDay: boolean, totalSlots: number, receivedSlots: number, missedSlots: number, successRate: number | null, failureRate: number | null }`
  - `totalSlots === 0`（土日や登録前など）の日は `successRate: null, failureRate: null` とする。

### 3-6. Vitest ユニットテスト (`src/utils/heartbeatAnalytics.test.ts`)
以下のケースを網羅するテストを作成し、`npm test` がすべてパスすること。
- `evaluateHeartbeatStatus`: 2時間ちょうど / 2時間1ms / 24時間ちょうど / 24時間1ms / 未受信の境界値
- `calculateHeartbeatFailureRate`:
  - JST日付・時刻境界（UTC 15:00 = JST 00:00、営業時間 9:00 と 17:00 の境界）
  - 同一スロット内に複数回受信しても重複カウントされないこと
  - 土日除外 `true` / `false` の切り替え
  - 現在進行中の時間枠および未来枠が分母から除外されること
  - `deviceCreatedAt` より前の枠が除外され、登録直後（分母0）は `failureRate: null` になること
- `buildWeeklyHeatmapData`: 7日 × 24セル生成、`RECEIVED_ON` / `RECEIVED_OFF` / `MISSED` / `OUT_OF_HOURS` / `FUTURE` の判定
- `buildMonthlyDailyStats`: 30日分の配列長、日別 `successRate` / `failureRate` 計算、休業日（分母0）が `null` になること

## 4. 実行手順
1. ブランチ `feature/admin-heartbeat-logic` を作成して切り替える。
2. `src/utils/heartbeatAnalytics.ts` を実装する。
3. `src/utils/heartbeatAnalytics.test.ts` を実装し、`cd admin-web-viewer && npm test` で既存テスト含め全テストがパスすることを確認する。
4. `npm run build` で TypeScript ビルドエラーがないことを確認する。
5. 変更をコミットし、テスト実行結果とともに完了を報告する。