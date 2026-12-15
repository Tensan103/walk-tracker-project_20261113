package com.example.walkdetection_20260818

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

private val STEP_COLOR = Color(0xFF1976D2)
private val AR_COLOR = Color(0xFF00897B)

/** 歩数センサー（STEP）と Activity Recognition（AR）の比較ログ画面 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ComparisonLogScreen(onNavigateBack: () -> Unit) {
    val context = LocalContext.current
    val entries by ComparisonLogger.entries.collectAsState()
    val stepStatus by ComparisonLogger.stepStatus.collectAsState()
    val arStatus by ComparisonLogger.arStatus.collectAsState()

    val timeFormatter = SimpleDateFormat("MM/dd HH:mm:ss.SSS", Locale.JAPAN).apply {
        timeZone = TimeZone.getTimeZone("Asia/Tokyo")
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("比較ログ（歩数計 / AR）") },
                navigationIcon = {
                    TextButton(onClick = onNavigateBack) { Text("戻る") }
                }
            )
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // ── 2系統の現在ステータス ──
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                StatusCard("歩数計", stepStatus, STEP_COLOR, Modifier.weight(1f))
                StatusCard("AR", arStatus, AR_COLOR, Modifier.weight(1f))
            }

            // ── 操作ボタン ──
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(
                    onClick = { copyCsv(context) },
                    enabled = entries.isNotEmpty(),
                    modifier = Modifier.weight(1f)
                ) { Text("CSVコピー") }
                OutlinedButton(
                    onClick = { ComparisonLogger.clear() },
                    enabled = entries.isNotEmpty(),
                    modifier = Modifier.weight(1f)
                ) { Text("クリア") }
            }

            Text(
                text = "${entries.size}件（最大200件・新しい順。アプリ終了で消えます）",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            HorizontalDivider()

            // ── ログ一覧 ──
            if (entries.isEmpty()) {
                Text(
                    text = "まだログがありません。設定で比較検証をONにし、監視中に歩いてください。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            } else {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(entries) { entry ->
                        LogRow(entry, timeFormatter.format(Date(entry.timestampMs)))
                    }
                }
            }
        }
    }
}

@Composable
private fun StatusCard(title: String, status: String, color: Color, modifier: Modifier = Modifier) {
    Card(modifier = modifier) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(title, style = MaterialTheme.typography.labelMedium, color = color)
            Text(status, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun LogRow(entry: ComparisonLogEntry, time: String) {
    val badgeColor = if (entry.source == ComparisonLogger.SOURCE_STEP) STEP_COLOR else AR_COLOR
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = entry.source,
            color = Color.White,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            modifier = Modifier
                .background(badgeColor, RoundedCornerShape(4.dp))
                .padding(horizontal = 6.dp, vertical = 2.dp)
        )
        Spacer(Modifier.width(8.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(entry.event, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            if (entry.detail.isNotEmpty()) {
                Text(
                    entry.detail,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        Text(time, style = MaterialTheme.typography.bodySmall)
    }
}

private fun copyCsv(context: Context) {
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    clipboard?.setPrimaryClip(ClipData.newPlainText("comparison_log.csv", ComparisonLogger.toCsvString()))
    Toast.makeText(context, "比較ログをCSV形式でコピーしました", Toast.LENGTH_SHORT).show()
}
