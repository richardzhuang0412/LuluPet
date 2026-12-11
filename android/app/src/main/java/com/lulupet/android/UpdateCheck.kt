package com.lulupet.android

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 新版本提醒（和 Windows 版 windows/update-check.js 一样，只提醒，不自己下载安装）：问 GitHub 最新的 release 是哪个版本，
 * 比当前新就在 设置 →「📱 Android」里显示「有新版本 vX · 去下载」，并弹一次通知（每个新版本只弹一次）。
 * 点了用浏览器打开固定的下载地址（最新 release 的 LuluPet-Android.apk），装新 APK 时 Android 自己会问用户。
 *
 * 只在正式版里查；debug 版只在 adb 给了 `--es devUpdateUrl http://127.0.0.1:P/…`（返回 {"tag_name": "v9.9.9"}）时查。
 * 打开的永远是下面固定的地址，不用返回内容里的链接。
 * SharedPreferences "lulu"：updateLatest（查到的最新版本）、updateNotified（弹过通知的版本）。
 */
object UpdateCheck {
    private const val TAG = "LuluUpdate"
    private const val REPO = "richardzhuang0412/LuluConnect"
    private const val LATEST_API = "https://api.github.com/repos/$REPO/releases/latest"
    const val DOWNLOAD_URL = "https://github.com/$REPO/releases/latest/download/LuluPet-Android.apk"
    private const val FIRST_DELAY_S = 20L
    private const val EVERY_S = 6 * 3600L
    private const val NOTIFICATION_ID = 7

    private var started = false
    private fun prefs(c: Context) = c.getSharedPreferences("lulu", Context.MODE_PRIVATE)

    fun parse(v: String?): IntArray? {
        val m = Regex("^v?(\\d+)\\.(\\d+)\\.(\\d+)$").find(v?.trim() ?: return null) ?: return null
        return IntArray(3) { m.groupValues[it + 1].toIntOrNull() ?: return null }
    }

    fun isNewer(latest: String?, current: String?): Boolean {
        val a = parse(latest) ?: return false
        val b = parse(current) ?: return false
        for (i in 0..2) if (a[i] != b[i]) return a[i] > b[i]
        return false
    }

    /** 查到的、比装着的新的版本（装上新版以后自然变回 null）。 */
    fun latest(c: Context): String? = prefs(c).getString("updateLatest", null)?.takeIf { isNewer(it, BuildConfig.VERSION_NAME) }

    fun openDownload() = Engine.openExternal(DOWNLOAD_URL)

    /** 进程起来时调一次（LuluApp）：20 秒后查第一次，之后每 6 小时。 */
    @Synchronized
    fun start(c: Context) {
        if (started) return
        started = true
        Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "lulu-update").apply { isDaemon = true } }
            .scheduleWithFixedDelay({ check(c.applicationContext) }, FIRST_DELAY_S, EVERY_S, TimeUnit.SECONDS)
    }

    private fun check(c: Context) {
        val url = if (BuildConfig.DEBUG) DevConfig.updateUrl(c) ?: return else LATEST_API
        try {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 15_000; readTimeout = 15_000; useCaches = false
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("User-Agent", "LuluPet-Android")
            }
            val tag = try {
                if (conn.responseCode != 200) { Log.w(TAG, "HTTP ${conn.responseCode}"); return }
                JSONObject(conn.inputStream.bufferedReader().use { it.readText() }).optString("tag_name")
            } finally { conn.disconnect() }
            val latest = tag.trim().removePrefix("v")
            if (!isNewer(latest, BuildConfig.VERSION_NAME)) return
            val p = prefs(c)
            if (p.getString("updateLatest", null) != latest) {
                p.edit().putString("updateLatest", latest).apply()
                Log.i(TAG, "有新版本 v$latest（当前 v${BuildConfig.VERSION_NAME}）")
                Engine.main.post { Engine.overlayChanged() }   // 设置页的「📱 Android」重画
            }
            if (p.getString("updateNotified", null) != latest) {
                p.edit().putString("updateNotified", latest).apply()
                notify(c, latest)
            }
        } catch (e: Exception) {
            Log.w(TAG, "检查新版本失败: ${e.message}")
        }
    }

    private fun notify(c: Context, version: String) {
        if (!Notifier.allowed(c)) return
        val open = PendingIntent.getActivity(c, 70, Intent(Intent.ACTION_VIEW, Uri.parse(DOWNLOAD_URL))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(c, LuluApp.CH_UPDATES)
            .setSmallIcon(R.drawable.ic_stat_lulu)
            .setColor(0xFFF08A24.toInt())
            .setContentTitle("噜噜桌宠有新版本")
            .setContentText("v$version 已发布，点这里下载新的安装包（装上后配对和记录都在）。")
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        try { NotificationManagerCompat.from(c).notify(NOTIFICATION_ID, n) } catch (e: SecurityException) { Log.w(TAG, "notify", e) }
    }
}
