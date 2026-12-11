package com.lulupet.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 新版本提醒的版本比较（和 windows/update-check.js 的 isNewer 一样）。 */
class UpdateCheckTest {
    @Test fun comparesVersions() {
        assertTrue(UpdateCheck.isNewer("0.29.0", "0.28.1"))
        assertTrue(UpdateCheck.isNewer("v0.28.2", "0.28.1"))
        assertTrue(UpdateCheck.isNewer("1.0.0", "0.99.99"))
        assertTrue(UpdateCheck.isNewer("0.30.0", "0.29.10"))
        assertFalse(UpdateCheck.isNewer("0.28.1", "0.28.1"))
        assertFalse(UpdateCheck.isNewer("0.28.0", "0.28.1"))
        assertFalse(UpdateCheck.isNewer("v0.29.0-beta", "0.28.1"))
        assertFalse(UpdateCheck.isNewer("", "0.28.1"))
        assertFalse(UpdateCheck.isNewer(null, "0.28.1"))
        assertFalse(UpdateCheck.isNewer("0.29.0", "garbage"))
        assertNull(UpdateCheck.parse("0.29"))
    }

    @Test fun downloadsTheStableAssetName() {
        assertTrue(UpdateCheck.DOWNLOAD_URL.endsWith("/releases/latest/download/LuluPet-Android.apk"))
        assertTrue(UpdateCheck.DOWNLOAD_URL.startsWith("https://github.com/"))
    }
}
