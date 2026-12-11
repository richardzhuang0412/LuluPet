package com.lulupet.android

import android.app.Activity
import android.app.AlertDialog
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.Log

/**
 * 让噜噜一直在线：开机自动启动、系统的电池优化白名单、各家手机自己的「自启动 / 后台」设置。
 * 都记在 SharedPreferences "lulu"：
 *   autostart        开机自动启动（没写过 = 跟着「要不要悬浮」：第一次打开悬浮窗时写成 true）
 *   configured       App 里的网页有过配对 / 一个人用的设置（开机时网页还没跑，靠这个判断要不要起来；
 *                    v1 升级上来还没写过时，从 offeredOverlay / overlayWanted 推断）
 *   askedBattery     电池白名单的提示问过了（只问一次；设置里随时能再点）
 */
object KeepAlive {
    private const val TAG = "LuluKeepAlive"
    private fun prefs(c: Context) = c.getSharedPreferences("lulu", Context.MODE_PRIVATE)

    // ---- 开机自启 ----

    fun autostart(c: Context): Boolean {
        val p = prefs(c)
        return if (p.contains("autostart")) p.getBoolean("autostart", false) else PetOverlay.wanted(c)
    }

    fun setAutostart(c: Context, on: Boolean) { prefs(c).edit().putBoolean("autostart", on).apply() }

    /** 第一次打开悬浮窗：开机自启默认跟着打开（用户在设置里关过就不动）。 */
    fun overlayEnabled(c: Context) {
        val p = prefs(c)
        if (!p.contains("autostart")) p.edit().putBoolean("autostart", true).apply()
    }

    /** v1 没记 configured：那时只有配好以后才会问悬浮窗（offeredOverlay）、才能打开悬浮窗，所以拿它们来推断。 */
    fun wasConfigured(c: Context): Boolean {
        val p = prefs(c)
        return if (p.contains("configured")) p.getBoolean("configured", false)
        else p.getBoolean("offeredOverlay", false) || p.getBoolean("overlayWanted", false)
    }
    fun setConfigured(c: Context, on: Boolean) {
        if (!prefs(c).contains("configured") || prefs(c).getBoolean("configured", false) != on) prefs(c).edit().putBoolean("configured", on).apply()
    }

    /** 开机 / 更新后要不要自己起来：开关开着，而且配过对（或选了一个人用）。 */
    fun shouldStartOnBoot(c: Context): Boolean = autostart(c) && wasConfigured(c)

    // ---- 系统的电池优化白名单 ----

    fun batteryExempt(c: Context): Boolean = try {
        c.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(c.packageName)
    } catch (_: Exception) { false }

    /** 系统弹窗「允许噜噜桌宠一直在后台运行？」；没有这个弹窗的系统退到电池优化列表，再退到 App 详情页。 */
    fun requestBatteryExemption(c: Context) {
        val pkg = Uri.parse("package:${c.packageName}")
        val tries = listOf(
            Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkg),
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg),
        )
        for (i in tries) if (start(c, i)) return
    }

    // ---- 各家手机自己的设置 ----

    val brand: OemGuide.Brand get() = DevConfig.oem(LuluApp.instance) ?: OemGuide.detect(Build.MANUFACTURER, Build.BRAND)

    /** 打开这台手机的「自启动 / 后台」设置页；那家的页面都打不开就打开 App 详情页。返回打开的是哪个（日志用）。 */
    fun openOemSettings(c: Context): OemGuide.Target? =
        OemGuide.openFirst(brand) { t -> start(c, intentFor(c, t)) }.also { Log.i(TAG, "OEM settings (${brand}): $it") }

    private fun intentFor(c: Context, t: OemGuide.Target): Intent {
        val i = if (t.action != null) Intent(t.action) else Intent().setComponent(ComponentName(t.pkg!!, t.cls!!))
        if (t.withPackageUri) i.data = Uri.parse("package:${c.packageName}")
        if (t.miuiExtras) i.putExtra("package_name", c.packageName).putExtra("package_label", "噜噜桌宠")
        return i
    }

    /** 打开一个系统页面；不存在、没导出、没权限都只返回 false，不崩。 */
    private fun start(c: Context, i: Intent): Boolean = try {
        if (c !is Activity) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        c.startActivity(i)
        true
    } catch (e: Exception) {
        Log.i(TAG, "can't open ${i.component ?: i.action}: ${e.javaClass.simpleName}")
        false
    }

    // ---- 第一次的提示（配好以后、打开悬浮窗以后，只问一次） ----

    /** 从系统的白名单弹窗回来后要接着说那家手机的步骤（MainActivity.onResume 调 afterBatteryScreen）。 */
    private var returningFromBattery: (() -> Unit)? = null

    /** 只问一次。已经在白名单里、而且不是要额外设置的手机，就不问。done：问完（或不用问）以后。 */
    fun maybePrompt(a: Activity, done: () -> Unit) {
        val p = prefs(a)
        if (p.getBoolean("askedBattery", false) || a.isFinishing) { done(); return }
        val exempt = batteryExempt(a)
        val steps = OemGuide.steps(brand)
        if (exempt && steps == null) { p.edit().putBoolean("askedBattery", true).apply(); done(); return }
        p.edit().putBoolean("askedBattery", true).apply()
        val oemNote = if (steps != null) "\n\n你的手机是${brand.label}，系统还有自己的「自启动 / 后台」管理，下一步会告诉你怎么设。" else ""
        AlertDialog.Builder(a)
            .setTitle("让噜噜一直在线？")
            .setMessage("手机为了省电，会在后台悄悄掐断噜噜的连接，TA 的消息就收不到了，重启手机后也起不来。\n\n" +
                (if (exempt) "" else "接下来系统会问「允许噜噜桌宠在后台运行 / 忽略电池优化？」，选「允许」就好。") +
                "噜噜很省电：没消息的时候，每 55 秒只有一个很小的心跳。" + oemNote +
                "\n\n以后也可以在 设置 → 📱 Android 里设置。")
            .setPositiveButton("去设置") { _, _ ->
                if (exempt) { showOemSteps(a, done); return@setPositiveButton }
                returningFromBattery = { if (steps != null) showOemSteps(a, done) else done() }
                requestBatteryExemption(a)
            }
            .setNegativeButton("以后再说") { _, _ -> done() }
            .setOnCancelListener { done() }
            .show()
    }

    /** MainActivity.onResume：从系统的白名单弹窗回来了。 */
    fun afterBatteryScreen() {
        val next = returningFromBattery ?: return
        Log.i(TAG, "back from the battery screen (exempt=${batteryExempt(LuluApp.instance)})")
        returningFromBattery = null
        Engine.main.postDelayed(next, 300)
    }

    fun showOemSteps(a: Activity, done: () -> Unit = {}) {
        val steps = OemGuide.steps(brand) ?: run { done(); return }
        Log.i(TAG, "OEM steps for $brand (finishing=${a.isFinishing}, destroyed=${a.isDestroyed})")
        if (a.isFinishing || a.isDestroyed) { done(); return }
        AlertDialog.Builder(a)
            .setTitle("${brand.label}手机还要设一下")
            .setMessage(steps + "\n\n点「去打开」会打开系统里对应的设置页（打不开的话会打开噜噜桌宠的应用信息，从那里找「耗电 / 电池」）。")
            // 打开了系统页面就不再调 done（done 可能会把 App 退到后台，连同刚打开的设置页一起）
            .setPositiveButton("去打开") { _, _ -> if (openOemSettings(a) == null) done() }
            .setNegativeButton("好了") { _, _ -> done() }
            .setOnCancelListener { done() }
            .show()
    }
}

/**
 * 开机（BOOT_COMPLETED，部分国产系统是 QUICKBOOT_POWERON）、App 更新完（MY_PACKAGE_REPLACED）：开关开着就把前台服务
 * 「噜噜在线中」叫起来，它再把悬浮窗（有权限的话）或后台的网页挂上。这几个广播是 Android 12+ 允许从后台启动前台服务的
 * 例外（specialUse 类型不在 Android 15 禁止开机启动的那几类里）。不做 LOCKED_BOOT_COMPLETED：解锁之前网页的存储
 * （配对、聊天记录）还读不到，起来也连不上。
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val action = i.action ?: return
        if (action !in ACTIONS) return
        if (!KeepAlive.shouldStartOnBoot(c)) {
            Log.i("LuluBoot", "$action: autostart=${KeepAlive.autostart(c)} configured=${KeepAlive.wasConfigured(c)} → stay off")
            return
        }
        Log.i("LuluBoot", "$action → start service (overlay=${PetOverlay.wanted(c) && PetOverlay.canDraw(c)})")
        try {
            c.startForegroundService(Intent(c, LuluService::class.java).setAction(ServiceActions.BOOT))
        } catch (e: Exception) {
            Log.w("LuluBoot", "can't start the service from $action", e)
        }
    }

    companion object {
        val ACTIONS = setOf(
            Intent.ACTION_BOOT_COMPLETED,
            "android.intent.action.QUICKBOOT_POWERON",
            "com.htc.intent.action.QUICKBOOT_POWERON",
            Intent.ACTION_MY_PACKAGE_REPLACED,
        )
    }
}
