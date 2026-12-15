package com.example.walkdetection_20260818

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import com.google.android.gms.location.ActivityRecognition
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionRequest
import com.google.android.gms.location.DetectedActivity

/**
 * Activity Recognition Transition API の登録・解除（比較検証用のシャドーモード）。
 * 結果は ActivityTransitionReceiver で ComparisonLogger に記録するだけで、警告表示や AWS 送信は行わない。
 */
object ActivityRecognitionManager {
    private const val TAG = "ActivityRecognitionMgr"
    private const val REQUEST_CODE = 4401

    const val ACTION_ACTIVITY_TRANSITION =
        "${BuildConfig.APPLICATION_ID}.ACTION_ACTIVITY_TRANSITION"

    private val MONITORED_ACTIVITIES = listOf(
        DetectedActivity.WALKING,
        DetectedActivity.RUNNING,
        DetectedActivity.IN_VEHICLE
    )

    fun hasPermission(context: Context): Boolean =
        // API 28 以下は com.google.android.gms.permission.ACTIVITY_RECOGNITION（インストール時権限）で足りる
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACTIVITY_RECOGNITION) ==
            PackageManager.PERMISSION_GRANTED

    /** トグルON かつ権限ありなら監視を開始する。重複呼び出しは同じ PendingIntent で上書きされるだけなので安全 */
    @SuppressLint("MissingPermission") // hasPermission() で確認済み
    fun startIfEnabled(context: Context) {
        if (!SettingsRepository.getArComparisonEnabled(context)) return
        if (!hasPermission(context)) {
            Log.w(TAG, "ACTIVITY_RECOGNITION 権限が未許可のため AR 監視を開始しません")
            ComparisonLogger.updateArStatus("権限なし")
            return
        }
        val transitions = MONITORED_ACTIVITIES.flatMap { activity ->
            listOf(
                ActivityTransition.ACTIVITY_TRANSITION_ENTER,
                ActivityTransition.ACTIVITY_TRANSITION_EXIT
            ).map { type ->
                ActivityTransition.Builder()
                    .setActivityType(activity)
                    .setActivityTransition(type)
                    .build()
            }
        }
        try {
            ActivityRecognition.getClient(context)
                .requestActivityTransitionUpdates(ActivityTransitionRequest(transitions), pendingIntent(context))
                .addOnSuccessListener {
                    Log.d(TAG, "AR 監視開始")
                    ComparisonLogger.log(ComparisonLogger.SOURCE_AR, "MONITOR_START", "Transition API 登録")
                    if (ComparisonLogger.arStatus.value in listOf("未開始", "停止", "権限なし")) {
                        ComparisonLogger.updateArStatus("判定待ち")
                    }
                }
                .addOnFailureListener { e ->
                    Log.e(TAG, "AR 監視開始失敗: ${e.message}")
                    ComparisonLogger.log(ComparisonLogger.SOURCE_AR, "MONITOR_ERROR", e.message ?: "")
                }
        } catch (e: SecurityException) {
            Log.e(TAG, "AR 監視開始失敗（権限）: ${e.message}")
        }
    }

    /** 監視を解除する。未登録でも安全に呼べる */
    @SuppressLint("MissingPermission")
    fun stop(context: Context) {
        try {
            ActivityRecognition.getClient(context)
                .removeActivityTransitionUpdates(pendingIntent(context))
                .addOnSuccessListener {
                    Log.d(TAG, "AR 監視解除")
                    ComparisonLogger.updateArStatus("停止")
                }
                .addOnFailureListener { e -> Log.w(TAG, "AR 監視解除失敗: ${e.message}") }
        } catch (e: SecurityException) {
            // 権限が取り消された後の解除。登録自体も無効になっているため問題ない
            Log.w(TAG, "AR 監視解除（権限なし）: ${e.message}")
            ComparisonLogger.updateArStatus("停止")
        }
    }

    private fun pendingIntent(context: Context): PendingIntent {
        // 明示的 Intent を使う（Android 14 以降、暗黙的 Intent の MUTABLE PendingIntent は禁止）
        val intent = Intent(context, ActivityTransitionReceiver::class.java).apply {
            action = ACTION_ACTIVITY_TRANSITION
        }
        // OS が extras に ActivityTransitionResult を書き込むため MUTABLE が必須（IMMUTABLE だと結果が空になる）
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        return PendingIntent.getBroadcast(context.applicationContext, REQUEST_CODE, intent, flags)
    }

    fun activityName(type: Int): String = when (type) {
        DetectedActivity.WALKING -> "WALKING"
        DetectedActivity.RUNNING -> "RUNNING"
        DetectedActivity.IN_VEHICLE -> "IN_VEHICLE"
        DetectedActivity.ON_BICYCLE -> "ON_BICYCLE"
        DetectedActivity.ON_FOOT -> "ON_FOOT"
        DetectedActivity.STILL -> "STILL"
        else -> "UNKNOWN($type)"
    }
}
