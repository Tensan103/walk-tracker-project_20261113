package com.example.walkdetection_20260818

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.BufferedWriter
import java.io.File
import java.io.FileWriter
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.time.Duration.Companion.seconds

/**
 * センサー処理を画面オフ時にも継続するための Foreground Service。
 *
 * 状態の2階層:
 *  1. サービス稼働 (ACTION_START / ACTION_STOP): センサー監視・歩行判定・AWS送信
 *  2. ロギング (ACTION_START_LOGGING / ACTION_STOP_LOGGING): CSVファイルへの書き込み
 *
 * LoggerScreen から ACTION_START_LOGGING を受け取るとロギングを開始し、
 * サービスが未起動の場合は自動的に起動する。
 * これにより MainScreen の「歩行判定」と LoggerScreen の「CSV記録」が独立して動作する。
 */
class SensorTrackingService : Service() {

    private lateinit var sensorManager: SensorManager
    private var sensorEventListener: SensorEventListener? = null

    private val serviceScope = CoroutineScope(Dispatchers.Default + SupervisorJob())

    private var writer: BufferedWriter? = null
    private val okHttpClient = OkHttpClient()

    // スライディングウィンドウ用フィールド (センサーコールバックから排他的にアクセス)
    private val stepTimestamps = mutableListOf<Long>()
    private var walkingTimeoutJob: Job? = null
    private var stepCount = 0

    // 二重初期化防止フラグ (START / START_LOGGING が重複しても安全)
    private var isInitialized = false

    // DETECT が発生した時刻。RELEASE 時に履歴を生成するために保持する。
    private var detectStartMs: Long? = null
    // DETECT が発生した時点の累計歩数。歩数差分を計算するために保持する。
    private var detectStartStepCount: Int? = null

    // SYSTEM_ALERT_WINDOW オーバーレイ View の参照 (表示中は非 null)
    private var overlayView: View? = null

    private val awsApiUrl = "${BuildConfig.API_URL.trimEnd('/')}/events"

    // DETECT 時のオンデマンド測位用
    private val locationProvider by lazy { LocationProvider(this) }
    private val awsApiKey = BuildConfig.API_KEY

    companion object {
        private const val TAG = "SensorTrackingService"
        private const val NOTIFICATION_CHANNEL_ID = "walk_tracking_channel"
        private const val NOTIFICATION_ID = 1001

        /** MainScreen からサービスを起動する Action (センサー監視のみ、CSVロギングなし) */
        const val ACTION_START = "com.example.walkdetection_20260818.ACTION_START"
        const val ACTION_REFRESH_FOREGROUND_TYPE = "com.example.walkdetection_20260818.ACTION_REFRESH_FOREGROUND_TYPE"

        /** MainScreen / 任意からサービスを完全停止する Action */
        const val ACTION_STOP = "com.example.walkdetection_20260818.ACTION_STOP"

        /** LoggerScreen から CSV ロギングを開始する Action (サービス未起動なら自動起動) */
        const val ACTION_START_LOGGING = "com.example.walkdetection_20260818.ACTION_START_LOGGING"

        /** LoggerScreen から CSV ロギングのみ停止する Action (サービスは継続) */
        const val ACTION_STOP_LOGGING = "com.example.walkdetection_20260818.ACTION_STOP_LOGGING"

        /** ACTION_START_LOGGING に付加するメモ文字列の Extra キー */
        const val EXTRA_MEMO = "extra_memo"

        private const val ALERT_CHANNEL_ID = "walk_alert_channel"
        private const val ALERT_NOTIFICATION_ID = 1002
        private const val ALERT_REQUEST_CODE = 101
    }

    // -------------------------------------------------------------------------
    // Lifecycle
    // -------------------------------------------------------------------------

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP_LOGGING -> {
                stopLogging()
            }
            ACTION_REFRESH_FOREGROUND_TYPE -> {
                // 位置情報権限の許可後、稼働中のサービスに location タイプを付け直す（アプリ前面から呼ぶこと）
                if (isInitialized) startAsForeground() else initializeService()
            }
            ACTION_START_LOGGING -> {
                // サービス未起動なら自動起動 (センサー登録など)
                if (!isInitialized) initializeService()
                val memo = intent.getStringExtra(EXTRA_MEMO) ?: ""
                startLogging(memo)
            }
            else -> {
                // ACTION_START または OS による再起動 (START_STICKY)
                if (!isInitialized) initializeService()
            }
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        // 歩行検知中に停止された場合、RELEASE を強制送信して履歴を記録する
        if (SensorStateRepository.isWalking.value) {
            val releaseMs = System.currentTimeMillis()
            val detectMs = detectStartMs
            if (detectMs != null) {
                val durationSec = ((releaseMs - detectMs) / 1000L).toInt().coerceAtLeast(0)
                val stepsWalked = detectStartStepCount?.let { stepCount - it }?.coerceAtLeast(0) ?: 0
                SensorStateRepository.addWalkHistoryItem(
                    WalkHistoryItem(detectMs, releaseMs, durationSec, stepsWalked)
                )
                ComparisonLogger.log(
                    ComparisonLogger.SOURCE_STEP, "RELEASE",
                    "サービス停止 / ${durationSec}秒 / ${stepsWalked}歩", releaseMs
                )
                detectStartMs = null
                detectStartStepCount = null
            }
            ComparisonLogger.updateStepStatus("待機中")
            // serviceScope はこの後 cancel するため、プロセス寿命の applicationScope で送信する
            (applicationContext as WalkTrackerApplication).applicationScope.launch {
                sendEventToAWS("RELEASE")
            }
            Log.d(TAG, "onDestroy: 検知中のため RELEASE を強制送信")
        }

        // センサー解除
        sensorEventListener?.let { sensorManager.unregisterListener(it) }
        ActivityRecognitionManager.stop(this)
        walkingTimeoutJob?.cancel()

        // ロギング中であれば同期的にファイルを閉じる
        if (SensorStateRepository.isLoggingEnabled.value) {
            try {
                writer?.write("${System.nanoTime()},TOGGLE_OFF,0.0,0.0,0.0,$stepCount\n")
                writer?.flush()
                writer?.close()
            } catch (_: IOException) {}
            writer = null
        }

        removeOverlay()
        serviceScope.cancel()

        SensorStateRepository.updateServiceRunning(false)
        SensorStateRepository.updateLoggingEnabled(false)
        SensorStateRepository.updateIsWalking(false)

        super.onDestroy()
        Log.d(TAG, "SensorTrackingService が停止しました")
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // スワイプアウト時もサービスを停止しない。START_STICKY により OS が再起動する。
        Log.d(TAG, "タスクが削除されましたが、サービスは継続します")
        super.onTaskRemoved(rootIntent)
    }

    // -------------------------------------------------------------------------
    // Service initialization
    // -------------------------------------------------------------------------

    private fun initializeService() {
        startAsForeground()
        SensorStateRepository.reset()
        SensorStateRepository.updateServiceRunning(true)
        registerSensors()
        ActivityRecognitionManager.startIfEnabled(this)  // 比較検証 ON 時のみ AR をシャドーモードで並行稼働
        isInitialized = true
        Log.d(TAG, "Service initialized")
    }

    // -------------------------------------------------------------------------
    // Foreground notification
    // -------------------------------------------------------------------------

    private fun createNotificationChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(
                NOTIFICATION_CHANNEL_ID,
                "歩行検知サービス",
                NotificationManager.IMPORTANCE_LOW
            ).apply { description = "歩行検知システムがバックグラウンドで稼働中です" }
        )
        // Full-Screen Intent 用の高優先度チャンネル
        nm.createNotificationChannel(
            NotificationChannel(
                ALERT_CHANNEL_ID,
                "歩行検知アラート",
                NotificationManager.IMPORTANCE_HIGH
            ).apply { description = "歩行検知時に前面表示するための高優先度通知" }
        )
    }

    private fun startAsForeground() {
        val notification = NotificationCompat.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setContentTitle("歩行検知システム稼働中")
            .setContentText("センサーを監視しています")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // location タイプは位置情報権限があるときだけ付与する（未許可で指定すると SecurityException）
            val withLocation = LocationProvider.hasLocationPermission(this)
            val type = if (withLocation) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH
            }
            try {
                startForeground(NOTIFICATION_ID, notification, type)
            } catch (e: SecurityException) {
                // 権限があってもバックグラウンド起動（画面ON受信時など）では location タイプが拒否されることがある。
                // 検知自体を止めないよう health のみで起動し直す（この場合 DETECT は座標なしで送信される）
                if (!withLocation) throw e
                Log.w(TAG, "location タイプでの起動が拒否されたため health のみで起動: ${e.message}")
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH)
            }
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        Log.d(TAG, "Foreground Service 起動")
    }

    // -------------------------------------------------------------------------
    // Sensor registration
    // -------------------------------------------------------------------------

    private fun registerSensors() {
        sensorManager = getSystemService(SENSOR_SERVICE) as SensorManager
        val accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        val stepDetector = sensorManager.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR)

        val listener = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent?) {
                event ?: return
                val tSec = SettingsRepository.getTSec(this@SensorTrackingService)
                val sSteps = SettingsRepository.getSSteps(this@SensorTrackingService)
                val rSec = SettingsRepository.getRSec(this@SensorTrackingService)

                when (event.sensor.type) {
                    Sensor.TYPE_ACCELEROMETER -> {
                        SensorStateRepository.updateAccel(event.values)
                        // ロギングが有効な場合のみ CSV 書き込み
                        if (SensorStateRepository.isLoggingEnabled.value) {
                            writeLog("ACCEL", event.timestamp, event.values, stepCount)
                        }
                    }
                    Sensor.TYPE_STEP_DETECTOR -> {
                        if (event.values[0] == 1.0f) {
                            handleStep(event.timestamp, tSec, sSteps, rSec)
                        }
                    }
                }
            }

            override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
        }

        sensorManager.registerListener(listener, accelerometer, SensorManager.SENSOR_DELAY_UI)
        if (stepDetector != null) {
            sensorManager.registerListener(listener, stepDetector, SensorManager.SENSOR_DELAY_UI)
        } else {
            Log.w(TAG, "TYPE_STEP_DETECTOR 非対応デバイス")
        }
        sensorEventListener = listener
    }

    // -------------------------------------------------------------------------
    // Walking detection (スライディングウィンドウ)
    // -------------------------------------------------------------------------

    /**
     * @param tSec  スライディングウィンドウの幅 (秒)。この時間内に sSteps 歩で「検知」と判定する。
     * @param sSteps 検知に必要な歩数。
     * @param rSec  歩行検知後、最後の歩行から何秒経過したら「監視中」に戻すか (解除タイムアウト)。
     */
    private fun handleStep(eventTimestampNs: Long, tSec: Int, sSteps: Int, rSec: Int) {
        stepCount += 1
        SensorStateRepository.updateStepCount(stepCount)

        // ロギングが有効な場合のみ CSV 書き込み
        if (SensorStateRepository.isLoggingEnabled.value) {
            writeLog("STEP", eventTimestampNs, floatArrayOf(1f, 0f, 0f), stepCount)
        }

        val currentTimeMs = System.currentTimeMillis()
        stepTimestamps.add(currentTimeMs)
        // tSec ウィンドウより古いタイムスタンプを除去（検知判定用）
        stepTimestamps.removeAll { currentTimeMs - it > (tSec * 1000L) }

        if (stepTimestamps.size >= sSteps) {
            if (!SensorStateRepository.isWalking.value) {
                SensorStateRepository.updateIsWalking(true)
                val detectMs = System.currentTimeMillis()
                detectStartMs = detectMs                     // DETECT 時刻を記録
                detectStartStepCount = stepCount             // DETECT 時の歩数を記録
                triggerAlert()                               // 警告は測位を待たずに即時表示
                ComparisonLogger.log(
                    ComparisonLogger.SOURCE_STEP, "DETECT",
                    "直近${tSec}秒で${stepTimestamps.size}歩", detectMs
                )
                ComparisonLogger.updateStepStatus("検知中")
                serviceScope.launch {
                    // 測位に最大数秒かかっても検知時刻がずれないよう、timestamp は検知時点の値を使う
                    val location = locationProvider.fetchLocationOrNull(3000L)
                    sendEventToAWS("DETECT", detectMs, location)
                }
            }
        }

        // 解除タイムアウト: 最後の歩行から rSec 秒後に「監視中」へ戻す
        walkingTimeoutJob?.cancel()
        walkingTimeoutJob = serviceScope.launch {
            delay(rSec.seconds)   // ← tSec ではなく rSec を使用
            SensorStateRepository.updateIsWalking(false)
            stepTimestamps.clear()

            // 履歴を生成して Repository に追加
            val detectMs = detectStartMs
            if (detectMs != null) {
                val releaseMs = System.currentTimeMillis()
                val durationSec = ((releaseMs - detectMs) / 1000L).toInt().coerceAtLeast(0)
                val stepsWalked = detectStartStepCount?.let { stepCount - it }?.coerceAtLeast(0) ?: 0
                SensorStateRepository.addWalkHistoryItem(
                    WalkHistoryItem(detectMs, releaseMs, durationSec, stepsWalked)
                )
                ComparisonLogger.log(
                    ComparisonLogger.SOURCE_STEP, "RELEASE",
                    "${durationSec}秒 / ${stepsWalked}歩", releaseMs
                )
                detectStartMs = null
                detectStartStepCount = null
            }
            ComparisonLogger.updateStepStatus("待機中")

            removeOverlay()
            sendEventToAWS("RELEASE")
        }
    }

    // -------------------------------------------------------------------------
    // CSV Logging
    // -------------------------------------------------------------------------

    /**
     * CSV ロギングを開始する。
     * @param memo ファイル名末尾に付けるメモ文字列 (ファイル名に使えない文字は _ に置換)
     */
    private fun startLogging(memo: String) {
        if (SensorStateRepository.isLoggingEnabled.value) {
            Log.w(TAG, "ロギングは既に開始されています")
            return
        }
        try {
            val sdf = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.getDefault())
            val safeMemo = memo.replace(Regex("[\\\\/:*?\"<>|]"), "_")
            val suffix = if (safeMemo.isNotBlank()) "_$safeMemo" else ""
            val fileName = "SensorLog_${sdf.format(Date())}${suffix}.csv"
            val file = File(getExternalFilesDir(null), fileName)
            writer = BufferedWriter(FileWriter(file, true))
            writer?.write("timestamp_ns,sensor_type,val_1,val_2,val_3,total_steps\n")
            writer?.write("${System.nanoTime()},TOGGLE_ON,0.0,0.0,0.0,$stepCount\n")
            SensorStateRepository.updateLoggingEnabled(true)
            Log.d(TAG, "CSV ロギング開始: ${file.absolutePath}")
        } catch (e: IOException) {
            Log.e(TAG, "ログファイル作成失敗: ${e.message}")
        }
    }

    /** CSV ロギングを停止し、ファイルを閉じる。 */
    private fun stopLogging() {
        if (!SensorStateRepository.isLoggingEnabled.value) return
        SensorStateRepository.updateLoggingEnabled(false)
        serviceScope.launch(Dispatchers.IO) {
            try {
                writer?.write("${System.nanoTime()},TOGGLE_OFF,0.0,0.0,0.0,$stepCount\n")
                writer?.flush()
                writer?.close()
            } catch (_: IOException) {}
            writer = null
        }
        Log.d(TAG, "CSV ロギング停止")
    }

    private fun writeLog(type: String, eventTimestampNs: Long, values: FloatArray, currentSteps: Int) {
        if (writer == null) return
        val csvLine = "$eventTimestampNs,$type,${values.joinToString(",")},$currentSteps\n"
        serviceScope.launch(Dispatchers.IO) {
            try {
                writer?.write(csvLine)
            } catch (e: IOException) {
                Log.e(TAG, "ログ書き込みエラー: ${e.message}")
            }
        }
    }

    // -------------------------------------------------------------------------
    // Alert dispatch (歩行検知時の警告)
    // -------------------------------------------------------------------------

    /** Repository の alertType に応じてアラートを実行する。センサーコールバック (メインスレッド) から呼ばれる想定。 */
    private fun triggerAlert() {
        when (SensorStateRepository.alertType.value) {
            AlertType.NONE -> { /* 何もしない */ }
            AlertType.TOAST -> showToastAlert()
            AlertType.FULL_SCREEN_INTENT -> showFullScreenAlert()
            AlertType.SYSTEM_ALERT_WINDOW -> showOverlayAlert()
        }
    }

    /** メインスレッドでトーストを表示する。 */
    private fun showToastAlert() {
        Handler(Looper.getMainLooper()).post {
            Toast.makeText(this@SensorTrackingService, "歩行を検知しました", Toast.LENGTH_SHORT).show()
        }
    }

    /**
     * Full-Screen Intent 付き高優先度通知を発行してアプリを前面に表示する。
     *
     * Android 10+ のバックグラウンド起動制限を回避するために、
     * setFullScreenIntent() を持つ HIGH importance 通知を使う手法。
     * 画面オフ時はロック画面上に表示され、画面オン時はヘッズアップ通知として表示される。
     */
    private fun showFullScreenAlert() {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this, ALERT_REQUEST_CODE, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
            .setContentTitle("歩行を検知しました")
            .setContentText("歩行が開始されました。タップしてアプリを確認してください。")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setFullScreenIntent(pendingIntent, true)
            .setAutoCancel(true)
            .build()
        getSystemService(NotificationManager::class.java).notify(ALERT_NOTIFICATION_ID, notification)
    }

    /**
     * SYSTEM_ALERT_WINDOW 権限を使い、全画面の警告 View を最前面に表示する。
     * 手動解除の方法は DismissMode に従う。歩行停止 (RELEASE) やサービス停止時は removeOverlay() で破棄する。
     */
    private fun showOverlayAlert() {
        if (!Settings.canDrawOverlays(this)) {
            Log.w(TAG, "SYSTEM_ALERT_WINDOW 権限がないためオーバーレイをスキップ")
            return
        }
        if (overlayView != null) return  // 既に表示中

        val wm = getSystemService(WINDOW_SERVICE) as WindowManager
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
        }

        val view = when (SensorStateRepository.dismissMode.value) {
            DismissMode.CLOSE_BUTTON -> createCloseButtonOverlay()
            DismissMode.TRIPLE_TAP_CRACK -> CrackOverlayView(this) { removeOverlay(it) }
        }

        overlayView = view
        wm.addView(view, params)
        Log.d(TAG, "オーバーレイ表示")
    }

    /** 「閉じる」ボタンでのみ解除できるオーバーレイ。背景は clickable にしてタップを消費し、背面アプリへ通さない。 */
    private fun createCloseButtonOverlay(): View {
        val density = resources.displayMetrics.density
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.argb(200, 211, 47, 47))
            isClickable = true
        }

        val message = TextView(this).apply {
            text = "🚶 歩行検知！\n\n歩きスマホは危険です"
            textSize = 24f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        }
        root.addView(
            message,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        )

        val closeButton = Button(this).apply {
            text = "閉じる"
            textSize = 20f
            setTextColor(Color.rgb(211, 47, 47))
            background = GradientDrawable().apply {
                setColor(Color.WHITE)
                cornerRadius = 28f * density
            }
            setOnClickListener { removeOverlay(root) }
        }
        root.addView(
            closeButton,
            FrameLayout.LayoutParams(
                (240 * density).toInt(),
                (56 * density).toInt(),
                Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            ).apply { bottomMargin = (96 * density).toInt() }
        )
        return root
    }

    /**
     * オーバーレイ View を WindowManager から取り外す (メインスレッドで実行)。
     * 手動解除・RELEASE・onDestroy から重複して呼ばれても安全なよう、表示中の View がある場合のみ処理する。
     * @param target 指定時は、それが現在表示中の View と一致する場合のみ破棄する
     *               (解除アニメーション中に次の警告が表示された場合に、新しい警告を誤って消さないため)。
     */
    private fun removeOverlay(target: View? = null) {
        Handler(Looper.getMainLooper()).post {
            val view = overlayView ?: return@post
            if (target != null && target !== view) return@post
            overlayView = null
            view.animate().cancel()
            try {
                (getSystemService(WINDOW_SERVICE) as WindowManager).removeView(view)
                Log.d(TAG, "オーバーレイ破棄")
            } catch (e: IllegalArgumentException) {
                Log.w(TAG, "オーバーレイ破棄失敗 (既に破棄済み): ${e.message}")
            }
        }
    }

    // -------------------------------------------------------------------------
    // AWS API
    // -------------------------------------------------------------------------

    /**
     * イベントを POST /events へ送信する。
     * location が取得できた場合のみ latitude / longitude（accuracy があればそれも）を含める。
     * RELEASE や座標なしの DETECT は従来どおりのペイロード。
     */
    private suspend fun sendEventToAWS(
        category: String,
        timestamp: Long = System.currentTimeMillis(),
        location: LocationData? = null
    ) {
        withContext(Dispatchers.IO) {
            try {
                val body = JSONObject().apply {
                    put("deviceId", BuildConfig.DEVICE_ID)
                    put("category", category)
                    put("timestamp", timestamp)
                    if (location != null) {
                        put("latitude", location.latitude)
                        put("longitude", location.longitude)
                        location.accuracy?.let { put("accuracy", it.toDouble()) }
                    }
                }.toString().toRequestBody("application/json".toMediaType())

                if (awsApiKey.isEmpty()) {
                    Log.w(TAG, "API_KEY is not set. POST /events will return 403. Run sync-env.sh and rebuild.")
                }
                val request = Request.Builder()
                    .url(awsApiUrl)
                    .post(body)
                    .header("x-api-key", awsApiKey)
                    .build()

                okHttpClient.newCall(request).execute().use { response ->
                    if (response.isSuccessful) {
                        Log.d(TAG, "AWS 送信成功: $category${if (location != null) " (位置情報あり)" else ""}")
                    } else {
                        Log.e(TAG, "AWS API エラー: ${response.code}")
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "AWS 通信例外: ${e.message}")
            }
        }
    }
}
