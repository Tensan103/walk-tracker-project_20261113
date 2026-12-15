package com.example.walkdetection_20260818

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** 比較ログ1件。source は "STEP"（既存の歩数センサー）または "AR"（Activity Recognition） */
data class ComparisonLogEntry(
    val timestampMs: Long,
    val source: String,
    val event: String,
    val detail: String = ""
)

/**
 * 歩数センサー検知と Activity Recognition Transition API の比較ログ（シャドーモード検証用）。
 * メモリ上に直近 [MAX_ENTRIES] 件を新しい順で保持する。プロセス終了で消えるため、必要なら CSV コピーで保存する。
 */
object ComparisonLogger {
    const val SOURCE_STEP = "STEP"
    const val SOURCE_AR = "AR"
    private const val MAX_ENTRIES = 200

    private val lock = Any()

    private val _entries = MutableStateFlow<List<ComparisonLogEntry>>(emptyList())
    /** 新しい順 */
    val entries: StateFlow<List<ComparisonLogEntry>> = _entries.asStateFlow()

    private val _stepStatus = MutableStateFlow("待機中")
    val stepStatus: StateFlow<String> = _stepStatus.asStateFlow()

    private val _arStatus = MutableStateFlow("未開始")
    val arStatus: StateFlow<String> = _arStatus.asStateFlow()

    fun log(
        source: String,
        event: String,
        detail: String = "",
        timestampMs: Long = System.currentTimeMillis()
    ) {
        val entry = ComparisonLogEntry(timestampMs, source, event, detail)
        synchronized(lock) {
            // AR は OS 側の検知時刻で記録するため、受信順と時刻順がずれることがある。時刻順に並べ直す
            _entries.value = (_entries.value + entry)
                .sortedByDescending { it.timestampMs }
                .take(MAX_ENTRIES)
        }
    }

    fun updateStepStatus(status: String) {
        _stepStatus.value = status
    }

    fun updateArStatus(status: String) {
        _arStatus.value = status
    }

    fun clear() {
        synchronized(lock) { _entries.value = emptyList() }
    }

    /** クリップボード用 CSV（古い順）。detail のカンマ・ダブルクォートはエスケープする */
    fun toCsvString(): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.JAPAN).apply {
            timeZone = TimeZone.getTimeZone("Asia/Tokyo")
        }
        val rows = entries.value.asReversed().joinToString("\n") { e ->
            listOf(
                e.timestampMs.toString(),
                formatter.format(Date(e.timestampMs)),
                e.source,
                e.event,
                e.detail
            ).joinToString(",") { csvEscape(it) }
        }
        return "timestamp,time_jst,source,event,detail\n$rows"
    }

    private fun csvEscape(value: String): String =
        if (value.any { it == ',' || it == '"' || it == '\n' }) {
            "\"" + value.replace("\"", "\"\"") + "\""
        } else {
            value
        }
}
