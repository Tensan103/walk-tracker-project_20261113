package com.example.walkdetection_20260818

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * 端末の生存信号 (ハートビート) を POST /heartbeat へ送信する Worker。
 * 管理画面で「アンインストール」「監視OFFのまま放置」を検知するために定期実行する。
 */
class HeartbeatWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val isManual = inputData.getBoolean(KEY_MANUAL, false)
        val deviceId = BuildConfig.DEVICE_ID.trim()
        val apiUrl = BuildConfig.API_URL.trim()

        // 設定不備は再試行しても直らないため、送信せず失敗で終える
        if (deviceId.isEmpty()) {
            Log.e(TAG, "ハートビート送信中止: DEVICE_ID が未設定です (local.properties を確認)")
            return@withContext Result.failure()
        }
        if (apiUrl.isEmpty()) {
            Log.e(TAG, "ハートビート送信中止: API_URL が未設定です (local.properties を確認)")
            return@withContext Result.failure()
        }

        val body = JSONObject().apply {
            put("deviceId", deviceId)
            put("timestamp", System.currentTimeMillis())
            put("isMonitoringEnabled", SettingsRepository.getMonitoringEnabled(applicationContext))
        }.toString().toRequestBody("application/json".toMediaType())

        val request = Request.Builder()
            .url("${apiUrl.trimEnd('/')}/heartbeat")
            .post(body)
            .header("x-api-key", BuildConfig.API_KEY)
            .build()

        try {
            httpClient.newCall(request).execute().use { response ->
                when {
                    response.isSuccessful -> {
                        Log.d(TAG, "ハートビート送信成功")
                        Result.success()
                    }
                    // 5xx はサーバー側の一時障害とみなして再試行。4xx (API Key 不備など) は再試行しても直らない
                    response.code >= 500 && !isManual -> {
                        Log.w(TAG, "ハートビート送信失敗 (再試行): HTTP ${response.code}")
                        Result.retry()
                    }
                    else -> {
                        Log.e(TAG, "ハートビート送信失敗: HTTP ${response.code}")
                        Result.failure()
                    }
                }
            }
        } catch (e: IOException) {
            Log.w(TAG, "ハートビート通信エラー: ${e.message}")
            // 手動送信は結果をすぐ画面に返したいので、バックオフ再試行せず失敗で終える
            if (isManual) Result.failure() else Result.retry()
        }
    }

    companion object {
        private const val TAG = "HeartbeatWorker"
        private const val PERIODIC_WORK_NAME = "device_heartbeat"
        private const val KEY_MANUAL = "manual"

        private val httpClient = OkHttpClient()

        /** 1時間ごとの定期送信を登録する。KEEP なのでアプリ起動のたびに呼んでも周期はリセットされない。 */
        fun schedulePeriodic(context: Context) {
            val request = PeriodicWorkRequestBuilder<HeartbeatWorker>(1, TimeUnit.HOURS)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                PERIODIC_WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                request
            )
        }

        /** 検証用に1回だけ即時送信する。戻り値の ID で WorkInfo を監視して結果を確認できる。 */
        fun sendNow(context: Context): UUID {
            val request = OneTimeWorkRequestBuilder<HeartbeatWorker>()
                .setInputData(workDataOf(KEY_MANUAL to true))
                .build()
            WorkManager.getInstance(context).enqueue(request)
            return request.id
        }
    }
}
