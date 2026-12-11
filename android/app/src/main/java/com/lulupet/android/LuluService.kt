package com.lulupet.android

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

object ServiceActions {
    const val START = "lulu.start"
    /** 开机 / 更新完（BootReceiver）：没有界面，自己把悬浮窗或后台的网页挂上。 */
    const val BOOT = "lulu.boot"
    const val OVERLAY_ON = "lulu.overlay.on"
    const val OVERLAY_OFF = "lulu.overlay.off"
    const val COLLAPSE = "lulu.collapse"
    const val EXPAND = "lulu.expand"
    const val REFRESH = "lulu.refresh"
    const val QUIT = "lulu.quit"
}

/**
 * 前台服务「噜噜在线中」：撑着进程，让网页（Engine）在 App 退到后台 / 被划掉以后还连着中转（WebSocket 的心跳和退避
 * 都是网页版自己的规则，这里不碰），悬浮窗也挂在它名下。常驻通知上：收起 / 放出来、退出。
 */
class LuluService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Engine.init(this)
        startInForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ServiceActions.OVERLAY_ON -> if (PetOverlay.canDraw(this)) PetOverlay.show(this)
            // 悬浮窗收回：连接交回 App 的网页；开机后还没打开过 App 时它还不存在，就在后台开一个
            ServiceActions.OVERLAY_OFF -> { PetOverlay.hide(); if (KeepAlive.wasConfigured(this)) Engine.ensureBackground() }
            ServiceActions.COLLAPSE -> PetOverlay.collapse(this)
            ServiceActions.EXPAND -> PetOverlay.expand(this)
            ServiceActions.QUIT -> { quit(); return START_NOT_STICKY }
            ServiceActions.REFRESH -> {}
            // 开机 / 更新完；intent == null 是系统把被杀掉的服务重新拉起来（START_STICKY）：这时进程是新的，网页一个都没有
            ServiceActions.BOOT, null -> restore()
            else -> if (PetOverlay.wanted(this) && PetOverlay.canDraw(this) && Engine.configured) PetOverlay.show(this)
        }
        startInForeground()   // 通知按当前状态重画
        return START_STICKY
    }

    /** 没有 Activity 的时候把连接接上：要悬浮就挂悬浮窗（它的网页拿着连接），否则在后台开 App 的网页（不显示）。 */
    private fun restore() {
        if (!KeepAlive.wasConfigured(this)) { Log.i("LuluService", "restore: not configured yet"); return }
        if (PetOverlay.wanted(this) && PetOverlay.canDraw(this)) PetOverlay.show(this) else Engine.ensureBackground()
        Log.i("LuluService", "restore: overlay=${PetOverlay.isShowing()}")
    }

    private fun quit() {
        Engine.shutdown()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        running = false
        super.onDestroy()
    }

    private fun startInForeground() {
        running = true
        val n = buildNotification()
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, n,
                if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        } catch (e: Exception) {
            Log.w("LuluService", "startForeground failed", e)
        }
    }

    private fun buildNotification(): Notification {
        val open = PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val text = when {
            PetOverlay.isCollapsed() -> "噜噜收起来了 · 有消息会通知你"
            PetOverlay.isShowing() -> "噜噜浮在屏幕上 · 拖到底部「收起」可以先藏起来"
            else -> "在后台保持连接，TA 的消息会通知你"
        }
        val b = NotificationCompat.Builder(this, LuluApp.CH_STATUS)
            .setSmallIcon(R.drawable.ic_stat_lulu)
            .setColor(0xFFF08A24.toInt())
            .setContentTitle("噜噜在线中")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        if (PetOverlay.isCollapsed()) b.addAction(0, "放出来", action(ServiceActions.EXPAND, 2))
        else if (PetOverlay.isShowing()) b.addAction(0, "收起", action(ServiceActions.COLLAPSE, 3))
        b.addAction(0, "退出", action(ServiceActions.QUIT, 4))
        return b.build()
    }

    private fun action(a: String, req: Int): PendingIntent =
        PendingIntent.getService(this, req, Intent(this, LuluService::class.java).setAction(a), PendingIntent.FLAG_IMMUTABLE)

    companion object {
        const val NOTIFICATION_ID = 1
        @Volatile var running = false
            private set

        fun send(c: Context, action: String) {
            val i = Intent(c, LuluService::class.java).setAction(action)
            try {
                if (running) c.startService(i) else c.startForegroundService(i)
            } catch (e: Exception) {
                Log.w("LuluService", "can't start service ($action)", e)
            }
        }
    }
}
