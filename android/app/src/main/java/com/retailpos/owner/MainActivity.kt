package com.retailpos.owner

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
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
import androidx.webkit.WebViewAssetLoader
import com.google.android.gms.auth.api.signin.GoogleSignIn
import com.google.android.gms.auth.api.signin.GoogleSignInClient
import com.google.android.gms.auth.api.signin.GoogleSignInOptions
import com.google.android.gms.common.api.ApiException
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private var googleSignInClient: GoogleSignInClient? = null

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

    inner class AndroidBridge {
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
