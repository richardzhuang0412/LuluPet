package com.lulupet.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

/**
 * window.LuluAndroid（android/renderer/android-early.js 把它包成 window.luluDesktop）。只加在我们自己的源上的
 * WebView 里（app / pet）；方法在 JavaBridge 线程上跑，碰界面的都 post 到主线程。
 */
class Bridge(private val role: String) {
    private val app get() = LuluApp.instance
    private val view get() = if (role == "pet") Engine.petView else Engine.appView

    @JavascriptInterface
    fun info(): String {
        val o = JSONObject()
            .put("role", role)
            .put("version", BuildConfig.VERSION_NAME)
            .put("petHidden", role == "pet" && Engine.petHidden)
        if (BuildConfig.DEBUG) DevConfig.relay(app)?.let { o.put("devRelay", it) }
        if (role == "pet") {
            o.put("screen", PetOverlay.screenJson(app))
            o.put("bounds", PetOverlay.boundsJson())
        }
        return o.toString()
    }

    @JavascriptInterface
    fun status(): String = JSONObject()
        .put("overlayPermission", PetOverlay.canDraw(app))
        .put("overlayOn", PetOverlay.isShowing())
        .put("notifications", Notifier.allowed(app))
        .put("autostart", KeepAlive.autostart(app))
        .put("batteryExempt", KeepAlive.batteryExempt(app))
        .put("oemBrand", KeepAlive.brand.label)
        .put("oemSteps", OemGuide.steps(KeepAlive.brand) ?: JSONObject.NULL)
        .put("updateLatest", UpdateCheck.latest(app) ?: JSONObject.NULL)
        .toString()

    // ---- 一直在线：开机自启、电池白名单、各家手机的后台设置 ----
    @JavascriptInterface
    fun setAutostart(on: Boolean) { KeepAlive.setAutostart(app, on); Engine.overlayChanged() }

    @JavascriptInterface
    fun requestBatteryExemption() { Engine.main.post { KeepAlive.requestBatteryExemption(MainActivity.current ?: app) } }

    @JavascriptInterface
    fun openOemSettings() { Engine.main.post { KeepAlive.openOemSettings(MainActivity.current ?: app) } }

    /** 「有新版本 · 去下载」：浏览器打开最新 release 的 LuluPet-Android.apk（固定地址）。 */
    @JavascriptInterface
    fun openUpdate() { Engine.main.post { UpdateCheck.openDownload() } }

    // ---- 通知 ----
    @JavascriptInterface
    fun notify(json: String) { Notifier.show(app, JSONObject(json)) }

    @JavascriptInterface
    fun closeNotification(tag: String) { Notifier.close(app, tag) }

    @JavascriptInterface
    fun notificationPermission(): String = Notifier.permissionState(app)

    @JavascriptInterface
    fun requestNotificationPermission(id: String) {
        Engine.main.post {
            val a = MainActivity.current
            if (a == null) { Engine.resolve(view, id, JSONObject.quote(Notifier.permissionState(app))); return@post }
            a.requestNotifications { Engine.resolve(view, id, JSONObject.quote(Notifier.permissionState(app))); Engine.overlayChanged() }
        }
    }

    // ---- 系统 ----
    @JavascriptInterface
    fun openExternal(url: String) { Engine.main.post { Engine.openExternal(url) } }

    @JavascriptInterface
    fun openAppSettings() {
        Engine.main.post {
            app.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${app.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    @JavascriptInterface
    fun copyText(text: String): Boolean {
        if (text.length > 10_000) return false
        Engine.main.post {
            app.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("噜噜", text))
        }
        return true
    }

    @JavascriptInterface
    fun setConfigured(on: Boolean) {
        Engine.configured = on
        KeepAlive.setConfigured(app, on)
        Engine.main.post { MainActivity.current?.maybeOfferOverlay() }
    }

    // ---- 菜单（windows/renderer/desktop-menu.js 在桌宠模式下调用 luluDesktop.popupMenu） ----
    @JavascriptInterface
    fun popupMenu(itemsJson: String, x: Int, y: Int, id: String) {
        val items = try { JSONArray(itemsJson) } catch (_: Exception) { JSONArray() }
        Engine.main.post {
            val v = view
            if (v == null) { Engine.resolve(null, id, "null"); return@post }
            PetMenu.show(v, items, x, y, extras = role == "pet") { picked ->
                Engine.resolve(v, id, if (picked == null) "null" else JSONObject.quote(picked))
            }
        }
    }

    // ---- 悬浮窗 ----
    @JavascriptInterface
    fun setOverlay(on: Boolean) { Engine.main.post { PetOverlay.request(app, on) } }

    @JavascriptInterface
    fun openPanel(tab: String) { Engine.main.post { Engine.openPanel(tab) } }

    @JavascriptInterface
    fun setBounds(x: Int, y: Int, w: Int, h: Int) {
        if (role != "pet") return
        Engine.main.post { PetOverlay.setBounds(x, y, w, h) }
    }

    /** 悬浮窗只留这一块能点（dp，相对网页左上角）；-1 = 整个窗口。 */
    @JavascriptInterface
    fun setHitBox(l: Int, t: Int, r: Int, b: Int) {
        if (role != "pet") return
        Engine.main.post { PetOverlay.setHitBox(if (l < 0 || r <= l || b <= t) null else intArrayOf(l, t, r, b)) }
    }

    @JavascriptInterface
    fun dragZone(show: Boolean, hot: Boolean) {
        if (role != "pet") return
        Engine.main.post { PetOverlay.dragZone(app, show, hot) }
    }

    @JavascriptInterface
    fun collapse() {
        if (role != "pet") return
        Engine.main.post { PetOverlay.collapse(app) }
    }
}
