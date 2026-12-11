package com.lulupet.android

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

/**
 * App 的界面：平时显示 App 里的完整网页版（Engine.appView）；悬浮窗开着时，网页的面板窗口（Engine.panelView，
 * 悬浮的噜噜用 window.open 开出来的）盖在上面。返回键：有面板就关面板，然后退到后台（不结束，前台服务撑着连接）。
 */
class MainActivity : Activity() {
    private lateinit var container: FrameLayout
    private var notifCallback: (() -> Unit)? = null
    private var backCallback: OnBackInvokedCallback? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        current = this
        Engine.init(this)
        DevConfig.take(this, intent)
        container = FrameLayout(this)
        setContentView(container)
        fitInsets()
        Engine.onPanelChanged = { reattach() }
        reattach()
        LuluService.send(this, ServiceActions.START)
        if (Build.VERSION.SDK_INT >= 33) {
            val cb = OnBackInvokedCallback { goBack() }
            backCallback = cb
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb)
        }
        if (!prefs().getBoolean("askedNotifications", false)) requestNotifications {}
        handle(intent, fresh = true)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        DevConfig.take(this, intent)
        handle(intent, fresh = true)
    }

    override fun onRestart() {
        super.onRestart()
        // 从桌面 / 最近任务回来：悬浮窗开着就直接给面板
        if (PetOverlay.isShowing() && Engine.panelView == null) Engine.openPanel("compose")
    }

    override fun onResume() {
        super.onResume()
        current = this
        // 从「显示在其他应用上层」设置页回来：有权限了就开
        if (PetOverlay.wanted(this) && PetOverlay.canDraw(this) && !PetOverlay.isShowing() && Engine.configured) {
            PetOverlay.setWanted(this, true)
            overlayStarted()
        }
        KeepAlive.afterBatteryScreen()
        Engine.overlayChanged()
    }

    override fun onDestroy() {
        if (current === this) current = null
        if (Engine.onPanelChanged != null) Engine.onPanelChanged = null
        // 网页不跟着 Activity 死：从界面上拿下来，换回 Application 的 context
        for (i in 0 until container.childCount) (container.getChildAt(i) as? WebView)?.let { (it.context as? MutableContextWrapper)?.baseContext = applicationContext }
        container.removeAllViews()
        if (Build.VERSION.SDK_INT >= 33) backCallback?.let { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
        super.onDestroy()
    }

    /**
     * Android 15 起 App 一律画到状态栏 / 导航栏下面（edge-to-edge），键盘也不再自动把内容顶上去：自己按系统栏和键盘
     * 留出边距（Android 11+ 统一这么做；更老的系统照旧由窗口自己让开）。
     */
    private fun fitInsets() {
        if (Build.VERSION.SDK_INT < 30) return
        window.setDecorFitsSystemWindows(false)
        container.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            val ime = insets.getInsets(WindowInsets.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsets.CONSUMED
        }
    }

    /** 把网页挂到界面上：App 的网页在下，面板（有的话）在上。 */
    fun reattach() {
        if (isDestroyed) return
        val app = Engine.appWebView(this)
        val panel = Engine.panelView
        val want = listOfNotNull(app, panel)
        if ((0 until container.childCount).map { container.getChildAt(it) } == want) { PetOverlay.setSuppressed(panel != null && !isStopped); return }
        container.removeAllViews()
        for (v in want) {
            (v.parent as? ViewGroup)?.removeView(v)
            (v.context as? MutableContextWrapper)?.baseContext = this
            container.addView(v, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        panel?.requestFocus()
        PetOverlay.setSuppressed(panel != null && !isStopped)
    }

    private var isStopped = true
    override fun onStart() {
        super.onStart()
        isStopped = false
        PetOverlay.setSuppressed(Engine.panelView != null)
    }

    override fun onStop() {
        isStopped = true
        PetOverlay.setSuppressed(false)
        super.onStop()
    }

    private fun handle(i: Intent?, fresh: Boolean) {
        i ?: return
        val action = i.getStringExtra(EXTRA_NOTIF_ACTION)
        if (action != null) {
            val route = i.getStringExtra(EXTRA_NOTIF_ROUTE) ?: ""
            i.removeExtra(EXTRA_NOTIF_ACTION)
            Engine.notificationAction(action, route)
            // 悬浮窗开着时网页自己会为「TA 的消息」开传话面板（app.js handleAction）；其他通知也给个面板
            if (PetOverlay.isShowing() && Engine.panelView == null && i.getStringExtra(EXTRA_NOTIF_KIND) != "message") {
                Engine.main.postDelayed({ if (Engine.panelView == null) Engine.openPanel("compose") }, 300)
            }
            if (PetOverlay.isCollapsed()) PetOverlay.expand(this)
            return
        }
        if (i.getBooleanExtra(EXTRA_SHOW_PANEL, false)) { i.removeExtra(EXTRA_SHOW_PANEL); reattach(); return }
        if (fresh && PetOverlay.isShowing() && Engine.panelView == null) Engine.openPanel("compose")
    }

    private fun goBack() {
        if (Engine.panelView != null) {
            moveTaskToBack(true)
            Engine.closePanel()
            return
        }
        moveTaskToBack(true)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() { goBack() }

    // ---- 权限 ----

    private fun prefs() = getSharedPreferences("lulu", Context.MODE_PRIVATE)

    fun requestNotifications(done: () -> Unit) {
        prefs().edit().putBoolean("askedNotifications", true).apply()
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            if (!Notifier.allowed(this)) openNotificationSettings()
            done(); return
        }
        notifCallback = done
        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIF)
    }

    private fun openNotificationSettings() {
        startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName))
    }

    @Deprecated("Deprecated in Java")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_NOTIF) { notifCallback?.invoke(); notifCallback = null; LuluService.send(this, ServiceActions.REFRESH) }
    }

    /** 第一次配好（配对 / 一个人用）以后问一次要不要悬浮；以前要过而且有权限就直接开。 */
    fun maybeOfferOverlay() {
        if (!Engine.configured || isFinishing) return
        if (PetOverlay.wanted(this)) {
            if (PetOverlay.canDraw(this) && !PetOverlay.isShowing()) LuluService.send(this, ServiceActions.OVERLAY_ON)
            // 从 v1 升级上来、早就开着悬浮窗的人：打开 App 时问一次电池白名单
            if (LuluApp.resumed === this) KeepAlive.maybePrompt(this) {}
            return
        }
        if (prefs().getBoolean("offeredOverlay", false)) return
        prefs().edit().putBoolean("offeredOverlay", true).apply()
        AlertDialog.Builder(this)
            .setTitle("让噜噜浮在屏幕上？")
            .setMessage("开了以后，噜噜会站在屏幕边上，用别的 App 时也在：TA 的消息、串门、喝水提醒都在它身上。\n\n" +
                "双击噜噜打开面板，长按是菜单，拖到底部「收起」可以先藏起来。以后也可以在 设置 → Android 里开关。")
            .setPositiveButton("好呀") { _, _ -> PetOverlay.request(this, true) }
            .setNegativeButton("先不用") { _, _ -> KeepAlive.maybePrompt(this) {} }
            .setOnCancelListener { KeepAlive.maybePrompt(this) {} }
            .show()
    }

    /** 悬浮窗刚打开：告诉一声，App 退到后台让人看到桌面上的噜噜。 */
    fun overlayStarted() {
        Toast.makeText(this, "噜噜跑到屏幕上了 · 双击它打开面板", Toast.LENGTH_LONG).show()
        // 第一次：先问一句电池白名单（只问一次），问完再退到后台让人看到桌面上的噜噜
        Engine.main.postDelayed({
            if (isFinishing) return@postDelayed
            KeepAlive.maybePrompt(this) {
                Engine.main.postDelayed({ if (!isFinishing && Engine.panelView == null && PetOverlay.isShowing()) moveTaskToBack(true) }, 400)
            }
        }, 700)
    }

    companion object {
        const val EXTRA_SHOW_PANEL = "showPanel"
        const val EXTRA_NOTIF_ACTION = "notifAction"
        const val EXTRA_NOTIF_ROUTE = "notifRoute"
        const val EXTRA_NOTIF_KIND = "notifKind"
        private const val REQ_NOTIF = 7
        @Volatile var current: MainActivity? = null
            private set
    }
}
