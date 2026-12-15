package com.example.walkdetection_20260818

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.util.Log
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import com.google.android.gms.tasks.Task
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/** POST /events に添える位置情報 */
data class LocationData(val latitude: Double, val longitude: Double, val accuracy: Float?)

/**
 * 歩きスマホ検知 (DETECT) 時にだけ現在地を1回取得するヘルパー。
 * 常時測位はしない（バッテリー消費を避けるため）。失敗しても例外は投げず null を返す。
 */
class LocationProvider(context: Context) {

    private val appContext = context.applicationContext
    private val fusedLocationClient = LocationServices.getFusedLocationProviderClient(appContext)

    /**
     * 現在地を取得する。トグルOFF・権限なし・タイムアウト・取得失敗のときは null。
     * 1. getCurrentLocation (高精度) を timeoutMs まで待つ
     * 2. 取れなければ lastLocation (端末キャッシュ) を短いタイムアウトで試す
     */
    @SuppressLint("MissingPermission") // hasLocationPermission() で確認済み
    suspend fun fetchLocationOrNull(timeoutMs: Long = 3000L): LocationData? {
        if (!SettingsRepository.getLocationEnabled(appContext)) return null
        if (!hasLocationPermission(appContext)) {
            Log.w(TAG, "位置情報権限が未許可のため座標なしで送信します")
            return null
        }

        return try {
            val cancellationTokenSource = CancellationTokenSource()
            val current = withTimeoutOrNull(timeoutMs) {
                fusedLocationClient
                    .getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cancellationTokenSource.token)
                    .awaitOrNull()
            }
            if (current == null) cancellationTokenSource.cancel()

            val location = current ?: withTimeoutOrNull(LAST_LOCATION_TIMEOUT_MS) {
                fusedLocationClient.lastLocation.awaitOrNull()
            }
            if (location == null) {
                Log.w(TAG, "位置情報を取得できませんでした（タイムアウトまたは測位不可）")
                null
            } else {
                Log.d(TAG, "位置情報取得: ${if (current != null) "current" else "last"} 精度=${location.accuracy}m")
                LocationData(
                    latitude = location.latitude,
                    longitude = location.longitude,
                    accuracy = if (location.hasAccuracy()) location.accuracy else null
                )
            }
        } catch (e: SecurityException) {
            // バックグラウンド起動などで OS が位置情報アクセスを許可しない場合
            Log.w(TAG, "位置情報へのアクセスが拒否されました: ${e.message}")
            null
        } catch (e: Exception) {
            Log.e(TAG, "位置情報取得エラー: ${e.message}")
            null
        }
    }

    companion object {
        private const val TAG = "LocationProvider"
        private const val LAST_LOCATION_TIMEOUT_MS = 1000L

        fun hasLocationPermission(context: Context): Boolean =
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED
    }
}

/** Play Services の Task を待つ。失敗・キャンセル時は null（kotlinx-coroutines-play-services を追加しないための自前実装） */
private suspend fun Task<Location>.awaitOrNull(): Location? = suspendCancellableCoroutine { cont ->
    addOnSuccessListener { location -> if (cont.isActive) cont.resume(location) }
    addOnFailureListener { e ->
        Log.w("LocationProvider", "位置情報タスク失敗: ${e.message}")
        if (cont.isActive) cont.resume(null)
    }
    addOnCanceledListener { if (cont.isActive) cont.resume(null) }
}
