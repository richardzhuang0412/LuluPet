package com.lulupet.android

import android.content.Context
import android.net.Uri
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException

/**
 * 网页版 web/ 从 APK 的 assets 里出（https://appassets.androidplatform.net/ = 一个正常的 https 源：ES modules、
 * WebCrypto、localStorage / IndexedDB、Web Locks、BroadcastChannel 都照常；CSP 用 index.html 自己的）。
 *   · /android/…            → assets/android/（android-early.js、android.css）
 *   · overrides.json 里的 URL → assets/overrides/<URL>（和 Windows 一样按 URL 换掉网页模块，目前只有菜单）
 *   · index.html            → 插上 android.css + android-early.js（在 js/app.js 之前）
 *   · sw.js                 → 空的 Service Worker（文件都在 APK 里，不用缓存；通知走原生）
 *   · 其他                  → assets/web/
 */
class WebAssets(private val context: Context) {
    val loader: WebViewAssetLoader = WebViewAssetLoader.Builder()
        .setDomain(HOST)
        .addPathHandler("/", WebViewAssetLoader.PathHandler { path -> serve(path) })
        .build()

    private val indexHtml: ByteArray by lazy {
        val raw = context.assets.open("web/index.html").use { it.readBytes() }.toString(Charsets.UTF_8)
        val inject = "<link rel=\"stylesheet\" href=\"android/android.css\">\n  <script src=\"android/android-early.js\"></script>\n  "
        val marker = "<script type=\"module\" src=\"js/app.js\"></script>"
        check(raw.contains(marker)) { "index.html changed: no app.js script tag" }
        raw.replace(marker, inject + marker).toByteArray(Charsets.UTF_8)
    }

    fun serve(rawPath: String): WebResourceResponse? {
        val path = rawPath.trimStart('/').ifEmpty { "index.html" }
        if (path.contains("..")) return notFound()
        if (path == "index.html") return response("text/html", indexHtml)
        if (path == "sw.js") return response("text/javascript", SW.toByteArray())
        val candidates = if (path.startsWith("android/")) listOf(path) else listOf("overrides/$path", "web/$path")
        for (asset in candidates) {
            try {
                val stream = context.assets.open(asset)
                return WebResourceResponse(mimeOf(path), if (isText(path)) "utf-8" else null, stream).apply {
                    responseHeaders = mapOf("Cache-Control" to "no-cache", "X-Content-Type-Options" to "nosniff")
                }
            } catch (_: FileNotFoundException) {
                // next
            }
        }
        return notFound()
    }

    private fun response(mime: String, bytes: ByteArray) =
        WebResourceResponse(mime, "utf-8", ByteArrayInputStream(bytes)).apply {
            responseHeaders = mapOf("Cache-Control" to "no-cache", "X-Content-Type-Options" to "nosniff")
        }

    private fun notFound() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    companion object {
        const val HOST = "appassets.androidplatform.net"
        const val ORIGIN = "https://$HOST"
        val APP_URL: String = "$ORIGIN/index.html"
        val PET_URL: String = "$ORIGIN/index.html?window=pet"

        /** 只认我们自己这个源（悬浮窗 / 面板 / App 都是它）。 */
        fun isOurs(url: String?): Boolean = url != null && Uri.parse(url).let { it.scheme == "https" && it.host == HOST }

        private const val SW = "// 噜噜 Android：文件都在 APK 里，不需要缓存；通知由 App 弹。\n" +
            "self.addEventListener(\"install\", () => self.skipWaiting());\n"

        private val MIME = mapOf(
            "html" to "text/html", "js" to "text/javascript", "mjs" to "text/javascript", "css" to "text/css",
            "json" to "application/json", "webmanifest" to "application/manifest+json", "txt" to "text/plain",
            "png" to "image/png", "webp" to "image/webp", "gif" to "image/gif", "jpg" to "image/jpeg", "jpeg" to "image/jpeg",
            "svg" to "image/svg+xml", "ico" to "image/x-icon",
            "wav" to "audio/wav", "mp3" to "audio/mpeg", "m4a" to "audio/mp4", "ogg" to "audio/ogg", "aac" to "audio/aac",
            "woff2" to "font/woff2", "woff" to "font/woff",
        )
        fun mimeOf(path: String): String = MIME[path.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"
        private fun isText(path: String) = mimeOf(path).let { it.startsWith("text/") || it.contains("json") || it.contains("svg") }
    }
}
