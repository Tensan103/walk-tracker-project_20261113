package com.example.walkdetection_20260818

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.view.MotionEvent
import android.view.View
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.random.Random

/**
 * 3回タップで解除するオーバーレイ警告。
 * タップごとにタップ位置を起点としたひび割れが進行し、3回目で拡大＋フェードアウトして [onDismissed] を呼ぶ。
 * WindowManager 上で軽量に動かすため Compose ではなく素の View + Canvas で描画する。
 */
class CrackOverlayView(
    context: Context,
    private val onDismissed: (View) -> Unit
) : View(context) {

    private val density = resources.displayMetrics.density
    private val random = Random(System.nanoTime())

    private val crackLines = mutableListOf<List<PointF>>()
    private var tapCount = 0
    private var acceptingTaps = true

    private var lastTouchX = Float.NaN
    private var lastTouchY = Float.NaN

    private val crackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.WHITE
        strokeWidth = 2.5f * density
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
    }
    private val crackShadowPaint = Paint(crackPaint).apply {
        color = Color.argb(140, 0, 0, 0)
        strokeWidth = 5f * density
    }
    private val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textAlign = Paint.Align.CENTER
        textSize = 30f * density
        isFakeBoldText = true
    }
    private val bodyPaint = Paint(titlePaint).apply {
        textSize = 18f * density
        isFakeBoldText = false
    }
    private val guidePaint = Paint(titlePaint).apply {
        textSize = 20f * density
    }

    init {
        setBackgroundColor(Color.argb(200, 211, 47, 47))
        isClickable = true
        contentDescription = "歩行検知警告。3回タップで解除します"
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        // 全タッチを消費し、背面アプリへの操作を遮断する
        if (event.actionMasked == MotionEvent.ACTION_UP) {
            lastTouchX = event.x
            lastTouchY = event.y
            performClick()
        }
        return true
    }

    override fun performClick(): Boolean {
        super.performClick()
        // アクセシビリティ経由のクリックはタップ座標がないため画面中央を起点にする
        val x = if (lastTouchX.isNaN()) width / 2f else lastTouchX
        val y = if (lastTouchY.isNaN()) height / 2f else lastTouchY
        lastTouchX = Float.NaN
        lastTouchY = Float.NaN
        registerTap(x, y)
        return true
    }

    private fun registerTap(x: Float, y: Float) {
        if (!acceptingTaps) return
        tapCount++
        when (tapCount) {
            1 -> addCrackBurst(x, y, rayCount = 6)
            2 -> {
                addBranches()
                addCrackBurst(x, y, rayCount = 4)
            }
            else -> {
                acceptingTaps = false
                addBranches()
                shatter()
            }
        }
        invalidate()
    }

    private fun shatter() {
        animate()
            .scaleX(1.15f)
            .scaleY(1.15f)
            .alpha(0f)
            .setDuration(250L)
            .withEndAction { onDismissed(this) }
            .start()
    }

    private fun addCrackBurst(originX: Float, originY: Float, rayCount: Int) {
        val maxDim = max(width, height).toFloat()
        val baseAngle = random.nextFloat() * 2f * PI.toFloat()
        val step = 2f * PI.toFloat() / rayCount
        repeat(rayCount) { i ->
            val angle = baseAngle + i * step + randomRange(-0.3f, 0.3f)
            val length = maxDim * randomRange(0.25f, 0.55f)
            crackLines += createJaggedRay(PointF(originX, originY), angle, length)
        }
    }

    private fun addBranches() {
        val maxDim = max(width, height).toFloat()
        val snapshot = crackLines.toList()
        snapshot.forEach { line ->
            if (line.size < 3) return@forEach
            repeat(random.nextInt(1, 3)) {
                val index = random.nextInt(1, line.size - 1)
                val from = line[index - 1]
                val at = line[index]
                val parentAngle = atan2(at.y - from.y, at.x - from.x)
                val sign = if (random.nextBoolean()) 1f else -1f
                val angle = parentAngle + sign * randomRange(0.5f, 1.0f)
                val length = maxDim * randomRange(0.08f, 0.22f)
                crackLines += createJaggedRay(PointF(at.x, at.y), angle, length)
            }
        }
    }

    private fun createJaggedRay(origin: PointF, angle: Float, length: Float): List<PointF> {
        val segments = 6
        val segmentLength = length / segments
        val points = mutableListOf(origin)
        var current = origin
        var currentAngle = angle
        repeat(segments) {
            currentAngle += randomRange(-0.35f, 0.35f)
            val next = PointF(
                current.x + cos(currentAngle) * segmentLength,
                current.y + sin(currentAngle) * segmentLength
            )
            points += next
            current = next
        }
        return points
    }

    private fun randomRange(from: Float, until: Float): Float = from + random.nextFloat() * (until - from)

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val cx = width / 2f
        val cy = height / 2f

        canvas.drawText("🚶 歩行検知！", cx, cy - 48f * density, titlePaint)
        canvas.drawText("歩きスマホは危険です", cx, cy, bodyPaint)
        val guide = when (tapCount) {
            0 -> "3回タップで解除"
            1 -> "あと2回タップで解除"
            2 -> "あと1回タップで解除"
            else -> ""
        }
        canvas.drawText(guide, cx, cy + 64f * density, guidePaint)

        crackLines.forEach { line ->
            val path = Path().apply {
                moveTo(line[0].x, line[0].y)
                for (i in 1 until line.size) lineTo(line[i].x, line[i].y)
            }
            canvas.drawPath(path, crackShadowPaint)
            canvas.drawPath(path, crackPaint)
        }
    }
}
