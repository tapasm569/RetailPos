package com.retailpos.owner

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import com.google.android.gms.auth.api.signin.GoogleSignIn
import com.google.android.gms.auth.api.signin.GoogleSignInClient
import com.google.android.gms.auth.api.signin.GoogleSignInOptions
import com.google.android.gms.common.api.ApiException
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private var googleSignInClient: GoogleSignInClient? = null
    private var pendingApkUrl: String? = null
    private var pendingApkName: String? = null
    @Volatile private var isDownloadingUpdate = false

    private val googleSignInLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            try {
                val account = GoogleSignIn.getSignedInAccountFromIntent(result.data).getResult(ApiException::class.java)
                val idToken = account?.idToken
                if (!idToken.isNullOrBlank()) {
                    callJs("window.onNativeGoogleToken(${JSONObject.quote(idToken)});")
                } else {
                    callJs("window.onNativeGoogleError(${JSONObject.quote("No ID token returned. Check Web Client ID & SHA-1.")});")
                }
            } catch (e: ApiException) {
                callJs("window.onNativeGoogleError(${JSONObject.quote("Google Sign-In failed (code ${e.statusCode})")});")
            }
        } else {
            callJs("window.onNativeGoogleError(${JSONObject.quote("Sign-in cancelled.")});")
        }
    }

    private val unknownSourcesLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        val url = pendingApkUrl
        val name = pendingApkName
        pendingApkUrl = null
        pendingApkName = null
        if (url != null && name != null) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()) {
                startApkDownload(url, name)
            } else {
                callJs("window.onUpdateError && window.onUpdateError(${JSONObject.quote("Please allow 'Install unknown apps' for Retail POS Owner to install updates.")});")
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val webClientId = getString(R.string.default_web_client_id).trim()
        if (webClientId.isNotBlank() && !webClientId.startsWith("__")) {
            val gso = GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
                .requestIdToken(webClientId).requestEmail().build()
            googleSignInClient = GoogleSignIn.getClient(this, gso)
        }
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()

        webView = WebView(this)
        setContentView(webView)
        webView.setBackgroundColor(0xFF0B1220.toInt())
        webView.settings.apply {
            javaScriptEnabled = true; domStorageEnabled = true; databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT; mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false; allowContentAccess = true
        }
        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url; val scheme = url.scheme?.lowercase() ?: ""
                if (scheme == "tel") {
                    return try { startActivity(Intent(Intent.ACTION_DIAL, url)); true } catch (_: Exception) { true }
                }
                if (url.host?.contains("wa.me") == true || url.host?.contains("api.whatsapp.com") == true) {
                    return try { startActivity(Intent(Intent.ACTION_VIEW, url)); true } catch (_: Exception) { true }
                }
                return false
            }
        }
        webView.loadUrl("https://appassets.androidplatform.net/assets/owner-mobile.html")
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript("Boolean(window.handleAndroidBack && window.handleAndroidBack())") { res ->
                    if (res != "true") finish()
                }
            }
        })
    }

    private fun callJs(js: String) = runOnUiThread { webView.evaluateJavascript(js, null) }

    private fun getInstalledVersionName(): String {
        return try {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                packageManager.getPackageInfo(packageName, 0)
            }
            info.versionName ?: "1.0.9"
        } catch (_: Exception) {
            "1.0.9"
        }
    }

    private fun compareSemver(a: String, b: String): Int {
        val pa = a.trim().removePrefix("v").removePrefix("V").split(".")
            .map { it.substringBefore("-").toIntOrNull() ?: 0 }
        val pb = b.trim().removePrefix("v").removePrefix("V").split(".")
            .map { it.substringBefore("-").toIntOrNull() ?: 0 }
        val maxLen = maxOf(pa.size, pb.size)
        for (i in 0 until maxLen) {
            val diff = (pa.getOrElse(i) { 0 }) - (pb.getOrElse(i) { 0 })
            if (diff != 0) return diff
        }
        return 0
    }

    private fun isTrustedDownloadUrl(url: String): Boolean {
        val lower = url.lowercase()
        return lower.startsWith("https://github.com/") ||
            lower.startsWith("https://objects.githubusercontent.com/") ||
            lower.startsWith("https://release-assets.githubusercontent.com/")
    }

    private fun openConnectionFollowingRedirects(urlStr: String, accept: String, maxHops: Int = 6): HttpURLConnection {
        var current = urlStr
        repeat(maxHops) {
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15000
                readTimeout = 30000
                requestMethod = "GET"
                setRequestProperty("User-Agent", "RetailPOS-Owner-Android")
                setRequestProperty("Accept", accept)
            }
            val code = conn.responseCode
            if (code in 300..399) {
                val next = conn.getHeaderField("Location")
                conn.disconnect()
                if (next.isNullOrBlank() || !next.lowercase().startsWith("https://")) {
                    throw IllegalStateException("Invalid redirect during download")
                }
                current = next
            } else {
                return conn
            }
        }
        throw IllegalStateException("Too many redirects")
    }

    private fun startApkDownload(downloadUrl: String, fileName: String) {
        if (isDownloadingUpdate) return
        if (!isTrustedDownloadUrl(downloadUrl)) {
            callJs("window.onUpdateError && window.onUpdateError(${JSONObject.quote("Untrusted download URL blocked.")});")
            return
        }
        isDownloadingUpdate = true
        callJs("window.onUpdateProgress && window.onUpdateProgress(0, 0, 0);")

        Thread {
            var conn: HttpURLConnection? = null
            try {
                val updatesDir = File(cacheDir, "updates").apply { mkdirs() }
                updatesDir.listFiles()?.forEach { it.delete() }

                val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
                    .ifBlank { "RetailPOS-Owner-Update.apk" }
                val apkFile = File(updatesDir, if (safeName.endsWith(".apk", true)) safeName else "$safeName.apk")

                conn = openConnectionFollowingRedirects(downloadUrl, "application/octet-stream")
                if (conn.responseCode >= 400) {
                    throw IllegalStateException("Download failed (HTTP ${conn.responseCode})")
                }
                val totalBytes = conn.contentLengthLong
                var downloaded = 0L
                var lastPct = -1
                var lastEmit = 0L

                BufferedInputStream(conn.inputStream).use { input ->
                    FileOutputStream(apkFile).use { output ->
                        val buf = ByteArray(16384)
                        while (true) {
                            val n = input.read(buf)
                            if (n == -1) break
                            output.write(buf, 0, n)
                            downloaded += n
                            val now = System.currentTimeMillis()
                            val pct = if (totalBytes > 0) ((downloaded * 100) / totalBytes).toInt().coerceIn(0, 100) else -1
                            if ((pct != lastPct && now - lastEmit >= 180) || now - lastEmit >= 450) {
                                lastPct = pct
                                lastEmit = now
                                val dlKb = downloaded / 1024
                                val totKb = if (totalBytes > 0) totalBytes / 1024 else 0
                                callJs("window.onUpdateProgress && window.onUpdateProgress($pct, $dlKb, $totKb);")
                            }
                        }
                        output.flush()
                    }
                }

                if (!apkFile.exists() || apkFile.length() < 100_000L) {
                    apkFile.delete()
                    throw IllegalStateException("Downloaded APK appears incomplete.")
                }

                isDownloadingUpdate = false
                val finalKb = apkFile.length() / 1024
                callJs("window.onUpdateProgress && window.onUpdateProgress(100, $finalKb, $finalKb);")
                callJs("window.onUpdateReady && window.onUpdateReady();")

                runOnUiThread {
                    try {
                        val apkUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", apkFile)
                        val installIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(apkUri, "application/vnd.android.package-archive")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(installIntent)
                    } catch (e: Exception) {
                        callJs("window.onUpdateError && window.onUpdateError(${JSONObject.quote("Installer failed to open: ${e.message}")});")
                    }
                }
            } catch (e: Exception) {
                isDownloadingUpdate = false
                callJs("window.onUpdateError && window.onUpdateError(${JSONObject.quote(e.message ?: "Download failed")});")
            } finally {
                conn?.disconnect()
            }
        }.start()
    }

    inner class AndroidBridge {
        @JavascriptInterface fun getAppVersion(): String = getInstalledVersionName()

        @JavascriptInterface fun checkAppUpdate(manual: Boolean) {
            Thread {
                var conn: HttpURLConnection? = null
                try {
                    val currentVer = getInstalledVersionName()
                    conn = openConnectionFollowingRedirects(
                        "https://api.github.com/repos/tapasm569/RetailPos/releases/latest",
                        "application/vnd.github+json"
                    )
                    if (conn.responseCode >= 400) {
                        throw IllegalStateException("GitHub returned HTTP ${conn.responseCode}")
                    }
                    val body = conn.inputStream.bufferedReader().use { it.readText() }
                    val rel = JSONObject(body)
                    val latestVer = rel.optString("tag_name", "").removePrefix("v").removePrefix("V")
                    val updateAvailable = latestVer.isNotBlank() && compareSemver(latestVer, currentVer) > 0
                    val assets = rel.optJSONArray("assets") ?: JSONArray()
                    var apkUrl = ""
                    var apkName = ""
                    for (i in 0 until assets.length()) {
                        val a = assets.optJSONObject(i) ?: continue
                        val nm = a.optString("name", "")
                        if (nm.endsWith(".apk", ignoreCase = true)) {
                            apkUrl = a.optString("browser_download_url", "")
                            apkName = nm
                            break
                        }
                    }
                    val out = JSONObject().apply {
                        put("ok", true)
                        put("manual", manual)
                        put("currentVersion", currentVer)
                        put("latestVersion", latestVer)
                        put("updateAvailable", updateAvailable)
                        put("releaseNotes", rel.optString("body", "").take(700))
                        put("releaseUrl", rel.optString("html_url", "https://github.com/tapasm569/RetailPos/releases"))
                        put("downloadUrl", apkUrl)
                        put("fileName", apkName)
                    }
                    callJs("window.onUpdateCheckResult && window.onUpdateCheckResult(${JSONObject.quote(out.toString())});")
                } catch (e: Exception) {
                    val err = JSONObject().apply {
                        put("ok", false)
                        put("manual", manual)
                        put("error", e.message ?: "Update check failed")
                    }
                    callJs("window.onUpdateCheckResult && window.onUpdateCheckResult(${JSONObject.quote(err.toString())});")
                } finally {
                    conn?.disconnect()
                }
            }.start()
        }

        @JavascriptInterface fun downloadAndInstallApk(downloadUrl: String, fileName: String) = runOnUiThread {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
                pendingApkUrl = downloadUrl
                pendingApkName = fileName
                Toast.makeText(this@MainActivity, "Enable 'Allow from this source' to install updates", Toast.LENGTH_LONG).show()
                try {
                    val settingsIntent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName")
                    )
                    unknownSourcesLauncher.launch(settingsIntent)
                } catch (e: Exception) {
                    pendingApkUrl = null
                    pendingApkName = null
                    callJs("window.onUpdateError && window.onUpdateError(${JSONObject.quote("Cannot open install settings: ${e.message}")});")
                }
                return@runOnUiThread
            }
            startApkDownload(downloadUrl, fileName)
        }

        @JavascriptInterface fun openExternalUrl(url: String) = runOnUiThread {
            if (url.lowercase().startsWith("https://")) {
                try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {}
            }
        }

        @JavascriptInterface fun startGoogleSignIn() = runOnUiThread {
            val client = googleSignInClient ?: return@runOnUiThread callJs("window.onNativeGoogleError(${JSONObject.quote("Web Client ID missing.")});")
            googleSignInLauncher.launch(client.signInIntent)
        }
        @JavascriptInterface fun signOutGoogle() = runOnUiThread { googleSignInClient?.signOut() }
        @JavascriptInterface fun shareWhatsApp(phone: String, text: String) = runOnUiThread {
            val digits = phone.replace(Regex("[^0-9]"), "")
            val intl = if (digits.length == 10) "91$digits" else digits
            if (intl.isNotEmpty()) {
                val url = "https://api.whatsapp.com/send?phone=$intl&text=${Uri.encode(text)}"
                for (pkg in listOf("com.whatsapp", "com.whatsapp.w4b")) {
                    try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(pkg)); return@runOnUiThread } catch (_: Exception) {}
                }
                try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))); return@runOnUiThread } catch (_: Exception) {}
            } else {
                for (pkg in listOf("com.whatsapp", "com.whatsapp.w4b")) {
                    try {
                        val send = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, text)
                            setPackage(pkg)
                        }
                        startActivity(send); return@runOnUiThread
                    } catch (_: Exception) {}
                }
            }
            try {
                val fallback = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text) }
                startActivity(Intent.createChooser(fallback, "Share via"))
            } catch (_: Exception) {
                Toast.makeText(this@MainActivity, "No app available to share", Toast.LENGTH_SHORT).show()
            }
        }
        @JavascriptInterface fun printInvoicePdf(jobTitle: String) = runOnUiThread {
            try {
                val pm = getSystemService(Context.PRINT_SERVICE) as PrintManager
                val title = jobTitle.replace(Regex("[^a-zA-Z0-9_-]"), "_").ifBlank { "Invoice" }
                pm.print(title, webView.createPrintDocumentAdapter(title), PrintAttributes.Builder().build())
            } catch (e: Exception) {
                Toast.makeText(this@MainActivity, "Print failed: ${e.message}", Toast.LENGTH_SHORT).show()
            }
        }
        @JavascriptInterface fun copyText(text: String) = runOnUiThread {
            (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("RetailPOS", text))
        }
    }
}
