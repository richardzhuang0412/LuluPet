package com.lulupet.android

import com.lulupet.android.OemGuide.Brand
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 认手机牌子、挑设置页、打不开时的退路（模拟器是原生 Android，这些只能在这里测）。 */
class OemGuideTest {
    @Test fun detectsBrandsFromManufacturerAndBrand() {
        assertEquals(Brand.XIAOMI, OemGuide.detect("Xiaomi", "Redmi"))
        assertEquals(Brand.XIAOMI, OemGuide.detect("Xiaomi", "POCO"))
        assertEquals(Brand.XIAOMI, OemGuide.detect("XIAOMI", "xiaomi"))
        assertEquals(Brand.HUAWEI, OemGuide.detect("HUAWEI", "HUAWEI"))
        assertEquals(Brand.HONOR, OemGuide.detect("HUAWEI", "HONOR"), "old Honor phones say HUAWEI as manufacturer")
        assertEquals(Brand.HONOR, OemGuide.detect("HONOR", "HONOR"))
        assertEquals(Brand.OPPO, OemGuide.detect("OPPO", "OPPO"))
        assertEquals(Brand.OPPO, OemGuide.detect("OnePlus", "OnePlus"))
        assertEquals(Brand.OPPO, OemGuide.detect("realme", "realme"))
        assertEquals(Brand.VIVO, OemGuide.detect("vivo", "vivo"))
        assertEquals(Brand.VIVO, OemGuide.detect("vivo", "iQOO"))
        assertEquals(Brand.SAMSUNG, OemGuide.detect("samsung", "samsung"))
        assertEquals(Brand.OTHER, OemGuide.detect("Google", "google"))
        assertEquals(Brand.OTHER, OemGuide.detect(null, null))
        assertEquals(Brand.OTHER, OemGuide.detect("", ""))
    }

    private fun assertEquals(expected: Any?, actual: Any?, msg: String) = org.junit.Assert.assertEquals(msg, expected, actual)

    @Test fun everyKnownBrandHasPagesAndSteps() {
        for (b in Brand.values()) {
            val plan = OemGuide.plan(b)
            assertEquals(OemGuide.APP_DETAILS, plan.last())
            if (b == Brand.OTHER) {
                assertEquals(listOf(OemGuide.APP_DETAILS), plan)
                assertNull(OemGuide.steps(b))
            } else {
                assertTrue("$b has its own pages", plan.size >= 3)
                assertNotNull(OemGuide.steps(b))
                assertTrue("$b label", b.label.isNotEmpty())
                for (t in OemGuide.targets(b)) {
                    assertNotNull(t.pkg); assertNotNull(t.cls)
                    assertTrue("$t: class is fully qualified", t.cls!!.contains('.'))
                }
            }
        }
    }

    @Test fun stepsNameTheRightSettings() {
        val xiaomi = OemGuide.steps(Brand.XIAOMI)!!
        assertTrue(xiaomi.contains("自启动") && xiaomi.contains("省电策略") && xiaomi.contains("无限制"))
        assertTrue(OemGuide.steps(Brand.HUAWEI)!!.contains("应用启动管理"))
        assertTrue(OemGuide.steps(Brand.HUAWEI)!!.contains("手动管理") || OemGuide.steps(Brand.HUAWEI)!!.contains("关掉「自动管理」"))
        assertTrue(OemGuide.steps(Brand.HONOR)!!.contains("应用启动管理"))
        assertTrue(OemGuide.steps(Brand.OPPO)!!.contains("自启动") && OemGuide.steps(Brand.OPPO)!!.contains("后台"))
        assertTrue(OemGuide.steps(Brand.VIVO)!!.contains("后台高耗电"))
        assertTrue(OemGuide.steps(Brand.SAMSUNG)!!.contains("休眠应用"))
    }

    @Test fun opensTheFirstPageThatWorks() {
        val tried = mutableListOf<OemGuide.Target>()
        val second = OemGuide.targets(Brand.XIAOMI)[1]
        val got = OemGuide.openFirst(Brand.XIAOMI) { t -> tried += t; t == second }
        assertEquals(second, got)
        assertEquals(OemGuide.targets(Brand.XIAOMI).take(2), tried)
        assertTrue("MIUI battery page gets its extras", second.miuiExtras)
    }

    @Test fun fallsBackToAppDetailsAndNeverThrows() {
        // every OEM page missing (a stock phone, or the OEM renamed them): the app details page
        for (b in Brand.values()) {
            val got = OemGuide.openFirst(b) { t -> t == OemGuide.APP_DETAILS }
            assertEquals(OemGuide.APP_DETAILS, got)
        }
        // starting an activity throws (not exported / SecurityException / ActivityNotFoundException): skipped, not crashed
        val got = OemGuide.openFirst(Brand.HUAWEI) { t -> if (t.action == null) throw SecurityException("not exported") else true }
        assertEquals(OemGuide.APP_DETAILS, got)
        assertTrue(OemGuide.APP_DETAILS.withPackageUri)
        assertEquals("android.settings.APPLICATION_DETAILS_SETTINGS", OemGuide.APP_DETAILS.action)
        // nothing opens at all: null, still no exception
        assertNull(OemGuide.openFirst(Brand.SAMSUNG) { throw IllegalStateException() })
    }

    @Test fun otherPhonesGoStraightToAppDetails() {
        val tried = mutableListOf<OemGuide.Target>()
        OemGuide.openFirst(OemGuide.detect("Google", "google")) { tried += it; true }
        assertEquals(listOf(OemGuide.APP_DETAILS), tried)
    }
}
