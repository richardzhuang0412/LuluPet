package com.lulupet.android

import android.content.Context
import android.content.Intent

/**
 * 只在 debug 版里有：测试时用 adb 告诉 App 本机中转的地址（emulator 里配合 `adb reverse tcp:P tcp:P`）：
 *   adb shell am start -n com.lulupet.android/.MainActivity --es devRelay http://127.0.0.1:18766
 * 只收 http://127.0.0.1 / localhost（网页版 hosted.js 的开发开关同样只认这些）。正式版完全不读。
 * 还有 `--es devOem XIAOMI`：假装是小米等手机，看「各家手机的后台设置」那一段和打不开时的退路；
 * `--es devUpdateUrl http://127.0.0.1:P/latest.json`：新版本提醒问这个地址（UpdateCheck；debug 版只在给了它时才查）。
 */
object DevConfig {
    private val LOCAL = Regex("^http://(127\\.0\\.0\\.1|localhost):\\d{1,5}$")
    private val LOCAL_URL = Regex("^http://(127\\.0\\.0\\.1|localhost):\\d{1,5}/[A-Za-z0-9._/-]*$")

    fun take(context: Context, intent: Intent?) {
        if (!BuildConfig.DEBUG) return
        // 测试各家手机的说明和退路：adb shell am start … --es devOem XIAOMI（空字符串 = 不装）
        intent?.getStringExtra("devOem")?.let { o -> context.getSharedPreferences("dev", Context.MODE_PRIVATE).edit().putString("oem", o).apply() }
        intent?.getStringExtra("devUpdateUrl")?.takeIf { LOCAL_URL.matches(it) }?.let { u ->
            context.getSharedPreferences("dev", Context.MODE_PRIVATE).edit().putString("updateUrl", u).apply()
        }
        val v = intent?.getStringExtra("devRelay") ?: return
        if (!LOCAL.matches(v)) return
        context.getSharedPreferences("dev", Context.MODE_PRIVATE).edit().putString("relay", v).apply()
    }

    /** debug 版：假装是哪家的手机（OemGuide.Brand 的名字）；正式版永远 null。 */
    fun oem(context: Context): OemGuide.Brand? {
        if (!BuildConfig.DEBUG) return null
        val o = context.getSharedPreferences("dev", Context.MODE_PRIVATE).getString("oem", null) ?: return null
        return OemGuide.Brand.values().firstOrNull { it.name == o }
    }

    fun updateUrl(context: Context): String? {
        if (!BuildConfig.DEBUG) return null
        return context.getSharedPreferences("dev", Context.MODE_PRIVATE).getString("updateUrl", null)?.takeIf { LOCAL_URL.matches(it) }
    }

    fun relay(context: Context): String? {
        if (!BuildConfig.DEBUG) return null
        return context.getSharedPreferences("dev", Context.MODE_PRIVATE).getString("relay", null)?.takeIf { LOCAL.matches(it) }
    }
}
