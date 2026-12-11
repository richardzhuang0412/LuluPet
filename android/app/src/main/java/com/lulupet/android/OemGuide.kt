package com.lulupet.android

/**
 * 国产 / 三星系统自己的「后台管理」：系统的电池白名单之外，它们还会按自己的规则清后台、拦开机自启。
 * 这里只有纯数据（没有 Android 类），按 Build.MANUFACTURER / Build.BRAND 认出是哪家，给出那家的设置页（按顺序试，
 * 第一个能打开的就用）和一小段步骤说明。真正去打开的是 OemSettings.kt（打不开就退到 App 详情页，永远不崩）。
 * 单元测试：app/src/test/…/OemGuideTest.kt。页面名是各家系统多年来公开的组件名，不同版本会改名，所以每家给好几个。
 */
object OemGuide {
    enum class Brand(val label: String) {
        XIAOMI("小米 / 红米"),
        HUAWEI("华为"),
        HONOR("荣耀"),
        OPPO("OPPO / 一加 / realme"),
        VIVO("vivo / iQOO"),
        SAMSUNG("三星"),
        OTHER(""),
    }

    /** 要打开的一个系统页面：显式组件（pkg/cls），或者一个 action（可以带 package: 数据）。 */
    data class Target(
        val pkg: String? = null,
        val cls: String? = null,
        val action: String? = null,
        /** true：intent 的 data 带 package:<我们的包名>。 */
        val withPackageUri: Boolean = false,
        /** 小米省电策略页要的 extras：package_name / package_label。 */
        val miuiExtras: Boolean = false,
    )

    fun detect(manufacturer: String?, brand: String?): Brand {
        val s = "${manufacturer.orEmpty()} ${brand.orEmpty()}".lowercase()
        return when {
            listOf("xiaomi", "redmi", "poco").any { it in s } -> Brand.XIAOMI
            "honor" in s -> Brand.HONOR             // 荣耀早年 MANUFACTURER 也写 HUAWEI，BRAND 是 HONOR：先认荣耀
            "huawei" in s -> Brand.HUAWEI
            listOf("oppo", "oneplus", "realme").any { it in s } -> Brand.OPPO
            listOf("vivo", "iqoo").any { it in s } -> Brand.VIVO
            "samsung" in s -> Brand.SAMSUNG
            else -> Brand.OTHER
        }
    }

    /** 那家的「自启动 / 后台」设置页，按顺序试。OTHER 是空的（直接用系统的电池白名单 + App 详情页）。 */
    fun targets(b: Brand): List<Target> = when (b) {
        Brand.XIAOMI -> listOf(
            Target("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
            Target("com.miui.powerkeeper", "com.miui.powerkeeper.ui.HiddenAppsConfigActivity", miuiExtras = true),
            Target("com.miui.securitycenter", "com.miui.powercenter.PowerSettings"),
        )
        Brand.HUAWEI -> listOf(
            Target("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
            Target("com.huawei.systemmanager", "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity"),
            Target("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"),
        )
        Brand.HONOR -> listOf(
            Target("com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
            Target("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
            Target("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"),
        )
        Brand.OPPO -> listOf(
            Target("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
            Target("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"),
            Target("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"),
            Target("com.oneplus.security", "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity"),
            Target("com.coloros.oppoguardelf", "com.coloros.powermanager.fuelgaue.PowerUsageModelActivity"),
        )
        Brand.VIVO -> listOf(
            Target("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
            Target("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"),
            Target("com.vivo.abe", "com.vivo.applicationbehaviorengine.ui.ExcessivePowerManagerActivity"),
            Target("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"),
        )
        Brand.SAMSUNG -> listOf(
            Target("com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity"),
            Target("com.samsung.android.sm", "com.samsung.android.sm.ui.battery.BatteryActivity"),
        )
        Brand.OTHER -> emptyList()
    }

    /** 最后的退路：系统的「应用信息」页（每台手机都有）。 */
    val APP_DETAILS = Target(action = "android.settings.APPLICATION_DETAILS_SETTINGS", withPackageUri = true)

    /** 按顺序要试的全部页面：那家的页面，最后是 App 详情页。 */
    fun plan(b: Brand): List<Target> = targets(b) + APP_DETAILS

    /**
     * 按 plan 的顺序一个个试着打开（tryOpen 打开成功返回 true，打不开 / 抛异常返回 false），返回打开的那个；
     * 全都打不开返回 null。tryOpen 抛出的异常也当作打不开。
     */
    fun openFirst(b: Brand, tryOpen: (Target) -> Boolean): Target? =
        plan(b).firstOrNull { t -> try { tryOpen(t) } catch (_: Exception) { false } }

    /** 那家手机上要做的几步（App 里、android/README.md、网页帮助页写的是同一套）。OTHER = null。 */
    fun steps(b: Brand): String? = when (b) {
        Brand.XIAOMI -> "小米 / 红米（MIUI、澎湃 HyperOS）：① 手机管家 → 应用管理 → 权限 →「自启动管理」里打开「噜噜桌宠」；" +
            "② 设置 → 应用设置 → 应用管理 → 噜噜桌宠 →「省电策略」选「无限制」；③ 最近任务里下拉噜噜的卡片加锁。"
        Brand.HUAWEI -> "华为：设置 → 电池 →「应用启动管理」→ 找到「噜噜桌宠」，关掉「自动管理」（改成手动管理），在弹出的窗口里把" +
            "「允许自启动」「允许关联启动」「允许后台活动」都打开。"
        Brand.HONOR -> "荣耀：设置 → 电池 →「应用启动管理」→ 找到「噜噜桌宠」，关掉「自动管理」（改成手动管理），在弹出的窗口里把" +
            "「允许自启动」「允许关联启动」「允许后台活动」都打开。"
        Brand.OPPO -> "OPPO / 一加 / realme（ColorOS）：设置 → 应用 → 自启动（或 应用管理 → 噜噜桌宠）打开「允许自启动」；" +
            "再到 噜噜桌宠 →「耗电管理」打开「允许后台行为」（老版本叫「允许后台运行」）。"
        Brand.VIVO -> "vivo / iQOO：i 管家 → 应用管理 → 权限管理 →「自启动」打开「噜噜桌宠」；" +
            "设置 → 电池 →「后台耗电管理」（老版本叫「后台高耗电」）里把噜噜桌宠设成「允许后台高耗电」。"
        Brand.SAMSUNG -> "三星：设置 → 电池 →「后台使用限制」，确认「噜噜桌宠」不在「休眠应用」「深度休眠应用」里，" +
            "可以把它加进「从不休眠的应用」；再到 设置 → 应用 → 噜噜桌宠 → 电池，选「不受限制」。"
        Brand.OTHER -> null
    }
}
