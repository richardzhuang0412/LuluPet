package com.lulupet.android

import android.app.Activity
import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Bundle
import android.webkit.WebView

/** 进程级：通知渠道、当前在前台的 Activity（网页的 confirm / prompt 弹在它上面）。 */
class LuluApp : Application() {
    override fun onCreate() {
        super.onCreate()
        instance = this
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannels(listOf(
            NotificationChannel(CH_STATUS, "噜噜在线中", NotificationManager.IMPORTANCE_LOW).apply {
                description = "常驻通知：悬浮窗和连接在后台保持着"
                setShowBadge(false)
            },
            NotificationChannel(CH_MESSAGES, "TA 的消息", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "TA 传话、叫你喝水 / 站立"
            },
            NotificationChannel(CH_REMINDERS, "我的提醒", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "喝水、站立、眼药水、番茄钟"
            },
            NotificationChannel(CH_UPDATES, "新版本", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "有新版本时提醒一次（去下载新的安装包）"
            },
        ))
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            override fun onActivityResumed(a: Activity) { resumed = a }
            override fun onActivityPaused(a: Activity) { if (resumed === a) resumed = null }
            override fun onActivityCreated(a: Activity, b: Bundle?) {}
            override fun onActivityStarted(a: Activity) {}
            override fun onActivityStopped(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
            override fun onActivityDestroyed(a: Activity) {}
        })
        UpdateCheck.start(this)
    }

    companion object {
        const val CH_STATUS = "status"
        const val CH_MESSAGES = "messages"
        const val CH_REMINDERS = "reminders"
        const val CH_UPDATES = "updates"
        lateinit var instance: LuluApp
            private set
        /** 在前台的 Activity（没有就是 null）。 */
        @Volatile var resumed: Activity? = null
    }
}
