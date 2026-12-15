# ==============================================================================
# Walk Tracker — ルート Makefile
# ==============================================================================
# 【主なターゲット】
#   make sync-env      — CDK Outputs を取得し全 .env / local.properties を更新
#   make deploy        — CDK デプロイ + sync-env を一括実行
#   make deploy-web    — 管理画面をビルドして S3 に同期し CloudFront を無効化
#   make test-heartbeat — POST /heartbeat の疎通確認（x-api-key 付き）
#   make test-post      — POST /events の疎通確認（LAT / LNG / ACCURACY 指定で座標付き）
#   make test-post-location — 東京駅の座標付きで POST /events を送信
# ==============================================================================

DEVICE_ID ?= test-device-001
CATEGORY  ?= DETECT
# 位置情報（任意）。LAT と LNG がともに指定されたときだけ送信 JSON に含める
LAT       ?=
LNG       ?=
ACCURACY  ?=

comma := ,
LOCATION_JSON = $(if $(and $(strip $(LAT)),$(strip $(LNG))),$(comma)\"latitude\":$(strip $(LAT))$(comma)\"longitude\":$(strip $(LNG))$(if $(strip $(ACCURACY)),$(comma)\"accuracy\":$(strip $(ACCURACY))))

# .env は sync-env で書き換わるため、Make 変数として読まずレシピ内のサブシェルで都度読み込む
LOAD_ENV = [ -f ./.env ] && . ./.env;

.PHONY: help sync-env deploy deploy-web test-heartbeat test-post test-post-location check-url check-api-key

help:
	@echo "========================================"
	@echo " Walk Tracker Makefile"
	@echo "========================================"
	@echo ""
	@echo "  make sync-env"
	@echo "      CloudFormation Outputs から API_URL / API_KEY / Cognito / S3・CF 設定を"
	@echo "      .env / admin-web-viewer/.env.local / android-app/local.properties に同期"
	@echo ""
	@echo "  make deploy"
	@echo "      CDK デプロイ（backend/ 配下）+ sync-env を一括実行"
	@echo ""
	@echo "  make deploy-web"
	@echo "      1. sync-env で最新設定を取得"
	@echo "      2. admin-web-viewer の本番ビルド（dist/ 生成）"
	@echo "      3. S3 にアップロード（--delete で古いファイルを削除）"
	@echo "      4. CloudFront キャッシュを無効化"
	@echo "      5. WEB_URL を表示"
	@echo ""
	@echo "  make test-heartbeat [DEVICE_ID=<id>]"
	@echo "      POST /heartbeat に x-api-key 付きでテスト送信（既定 DEVICE_ID=$(DEVICE_ID)）"
	@echo ""
	@echo "  make test-post [CATEGORY=DETECT|RELEASE] [LAT=<緯度> LNG=<経度> [ACCURACY=<m>]]"
	@echo "      POST /events に x-api-key 付きでテスト送信。LAT/LNG 未指定なら座標なし（後方互換の確認）"
	@echo ""
	@echo "  make test-post-location"
	@echo "      座標付きで POST /events を送信（LAT=35.681236 LNG=139.767125 ACCURACY=12.5）"
	@echo ""

sync-env:
	./scripts/sync-env.sh

deploy:
	cd backend && npx cdk deploy --require-approval never
	$(MAKE) sync-env

deploy-web:
	@echo ">>> [1/4] 環境変数を同期中..."
	$(MAKE) sync-env
	@echo ""
	@echo ">>> [2/4] 管理画面をビルド中..."
	cd admin-web-viewer && npm run build
	@echo ""
	@echo ">>> [3/4] S3 にアップロード中..."
	@( . ./.env && aws s3 sync admin-web-viewer/dist "s3://$${WEB_BUCKET_NAME}" --delete )
	@echo ""
	@echo ">>> [4/4] CloudFront キャッシュを無効化中..."
	@( . ./.env && aws cloudfront create-invalidation \
		--distribution-id "$${CLOUDFRONT_DISTRIBUTION_ID}" \
		--paths "/*" \
		--query "Invalidation.Id" --output text )
	@echo ""
	@echo ">>> デプロイ完了!"
	@( . ./.env && echo "    WEB_URL: $${WEB_URL}" )

check-url:
	@( $(LOAD_ENV) \
	if [ -z "$${API_URL}" ] || echo "$${API_URL}" | grep -q "xxxxxxxxxx"; then \
		echo "エラー: API_URL が未設定です。make sync-env を実行してください。"; exit 1; \
	fi )

check-api-key:
	@( $(LOAD_ENV) \
	if [ -z "$${API_KEY}" ]; then \
		echo "エラー: API_KEY が未設定です。make sync-env を実行してから再試行してください。"; exit 1; \
	fi )

test-heartbeat: check-url check-api-key
	@( $(LOAD_ENV) \
	TIMESTAMP=$$(date +%s%3N); \
	echo ">>> POST $${API_URL}/heartbeat (deviceId=$(DEVICE_ID), isMonitoringEnabled=true, timestamp=$$TIMESTAMP)"; \
	curl -sS -w "\nHTTP Status: %{http_code}\n" \
		-X POST "$${API_URL}/heartbeat" \
		-H "Content-Type: application/json" \
		-H "x-api-key: $${API_KEY}" \
		-d "{\"deviceId\":\"$(DEVICE_ID)\",\"timestamp\":$$TIMESTAMP,\"isMonitoringEnabled\":true}" )

test-post: check-url check-api-key
	@( $(LOAD_ENV) \
	TIMESTAMP=$$(date +%s%3N); \
	BODY="{\"deviceId\":\"$(DEVICE_ID)\",\"timestamp\":$$TIMESTAMP,\"category\":\"$(CATEGORY)\"$(LOCATION_JSON)}"; \
	echo ">>> POST $${API_URL}/events $$BODY"; \
	curl -sS -w "\nHTTP Status: %{http_code}\n" \
		-X POST "$${API_URL}/events" \
		-H "Content-Type: application/json" \
		-H "x-api-key: $${API_KEY}" \
		-d "$$BODY" )

test-post-location:
	@$(MAKE) --no-print-directory test-post LAT=35.681236 LNG=139.767125 ACCURACY=12.5
