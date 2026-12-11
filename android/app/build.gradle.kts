// 噜噜桌宠 Android：网页版 web/ 原样打进 APK（assets/web），外面包一层原生壳（悬浮窗、前台服务、通知）。
// web/ 不复制进 android/：构建时由 stageLuluAssets 从仓库根目录拷过来（和 scripts/lib/web_build.sh 的 web_stage 规则一样：
// 去掉 tests/、js/ui/dev/、*.md，version.json 写成 VERSION）。

import java.util.Properties

plugins {
    id("com.android.application")
}

val repoRoot: File = rootProject.projectDir.parentFile
val luluVersion: String = File(repoRoot, "VERSION").readText().trim()
val luluVersionCode: Int = luluVersion.split(".").map { it.toIntOrNull() ?: 0 }
    .let { (it.getOrElse(0) { 0 } * 10000) + (it.getOrElse(1) { 0 } * 100) + it.getOrElse(2) { 0 } }

// 发布签名：scripts/android_build.sh 传 -PluluKeystoreDir=<目录>（默认 ~/LuluPet-keys/android/，不在仓库里）；
// 不传就看 android/keystore/（gitignore 掉，只给本机试）；都没有就用 Android 自带的 debug 签名（脚本打 release 时会拒绝）。
// keystore.properties 里的 storeFile 按文件名在同一个目录里找。
val keystoreDir: File = (findProperty("luluKeystoreDir") as String?)?.let { File(it) } ?: rootProject.file("keystore")
val signingProps = Properties().apply {
    val f = File(keystoreDir, "keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "com.lulupet.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.lulupet.android"
        minSdk = 26
        targetSdk = 36
        versionCode = luluVersionCode
        versionName = luluVersion
    }

    signingConfigs {
        if (signingProps.getProperty("storeFile") != null) {
            create("local") {
                storeFile = File(keystoreDir, File(signingProps.getProperty("storeFile")).name)
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("local") ?: signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module", "kotlin/**", "DebugProbesKt.bin")
    }
}

dependencies {
    implementation("androidx.core:core:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
    testImplementation("junit:junit:4.13.2")   // OemGuideTest（纯 JVM，不要模拟器）
}

/** web/ + android/renderer + the shared overrides → build/lulu-assets (assets/web, assets/android, assets/overrides). */
abstract class StageLuluAssets : DefaultTask() {
    @get:InputDirectory abstract val webDir: DirectoryProperty
    @get:InputDirectory abstract val rendererDir: DirectoryProperty
    @get:InputFile abstract val overridesFile: RegularFileProperty
    @get:Internal abstract val repoDir: DirectoryProperty
    @get:Input abstract val version: Property<String>
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun stage() {
        val out = outputDir.get().asFile
        out.deleteRecursively()
        val web = File(out, "web")
        val src = webDir.get().asFile
        src.walkTopDown().forEach { f ->
            val rel = f.relativeTo(src).invariantSeparatorsPath
            if (f.isDirectory || rel.startsWith("tests/") || rel.startsWith("js/ui/dev/") || rel.endsWith(".md") || f.name == ".DS_Store") return@forEach
            f.copyTo(File(web, rel), overwrite = true)
        }
        File(web, "version.json").writeText("{\"version\": \"${version.get()}\"}\n")
        rendererDir.get().asFile.listFiles()!!.filter { it.isFile }.forEach { it.copyTo(File(out, "android/${it.name}"), overwrite = true) }
        // overrides.json: { "/js/…/原文件.js": "仓库里的替身路径" } → assets/overrides/<URL 路径>
        val map = groovy.json.JsonSlurper().parse(overridesFile.get().asFile) as Map<*, *>
        val repo = repoDir.get().asFile
        for ((url, path) in map) {
            File(repo, path as String).copyTo(File(out, "overrides" + (url as String)), overwrite = true)
        }
    }
}

val stageLuluAssets = tasks.register<StageLuluAssets>("stageLuluAssets") {
    webDir.set(File(repoRoot, "web"))
    rendererDir.set(rootProject.file("renderer"))
    overridesFile.set(rootProject.file("overrides.json"))
    repoDir.set(repoRoot)
    version.set(luluVersion)
    outputDir.set(layout.buildDirectory.dir("lulu-assets"))
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(stageLuluAssets, StageLuluAssets::outputDir)
    }
}
