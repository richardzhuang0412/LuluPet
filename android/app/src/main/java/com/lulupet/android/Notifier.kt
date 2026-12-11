package com.lulupet.android

import android.Manifest
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject

/**
 * 网页版的系统通知（web/js/ui/notify.js → luluDesktop.notify，字段和 Windows 的 preload.js 一样）：
 * {title, body, silent, sticky, tag, route, actions:[{id,title}]}。点通知 = "open"，按钮 = 它的 id（马上 now / 等会儿 later /
 * 喝了 done …），划掉 = "close"（和浏览器的 Service Worker 一样：划掉「喝水」算喝了，划掉眼药水 = 等会儿）；
 * 都原样交回网页（Engine.notificationAction → notify.js onAction）。
 */
object Notifier {
    private const val MAX_TAG = 80
    private var nextId = 1000

    fun allowed(c: Context): Boolean = NotificationManagerCompat.from(c).areNotificationsEnabled()

    /** "granted" / "denied" / "default"（网页的 Notification.permission）。 */
    fun permissionState(c: Context): String = when {
        allowed(c) -> "granted"
        Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !c.getSharedPreferences("lulu", Context.MODE_PRIVATE).getBoolean("askedNotifications", false) -> "default"
        else -> "denied"
    }

    private fun idFor(tag: String?): Int = if (tag.isNullOrEmpty()) nextId++ else ("lulu:" + tag).hashCode()

    fun show(c: Context, n: JSONObject) {
        if (!allowed(c)) return
        val title = n.optString("title").take(200)
        val body = n.optString("body").take(1000)
        val tag = n.optString("tag").takeIf { it.isNotEmpty() && it.length <= MAX_TAG }
        val route = n.optString("route").take(2000)
        val silent = n.optBoolean("silent")
        val id = idFor(tag)
        val kind = try { JSONObject(route).optString("kind") } catch (_: Exception) { "" }
        val own = kind == "own-remind" || kind == "eyedrops" || kind == "pomodoro"

        val open = PendingIntent.getActivity(c, id, Intent(c, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(MainActivity.EXTRA_NOTIF_ACTION, "open").putExtra(MainActivity.EXTRA_NOTIF_ROUTE, route)
            .putExtra(MainActivity.EXTRA_NOTIF_KIND, kind),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val b = NotificationCompat.Builder(c, if (own) LuluApp.CH_REMINDERS else LuluApp.CH_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_lulu)
            .setColor(0xFFF08A24.toInt())
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setCategory(if (own) NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setOnlyAlertOnce(silent)
        if (own) b.setDeleteIntent(actionIntent(c, id, "close", route, tag))
        val actions = n.optJSONArray("actions")
        if (actions != null) for (i in 0 until minOf(2, actions.length())) {
            val a = actions.optJSONObject(i) ?: continue
            val aid = a.optString("id").take(20)
            if (aid.isEmpty()) continue
            b.addAction(0, a.optString("title").take(20), actionIntent(c, id * 4 + i + 1, aid, route, tag))
        }
        try {
            NotificationManagerCompat.from(c).notify(id, b.build())
        } catch (_: SecurityException) { /* 没有通知权限 */ }
    }

    fun close(c: Context, tag: String) {
        if (tag.isEmpty() || tag.length > MAX_TAG) return
        NotificationManagerCompat.from(c).cancel(idFor(tag))
    }

    private fun actionIntent(c: Context, req: Int, action: String, route: String, tag: String?): PendingIntent =
        PendingIntent.getBroadcast(c, req, Intent(c, NotificationActionReceiver::class.java)
            .setAction("lulu.notification.$req")
            .putExtra("action", action).putExtra("route", route).putExtra("tag", tag ?: ""),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
}

/** 通知上的按钮（马上 / 等会儿 …）和划掉：交回网页，按过的通知收掉。 */
class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.getStringExtra("action") ?: return
        val route = intent.getStringExtra("route") ?: return
        when (action) {
            ServiceActions.COLLAPSE, ServiceActions.EXPAND, ServiceActions.QUIT -> return   // 只走 LuluService
        }
        Engine.notificationAction(action, route)
        if (action != "close") intent.getStringExtra("tag")?.takeIf { it.isNotEmpty() }?.let { Notifier.close(context, it) }
    }
}
