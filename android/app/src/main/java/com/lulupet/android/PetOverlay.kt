package com.lulupet.android

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * 悬浮窗（「显示在其他应用上层」，TYPE_APPLICATION_OVERLAY）：里面是 Engine.petWebView()，透明背景。
 * 大小和位置都由网页定（petmode.js 的 resizeTo / moveTo → android-early.js → Bridge.setBounds，单位 dp）。
 * 收起 = 窗口拿掉（网页还活着、连接还在，document.hidden = true，所以 TA 的消息改弹通知），通知栏「放出来」再挂回去。
 * 用户的选择（要不要悬浮）记在 SharedPreferences "lulu"/overlayWanted。
 */
@SuppressLint("StaticFieldLeak")
object PetOverlay {
    private var wm: WindowManager? = null
    private var host: FrameLayout? = null
    private var params: WindowManager.LayoutParams? = null
    private var zone: TextView? = null
    private var zoneParams: WindowManager.LayoutParams? = null
    private var collapsed = false
    private var density = 1f
    /** dp：网页记的位置（悬浮窗不在的时候也保留，下次挂回去用）。 */
    private var bounds = intArrayOf(0, 0, 165, 188)

    private fun prefs(c: Context) = c.getSharedPreferences("lulu", Context.MODE_PRIVATE)

    fun canDraw(c: Context): Boolean = Settings.canDrawOverlays(c)
    fun wanted(c: Context): Boolean = prefs(c).getBoolean("overlayWanted", false)
    fun isShowing(): Boolean = host != null
    fun isCollapsed(): Boolean = host != null && collapsed

    fun setWanted(c: Context, on: Boolean) {
        prefs(c).edit().putBoolean("overlayWanted", on).apply()
        if (on) KeepAlive.overlayEnabled(c)
        if (on) LuluService.send(c, ServiceActions.OVERLAY_ON) else LuluService.send(c, ServiceActions.OVERLAY_OFF)
    }

    /** 设置页 / 菜单里的开关。没权限时先说清楚为什么，再带去系统设置（回来后 MainActivity.onResume 接着开）。 */
    fun request(c: Context, on: Boolean) {
        if (!on) { setWanted(c, false); return }
        if (canDraw(c)) { setWanted(c, true); MainActivity.current?.overlayStarted(); return }
        val a = MainActivity.current ?: return
        AlertDialog.Builder(a)
            .setTitle("让噜噜浮在其他应用上")
            .setMessage("噜噜会在屏幕边上站一只小小的宠物，用别的 App 时也看得到 TA 的消息、串门和提醒。\n\n" +
                "需要在系统设置里给「噜噜桌宠」打开「显示在其他应用上层」。噜噜只画自己，不会读屏幕上的内容。\n\n" +
                "不想要了：长按噜噜 →「收回到 App 里」，或者在 设置 → Android 里关掉。")
            .setPositiveButton("去打开") { _, _ ->
                prefs(c).edit().putBoolean("overlayWanted", true).apply()
                KeepAlive.overlayEnabled(c)
                a.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${c.packageName}")))
            }
            .setNegativeButton("先不用", null)
            .show()
    }

    // ---- 挂上 / 拿掉（LuluService 调用） ----

    @SuppressLint("ClickableViewAccessibility")
    fun show(c: Context) {
        if (host != null || !canDraw(c)) return
        val app = c.applicationContext
        val w = app.getSystemService(WindowManager::class.java)
        wm = w
        density = app.resources.displayMetrics.density
        loadBounds(app)
        val web = Engine.petWebView()
        (web.parent as? ViewGroup)?.removeView(web)
        val frame = FrameLayout(app)
        frame.addView(web, FrameLayout.LayoutParams(px(bounds[2]), px(bounds[3])))
        frame.clipChildren = true
        hit = null
        val p = WindowManager.LayoutParams(
            px(bounds[2]), px(bounds[3]),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = px(bounds[0]); y = px(bounds[1])
            title = "噜噜"
            if (Build.VERSION.SDK_INT >= 31) alpha = 1f
        }
        params = p
        host = frame
        collapsed = false
        w.addView(frame, p)
        Engine.setPetHidden(false)
        Engine.overlayChanged()
    }

    /** 悬浮窗拿掉，网页也关掉（连接交回 App 里的网页）。 */
    fun hide() {
        dragZone(null, false, false)
        val h = host ?: return
        host = null
        try { wm?.removeView(h) } catch (_: Exception) {}
        collapsed = false
        Engine.destroyPet()
        Engine.overlayChanged()
    }

    /** 只把 WebView 从窗口上拿下来（渲染进程重建时用）。 */
    fun detach() {
        val h = host ?: return
        host = null
        try { wm?.removeView(h) } catch (_: Exception) {}
    }

    /**
     * App 里的面板盖在前面时，悬浮的噜噜先躲开（不挡键盘和按钮），面板一走就回来。网页那边照旧当作「看得见」
     * （forceVisible）：人就在面板里，TA 的消息不用再弹系统通知。
     */
    private var suppressed = false
    fun setSuppressed(on: Boolean) {
        if (suppressed == on) return
        suppressed = on
        val h = host ?: return
        if (!collapsed) h.visibility = if (on) View.INVISIBLE else View.VISIBLE
        Engine.emit(Engine.petView, "forceVisible", on.toString())
    }

    fun collapse(c: Context) {
        val h = host ?: return
        if (collapsed) return
        collapsed = true
        h.visibility = View.GONE
        params?.let { it.flags = it.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE; wm?.updateViewLayout(h, it) }
        Engine.setPetHidden(true)
        LuluService.send(c, ServiceActions.REFRESH)
        Toast.makeText(c.applicationContext, "噜噜收起来了 · 通知栏里点「放出来」", Toast.LENGTH_SHORT).show()
    }

    fun expand(c: Context) {
        val h = host ?: return
        if (!collapsed) return
        collapsed = false
        params?.let { it.flags = it.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv(); wm?.updateViewLayout(h, it) }
        h.visibility = if (suppressed) View.INVISIBLE else View.VISIBLE
        Engine.setPetHidden(false)
        LuluService.send(c, ServiceActions.REFRESH)
    }

    // ---- 网页挪窗口 ----

    fun setBounds(x: Int, y: Int, w: Int, h: Int) {
        bounds = intArrayOf(x, y, w.coerceIn(40, 600), h.coerceIn(40, 1200))
        applyLayout()
        saveBounds()
    }

    /**
     * 只挡宠物：窗口收紧到网页报来的那一块（宠物 + 正在显示的气泡，dp，相对网页左上角；null = 整页），
     * 网页本身还是整页大小，往回挪 (-l, -t)，看起来不动。透明的地方就不再挡别的 App。
     */
    private var hit: IntArray? = null
    fun setHitBox(box: IntArray?) {
        hit = box?.let { b -> intArrayOf(b[0].coerceAtLeast(0), b[1].coerceAtLeast(0), b[2].coerceAtMost(bounds[2]), b[3].coerceAtMost(bounds[3])) }
            ?.takeIf { it[2] > it[0] && it[3] > it[1] }
        applyLayout()
    }

    private fun applyLayout() {
        val p = params ?: return
        val h = host ?: return
        val b = hit ?: intArrayOf(0, 0, bounds[2], bounds[3])
        p.x = px(bounds[0] + b[0]); p.y = px(bounds[1] + b[1])
        p.width = px(b[2] - b[0]); p.height = px(b[3] - b[1])
        val web = h.getChildAt(0)
        if (web != null) {
            val lp = web.layoutParams as FrameLayout.LayoutParams
            if (lp.width != px(bounds[2]) || lp.height != px(bounds[3])) {
                lp.width = px(bounds[2]); lp.height = px(bounds[3])
                web.layoutParams = lp
            }
            web.translationX = -px(b[0]).toFloat()
            web.translationY = -px(b[1]).toFloat()
        }
        try { wm?.updateViewLayout(h, p) } catch (_: Exception) {}
    }

    /** 拖着的时候屏幕底部出现「收起」，宠物拖到上面时变亮。 */
    fun dragZone(c: Context?, show: Boolean, hot: Boolean) {
        val w = wm ?: return
        if (!show) {
            zone?.let { try { w.removeView(it) } catch (_: Exception) {} }
            zone = null
            return
        }
        val ctx = c?.applicationContext ?: return
        val z = zone ?: TextView(ctx).also { t ->
            t.text = "收起"
            t.textSize = 15f
            t.gravity = Gravity.CENTER
            t.setTextColor(0xFFFFFFFF.toInt())
            val size = px(84)
            val lp = WindowManager.LayoutParams(size, size, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                PixelFormat.TRANSLUCENT).apply {
                gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
                y = px(28)
            }
            zoneParams = lp
            w.addView(t, lp)
            zone = t
        }
        z.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(if (hot) 0xE6F08A24.toInt() else 0x99333333.toInt())
            setStroke(px(2), 0xCCFFFFFF.toInt())
        }
        z.scaleX = if (hot) 1.15f else 1f
        z.scaleY = z.scaleX
    }

    // ---- 屏幕信息（给 android-early.js） ----

    fun screenJson(c: Context): JSONObject {
        val m = c.resources.displayMetrics
        val d = m.density
        val res = c.resources
        fun dim(name: String): Int {
            val id = res.getIdentifier(name, "dimen", "android")
            return if (id > 0) (res.getDimensionPixelSize(id) / d).roundToInt() else 0
        }
        return JSONObject().put("width", (m.widthPixels / d).roundToInt()).put("height", (m.heightPixels / d).roundToInt())
            .put("top", dim("status_bar_height")).put("bottom", dim("navigation_bar_height"))
    }

    fun boundsJson(): JSONObject = JSONObject().put("x", bounds[0]).put("y", bounds[1]).put("w", bounds[2]).put("h", bounds[3])

    private fun px(dp: Int): Int = (dp * density).roundToInt()

    private fun loadBounds(c: Context) {
        val s = prefs(c).getString("overlayBounds", null)?.split(",")?.mapNotNull { it.toIntOrNull() }
        if (s != null && s.size == 4) { bounds = s.toIntArray(); return }
        // 第一次：右下角，导航栏上面一点
        val scr = screenJson(c)
        bounds = intArrayOf(scr.getInt("width") - 165 - 4, scr.getInt("height") - 188 - scr.getInt("bottom") - 96, 165, 188)
    }

    private fun saveBounds() {
        LuluApp.instance.getSharedPreferences("lulu", Context.MODE_PRIVATE).edit()
            .putString("overlayBounds", bounds.joinToString(",")).apply()
    }
}
