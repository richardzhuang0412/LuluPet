package com.lulupet.android

import android.app.AlertDialog
import android.content.Context
import android.os.Build
import android.view.ContextThemeWrapper
import android.view.WindowManager
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject

/**
 * 🍊 菜单：悬浮窗只有宠物那么大，网页的菜单放不下，所以弹一个系统对话框列表（悬浮窗里弹的是
 * TYPE_APPLICATION_OVERLAY 的对话框，盖在别的 App 上面；手机上比小小的弹出菜单好点）。
 * windows/renderer/desktop-menu.js 把网页菜单序列化成 [{id,label,disabled,checked,radio,submenu:[…]} | {type:"separator"}]；
 * 有子菜单的项点了再开一层。选中的 id 交回网页。悬浮窗的菜单最后多三项 Android 自己的：收起 / 打开面板 / 收回到 App 里。
 */
object PetMenu {
    private const val EXTRA_COLLAPSE = "__and_collapse"
    private const val EXTRA_OPEN = "__and_open"
    private const val EXTRA_OFF = "__and_off"

    private class Entry(val label: String, val id: String?, val sub: JSONArray?, val enabled: Boolean)

    fun show(web: WebView, items: JSONArray, @Suppress("UNUSED_PARAMETER") x: Int, @Suppress("UNUSED_PARAMETER") y: Int,
             extras: Boolean, done: (String?) -> Unit) {
        val app = web.context.applicationContext
        val list = entries(items).toMutableList()
        if (extras) {
            list += Entry("🫥 收起（通知栏里放出来）", EXTRA_COLLAPSE, null, true)
            list += Entry("📱 打开面板", EXTRA_OPEN, null, true)
            list += Entry("⏹ 收回到 App 里（不浮在上层）", EXTRA_OFF, null, true)
        }
        var finished = false
        fun finish(id: String?) {
            if (finished) return
            finished = true
            when (id) {
                EXTRA_COLLAPSE -> { done(null); PetOverlay.collapse(app) }
                EXTRA_OPEN -> { done(null); Engine.openPanel("compose") }
                EXTRA_OFF -> { done(null); PetOverlay.setWanted(app, false) }
                else -> done(id)
            }
        }
        dialog(app, null, list, ::finish)
    }

    private fun dialog(app: Context, title: String?, list: List<Entry>, finish: (String?) -> Unit) {
        val ctx = ContextThemeWrapper(app, android.R.style.Theme_DeviceDefault_Light_Dialog_Alert)
        var opened = false
        val d = AlertDialog.Builder(ctx)
            .setTitle(title)
            .setItems(list.map { if (it.enabled) it.label else "（${it.label}）" }.toTypedArray()) { _, which ->
                val e = list[which]
                when {
                    !e.enabled -> finish(null)
                    e.sub != null -> { opened = true; dialog(app, e.label.removeSuffix(" ›"), entries(e.sub), finish) }
                    else -> finish(e.id)
                }
            }
            .setNegativeButton("取消") { _, _ -> finish(null) }
            .setOnDismissListener { if (!opened) finish(null) }
            .create()
        val w = d.window
        if (w != null && MainActivity.current?.hasWindowFocus() != true) {
            w.setType(if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE)
        }
        d.show()
    }

    private fun entries(items: JSONArray): List<Entry> {
        val out = ArrayList<Entry>()
        for (i in 0 until items.length()) {
            val it: JSONObject = items.optJSONObject(i) ?: continue
            if (it.optString("type") == "separator") continue
            val label = it.optString("label")
            if (label.isEmpty()) continue
            val sub = it.optJSONArray("submenu")
            val checked = it.has("checked") && !it.isNull("checked") && it.optBoolean("checked")
            val shown = (if (checked) "✓ " else "") + label + (if (sub != null) " ›" else "")
            // 只能看的一行（标题 / 说明，desktop-menu.js 里是 disabled 且没有 id）也列出来，点了就关
            out += Entry(shown, it.optString("id").ifEmpty { null }, sub, !it.optBoolean("disabled") && (sub != null || it.has("id")))
        }
        return out
    }
}
