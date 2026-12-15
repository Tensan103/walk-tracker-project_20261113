# タスク: Web管理画面への「マップ」画面追加（Leaflet地図・ピン・ポップアップ・自動ズーム） (Step 4-3-3)

## 1. 目的と背景
Step 4-3-1〜4-3-2 でバックエンドおよび Android アプリが位置情報（`latitude`, `longitude`, `accuracy`）を送信・返却できるようになったため、Web 管理画面に **「マップ」** 画面を新規追加する。
API キー不要・追加課金なしの `leaflet` / `react-leaflet`（OpenStreetMap）を用い、歩きスマホの検知地点をピンで可視化する。

## 2. 対象コンポーネント
- `/admin-web-viewer` 配下のファイル
  - `package.json` (`leaflet`, `react-leaflet`, `@types/leaflet` の追加)
  - `src/utils/eventProcessing.ts` & `eventProcessing.test.ts` (座標フィールドの引き継ぎ、有効座標抽出ロジック、Vitest テスト追加)
  - `src/components/MapScreen.tsx` または `src/pages/MapScreen.tsx` (新規作成: 既存プロジェクトのディレクトリ構成に合わせること)
  - `src/App.tsx` (ナビゲーションを「タイムライン」「実績」「マップ」「デバイス管理」の4画面構成へ更新)

## 3. 実装要件

### 3-1. パッケージ導入と Leaflet マーカーアイコン対策
- `/admin-web-viewer` に `leaflet`, `react-leaflet`, `@types/leaflet` をインストールする（React のバージョンと互換性のある `react-leaflet` を選択すること）。
- `leaflet/dist/leaflet.css` をインポートする。
- **Vite ビルド時のアイコン欠損対策**:
  - `leaflet/dist/images/marker-icon.png`, `marker-icon-2x.png`, `marker-shadow.png` を明示的に import し、デフォルトアイコン（または専用 `L.icon`）へ設定すること（本番 S3/CloudFront デプロイ時にピン画像が 404 になるのを防ぐため）。

### 3-2. 座標データの引き継ぎと抽出ロジック (`src/utils/eventProcessing.ts`)
- 生イベント型および `PairedWalkEvent` 型に任意の `latitude?: number`, `longitude?: number`, `accuracy?: number` を追加する。
- ペアリング処理（`pairWalkEvents` 等）において、`DETECT` イベントが持つ `latitude`, `longitude`, `accuracy` を `PairedWalkEvent` に引き継ぐこと。
- 有効な座標を持つイベントのみを抽出する純粋関数（例: `filterLocatedEvents(events: PairedWalkEvent[])`）を追加する。
  - 条件: `latitude`, `longitude` がともに有限数値であり、`-90 <= latitude <= 90` かつ `-180 <= longitude <= 180` を満たすこと。
- **`eventProcessing.test.ts` に Vitest テストを追加**:
  - `DETECT` の座標が `PairedWalkEvent` に正しく引き継がれること。
  - 座標あり / 座標なし / `NaN` / 範囲外座標が混在する配列から、有効な座標付きイベントのみが抽出されること。

### 3-3. 「マップ」画面の実装 (`MapScreen.tsx`)
- **データ取得**:
  - 画面マウント時および「最新データに更新」ボタン押下時に、`authFetch` を用いて `GET /events` を取得し、タイムライン画面と同じペアリング処理を適用する。
- **フィルタ機能**:
  - タイムライン画面と同様に、**検知日時（開始日〜終了日 / JST基準）**、**デバイス名**、**ユーザー名**（部分一致）による絞り込みフィルタを地図上部に配置する。
- **件数サマリー表示**:
  - 絞り込み結果に対して **「位置情報あり: X件 / 絞り込み結果: Y件」** を表示し、屋内等で座標が取得できなかった件数も把握できるようにする。
- **地図表示 (`MapContainer` + `TileLayer`)**:
  - OpenStreetMap タイル（`https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png`）と適切な帰属表示（`attribution`）を設定する。
  - 地図コンテナに明確な高さ（例: `height: 550px` または `65vh`）を指定し、表示崩れを防ぐ。
  - **自動ズーム (`FitBounds` 内部コンポーネント)**:
    - `useMap()` を用いて、表示対象ピンが更新されるたびに表示範囲を自動調整する。
    - ピンが 0 件の場合: デフォルト座標（例: 東京駅 `[35.681236, 139.767125]`, zoom `12`）を表示。
    - ピンが 1 件の場合: その座標を中心に `setView([lat, lng], 16)`。
    - ピンが 2 件以上の場合: `L.latLngBounds(...)` を用いて `fitBounds(bounds, { padding: [40, 40], maxZoom: 16 })` を実行。
  - **ピン (`Marker`) とポップアップ (`Popup`)**:
    - 各座標付きイベントに `Marker` を配置する。
    - クリック時の `Popup` に以下を表示する。
      - 検知日時 (JST)
      - ユーザー名（未登録時は `"未登録"`）
      - デバイス名（未登録時は `"-"`）
      - 継続時間（例: `1分20秒` / 未解除時は `"-"`）
      - 測位精度（`accuracy` がある場合のみ、例: `精度: 約±15m`）

### 3-4. 4画面ナビゲーション構成への更新 (`src/App.tsx`)
- ヘッダー（またはナビゲーションバー）のタブを以下の4画面構成に更新する。
  1. **タイムライン**
  2. **実績**
  3. **マップ** (新規追加)
  4. **デバイス管理**

## 4. 実行手順
1. ブランチ `feature/admin-map-view` を作成して切り替える。
2. `leaflet`, `react-leaflet`, `@types/leaflet` をインストールする。
3. `eventProcessing.ts` の拡張と `eventProcessing.test.ts` へのテスト追加を行い、`cd admin-web-viewer && npm test` で全テストがパスすることを確認する。
4. `MapScreen.tsx` の新規作成および `src/App.tsx` の4画面化を実装する。
5. `cd admin-web-viewer && npm run build` で TypeScript・Vite ビルドエラーがないことを確認する。
6. 変更をコミットし、ローカル確認および `make deploy-web` での反映手順（`make test-post-location` で投入した座標にピンが立つことの確認）とともに完了を報告する。