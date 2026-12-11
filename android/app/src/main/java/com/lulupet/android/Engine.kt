package com.lulupet.android

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.util.Log
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * 进程里的网页：最多三个 WebView，都是同一个源（WebAssets.ORIGIN），所以共用 localStorage / IndexedDB / Web Locks。
 *   · app   — App 里的完整网页版（MainActivity 显示它；Activity 关掉了它也还活着，前台服务撑着进程）。
 *   · pet   — 悬浮窗里的那一只（?window=pet，网页版的「桌宠小窗」：它开着时拿着连接，app 停在 parked 页）。
 *   · panel — pet 双击 / 打开 App / 点通知时，网页用 window.open 开的面板窗口（MainActivity 显示它）。
 * 谁拿着连接由网页版自己的锁决定（web/js/ui/petpopup.js），这里不另外管。
 */
@SuppressLint("StaticFieldLeak")
object Engine {
    private const val TAG = "LuluEngine"
    val main = Handler(Looper.getMainLooper())
    private lateinit var app: Context
    lateinit var assets: WebAssets
        private set

    var appView: WebView? = null
        private set
    var petView: WebView? = null
        private set
    var panelView: WebView? = null
        private set

    /** 悬浮窗收起来了（网页里 document.hidden = true，改弹系统通知）。 */
    var petHidden = false
        private set
    /** App 里的网页已经有配对 / 一个人用的设置（android-early.js 报上来）。 */
    var configured = false

    /** MainActivity 要显示 / 收走面板时调用。 */
    var onPanelChanged: (() -> Unit)? = null

    fun init(context: Context) {
        if (::app.isInitialized) return
        app = context.applicationContext
        assets = WebAssets(app)
        // Service Worker 的请求也从 APK 里出（sw.js 是空的，见 WebAssets）
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) {
            ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(object : ServiceWorkerClientCompat() {
                override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
                    assets.loader.shouldInterceptRequest(request.url)
            })
        }
    }

    // ---- 创建 ----------------------------------------------------------------------------------------------------

    /** App 里的网页（第一次调用时创建并加载）。context = 要显示它的 Activity。 */
    fun appWebView(context: Context): WebView {
        val v = appView ?: create("app").also { appView = it; it.loadUrl(WebAssets.APP_URL) }
        (v.context as MutableContextWrapper).baseContext = context
        v.onResume()   // 后台开出来的（ensureBackground）是「看不见」的，挂到界面上就恢复
        return v
    }

    /** 开机 / 服务被系统重新拉起来、又不悬浮时：App 的网页在后台先跑起来（不挂在界面上），连接和通知照常。 */
    fun ensureBackground() {
        if (appView != null || petView != null) return
        // 没挂在任何窗口上的 WebView 默认算「看得见」，网页就不会弹系统通知：onPause 让 document.hidden = true
        // （只停动画这类东西，不停 JS 定时器和 WebSocket）
        appView = create("app").also { it.onPause(); it.loadUrl(WebAssets.APP_URL) }
    }

    /** 悬浮窗里的网页（PetOverlay 调用）。 */
    fun petWebView(): WebView {
        val v = petView ?: create("pet").also { petView = it; it.loadUrl(WebAssets.PET_URL) }
        return v
    }

    fun destroyPet() {
        val v = petView ?: return
        petView = null
        closePanel()
        (v.parent as? ViewGroup)?.removeView(v)
        v.destroy()   // 网页版的锁随之释放：App 里停着的页面自己接上（petpopup.js whenPetGone）
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    private fun create(role: String): WebView {
        val v = WebView(MutableContextWrapper(app))
        v.setBackgroundColor(if (role == "pet") Color.TRANSPARENT else Color.parseColor("#FBEEE0"))
        v.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(role == "pet")
            javaScriptCanOpenWindowsAutomatically = role == "pet"
            cacheMode = WebSettings.LOAD_NO_CACHE
            textZoom = 100
            setSupportZoom(false)
        }
        // 连接要在后台也活着：渲染进程不因为「看不见」降级
        v.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        if (role != "panel") v.addJavascriptInterface(Bridge(role), "LuluAndroid")
        if (role == "pet") {   // 长按由 android-early.js 自己认（菜单），系统的长按（选字、震动）不要
            v.setOnLongClickListener { true }
            v.isLongClickable = false
            v.isHapticFeedbackEnabled = false
        }
        v.webViewClient = Client(role)
        v.webChromeClient = Chrome(role)
        return v
    }

    private class Client(val role: String) : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            assets.loader.shouldInterceptRequest(request.url)

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            if (WebAssets.isOurs(url.toString())) return false
            openExternal(url.toString())
            return true
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.w(TAG, "renderer gone ($role), crashed=${detail.didCrash()}")
            // 三个 WebView 共用一个渲染进程：全部重建
            main.post { recoverAll() }
            return true
        }
    }

    private class Chrome(val role: String) : WebChromeClient() {
        override fun onConsoleMessage(m: ConsoleMessage): Boolean {
            Log.println(if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.ERROR else Log.INFO, "LuluWeb",
                "[$role] ${m.message()} (${m.sourceId()?.substringAfterLast('/')}:${m.lineNumber()})")
            return true
        }

        override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
            val a = LuluApp.resumed ?: run { result.cancel(); return true }
            AlertDialog.Builder(a).setMessage(message).setPositiveButton("好") { _, _ -> result.confirm() }
                .setOnCancelListener { result.cancel() }.show()
            return true
        }

        override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
            val a = LuluApp.resumed ?: run { result.cancel(); return true }
            AlertDialog.Builder(a).setMessage(message)
                .setPositiveButton("确定") { _, _ -> result.confirm() }
                .setNegativeButton("取消") { _, _ -> result.cancel() }
                .setOnCancelListener { result.cancel() }.show()
            return true
        }

        override fun onJsPrompt(view: WebView, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean {
            val a = LuluApp.resumed ?: run { result.cancel(); return true }
            val input = EditText(a).apply { setText(defaultValue ?: ""); setSingleLine() }
            AlertDialog.Builder(a).setMessage(message).setView(input)
                .setPositiveButton("确定") { _, _ -> result.confirm(input.text.toString()) }
                .setNegativeButton("取消") { _, _ -> result.cancel() }
                .setOnCancelListener { result.cancel() }.show()
            return true
        }

        /** 只有悬浮窗里的网页开窗：面板（petmode.js openPanel → window.open("", "lulu-panel")）。 */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            if (role != "pet") return false
            closePanel()
            val c = create("panel")
            panelView = c
            (resultMsg.obj as WebView.WebViewTransport).webView = c
            resultMsg.sendToTarget()
            showPanelActivity()
            return true
        }

        override fun onCloseWindow(window: WebView) {
            when (window) {
                panelView -> panelGone()
                petView -> PetOverlay.setWanted(app, false)
                else -> {}
            }
        }
    }

    // ---- 面板 ----------------------------------------------------------------------------------------------------

    private fun showPanelActivity() {
        val i = Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(MainActivity.EXTRA_SHOW_PANEL, true)
        app.startActivity(i)
        onPanelChanged?.invoke()
    }

    /** 面板关掉：先让网页自己关（window.close → pagehide → 面板元素回到悬浮窗的页面里），再销毁。 */
    fun closePanel() {
        val c = panelView ?: return
        c.evaluateJavascript("window.close()", null)
        // 万一没有回调 onCloseWindow：稍后强制收掉
        main.postDelayed({ if (panelView === c) panelGone() }, 600)
    }

    private fun panelGone() {
        val c = panelView ?: return
        panelView = null
        (c.parent as? ViewGroup)?.removeView(c)
        onPanelChanged?.invoke()
        main.postDelayed({ c.destroy() }, 200)
    }

    /** 打开面板：悬浮窗开着就请悬浮窗里的网页开（模拟双击，和 Windows 托盘一样），否则什么都不做（App 里本来就是面板）。 */
    fun openPanel(tab: String = "compose") {
        val p = petView ?: return
        emit(p, "openPanel", JSONObject.quote(tab))
    }

    // ---- 原生 → 网页 ----------------------------------------------------------------------------------------------

    fun emit(v: WebView?, type: String, detailJson: String = "null") {
        v ?: return
        main.post { v.evaluateJavascript("window.__luluAndroid&&__luluAndroid.emit(${JSONObject.quote(type)},$detailJson)", null) }
    }

    fun resolve(v: WebView?, id: String, valueJson: String) {
        v ?: return
        main.post { v.evaluateJavascript("window.__luluAndroid&&__luluAndroid.resolve(${JSONObject.quote(id)},$valueJson)", null) }
    }

    /** 拿着连接的那个网页：悬浮窗开着是它，否则是 App 里的。 */
    fun owner(): WebView? = petView ?: appView

    /** 通知上的点击 / 按钮 → 网页（web/js/ui/notify.js onAction，和 Windows 一样的 {action, route}）。 */
    fun notificationAction(action: String, route: String) {
        val v = owner() ?: return
        val payload = JSONObject().put("action", action).put("route", route).toString()
        main.post { v.evaluateJavascript("window.__luluAndroid&&__luluAndroid.notification($payload)", null) }
    }

    fun setPetHidden(hidden: Boolean) {
        petHidden = hidden
        emit(petView, "petHidden", hidden.toString())
    }

    fun overlayChanged() {
        emit(appView, "overlay")
        emit(petView, "overlay")
    }

    fun reloadApp() { main.post { appView?.reload() } }

    private fun recoverAll() {
        val hadPet = petView != null
        closePanel()
        appView?.let { (it.parent as? ViewGroup)?.removeView(it); it.destroy() }
        appView = null
        if (hadPet) { PetOverlay.detach(); petView?.destroy(); petView = null }
        if (hadPet) PetOverlay.show(app)
        onPanelChanged?.invoke()
        MainActivity.current?.reattach()
    }

    fun openExternal(url: String) {
        val u = Uri.parse(url)
        if (u.scheme != "https" && u.scheme != "http") return
        try {
            app.startActivity(Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            Log.w(TAG, "no browser for $url", e)
        }
    }

    /** 退出：关掉悬浮窗、网页和前台服务。 */
    fun shutdown() {
        PetOverlay.hide()
        destroyPet()
        appView?.let { (it.parent as? ViewGroup)?.removeView(it); it.destroy() }
        appView = null
        MainActivity.current?.finishAndRemoveTask()
    }
}
