package com.example.walkdetection_20260818

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionResult

/**
 * Activity Recognition Transition API の結果を受け取り、比較ログに記録するだけのレシーバー。
 * 警告表示や AWS への送信は一切行わない（既存の歩数センサー検知には影響させない）。
 */
class ActivityTransitionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ActivityRecognitionManager.ACTION_ACTIVITY_TRANSITION) return
        if (!ActivityTransitionResult.hasResult(intent)) return
        val result = ActivityTransitionResult.extractResult(intent) ?: return

        val nowWallMs = System.currentTimeMillis()
        val nowElapsedNs = SystemClock.elapsedRealtimeNanos()

        for (event in result.transitionEvents) {
            val activity = ActivityRecognitionManager.activityName(event.activityType)
            val isEnter = event.transitionType == ActivityTransition.ACTIVITY_TRANSITION_ENTER
            val eventName = "${activity}_${if (isEnter) "ENTER" else "EXIT"}"

            // OS が判定した時刻（起動からの経過時間）を実時刻に換算して記録し、受信までの遅れを detail に残す
            val delayMs = ((nowElapsedNs - event.elapsedRealTimeNanos) / 1_000_000L).coerceAtLeast(0)
            val eventWallMs = nowWallMs - delayMs
            ComparisonLogger.log(
                ComparisonLogger.SOURCE_AR,
                eventName,
                "受信遅延 ${"%.1f".format(delayMs / 1000.0)}秒",
                eventWallMs
            )

            if (isEnter) {
                ComparisonLogger.updateArStatus(activity)
            } else if (ComparisonLogger.arStatus.value == activity) {
                // 監視対象外（STILL など）への遷移は通知されないため「静止等」とする
                ComparisonLogger.updateArStatus("静止等")
            }
            Log.d(TAG, "AR transition: $eventName (遅延 ${delayMs}ms)")
        }
    }

    companion object {
        private const val TAG = "ActivityTransitionRcv"
    }
}
