package com.hookah.platform.backend

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import io.ktor.client.request.get
import io.ktor.client.request.head
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import io.ktor.client.statement.readRawBytes
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import kotlin.io.path.createTempDirectory
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MiniAppRoutesTest {
    @Test
    fun `miniapp root proxies to configured dev server`() =
        withMiniAppDevServer { devServerUrl ->
            testApplication {
                environment {
                    config =
                        MapApplicationConfig(
                            "db.jdbcUrl" to "",
                            "miniapp.devServerUrl" to devServerUrl,
                        )
                }
                application { module() }

                val response = client.get("/miniapp/")
                assertEquals(HttpStatusCode.OK, response.status)
                assertTrue(response.bodyAsText().contains("Vite Mini App /miniapp/index.html"))
            }
        }

    @Test
    fun `miniapp path without trailing slash redirects to root`() =
        withMiniAppDevServer { devServerUrl ->
            testApplication {
                environment {
                    config =
                        MapApplicationConfig(
                            "db.jdbcUrl" to "",
                            "miniapp.devServerUrl" to devServerUrl,
                        )
                }
                application { module() }

                val noRedirectClient =
                    createClient {
                        followRedirects = false
                    }
                val response = noRedirectClient.get("/miniapp")
                assertEquals(HttpStatusCode.Found, response.status)
                assertEquals("/miniapp/", response.headers[HttpHeaders.Location])
            }
        }

    @Test
    fun `miniapp dev proxy keeps index and vite asset paths`() =
        withMiniAppDevServer { devServerUrl ->
            testApplication {
                environment {
                    config =
                        MapApplicationConfig(
                            "db.jdbcUrl" to "",
                            "miniapp.devServerUrl" to devServerUrl,
                        )
                }
                application { module() }

                val index = client.get("/miniapp/index.html")
                assertEquals(HttpStatusCode.OK, index.status)
                assertTrue(index.bodyAsText().contains("Vite Mini App /miniapp/index.html"))

                val viteClient = client.get("/miniapp/@vite/client")
                assertEquals(HttpStatusCode.OK, viteClient.status)
                assertTrue(viteClient.bodyAsText().contains("Vite Mini App /miniapp/@vite/client"))

                val source = client.get("/miniapp/src/main.ts")
                assertEquals(HttpStatusCode.OK, source.status)
                assertTrue(source.bodyAsText().contains("Vite Mini App /miniapp/src/main.ts"))
            }
        }

    @Test
    fun `miniapp root serves static index when static dir is configured`() {
        val staticDir = createTempDirectory("miniapp-static").toFile()
        try {
            File(staticDir, "index.html").writeText("<!doctype html><title>Static Mini App</title>")
            val assetsDir = File(staticDir, "assets").apply { mkdirs() }
            File(assetsDir, "app.js").writeText("console.log('static miniapp asset')")

            testApplication {
                environment {
                    config =
                        MapApplicationConfig(
                            "db.jdbcUrl" to "",
                            "miniapp.staticDir" to staticDir.absolutePath,
                        )
                }
                application { module() }

                val response = client.get("/miniapp/")
                assertEquals(HttpStatusCode.OK, response.status)
                assertTrue(response.bodyAsText().contains("Static Mini App"))

                val index = client.get("/miniapp/index.html")
                assertEquals(HttpStatusCode.OK, index.status)
                assertTrue(index.bodyAsText().contains("Static Mini App"))

                val asset = client.get("/miniapp/assets/app.js")
                assertEquals(HttpStatusCode.OK, asset.status)
                assertTrue(asset.bodyAsText().contains("static miniapp asset"))
            }
        } finally {
            staticDir.deleteRecursively()
        }
    }

    @Test
    fun `versioned assets negotiate encodings and use representation specific validators`() =
        withPackagedAssets { root, asset, bytes ->
            testApplication {
                environment { config = miniAppStaticConfig(root) }
                application { module() }
                val url = "/miniapp/assets/${asset.name}"
                val compressed =
                    listOf("gzip", "br").associateWith {
                        File(asset.parentFile, asset.name + if (it == "gzip") ".gz" else ".br").readBytes()
                    }
                val expected =
                    listOf(
                        null to null,
                        "" to null,
                        "zstd" to null,
                        "gzip, br" to "br",
                        "GZip;q=0.8, br;q=0.4" to "gzip",
                        "br;q=0, gzip;q=0.1" to "gzip",
                        "identity;q=0.8, gzip;q=0.3" to null,
                        "gzip;q=0, *;q=0.4" to "br",
                        "gzip;q=0, br;q=0" to null,
                        "gzip;q=0, *;q=0" to "406",
                        "br;q=0, gzip;q=0, identity;q=0" to "406",
                        "gzip;q=1.001" to null,
                    )
                for ((headerValue, coding) in expected) {
                    val response =
                        client.get(
                            url,
                        ) { if (headerValue != null) header(HttpHeaders.AcceptEncoding, headerValue) }
                    val head =
                        client.head(
                            url,
                        ) { if (headerValue != null) header(HttpHeaders.AcceptEncoding, headerValue) }
                    val vary =
                        response.headers.getAll(
                            HttpHeaders.Vary,
                        ).orEmpty().flatMap { it.split(',') }.map { it.trim() }
                    assertTrue(vary.any { it.equals("Origin", ignoreCase = true) }, "Vary Origin for $headerValue")
                    assertTrue(
                        vary.any { it.equals("Accept-Encoding", ignoreCase = true) },
                        "Vary Accept-Encoding for $headerValue",
                    )
                    if (coding == "406") {
                        assertEquals(HttpStatusCode.NotAcceptable, response.status, headerValue)
                        assertEquals(response.status, head.status)
                        assertEquals("no-store", response.headers[HttpHeaders.CacheControl])
                        continue
                    }
                    val body = compressed[coding] ?: bytes
                    assertEquals(HttpStatusCode.OK, response.status, headerValue)
                    assertEquals(response.status, head.status)
                    assertEquals(coding, response.headers[HttpHeaders.ContentEncoding], headerValue)
                    assertEquals(coding, head.headers[HttpHeaders.ContentEncoding], headerValue)
                    assertEquals(body.size.toString(), response.headers[HttpHeaders.ContentLength], headerValue)
                    assertEquals(body.size.toString(), head.headers[HttpHeaders.ContentLength], headerValue)
                    assertEquals(response.headers[HttpHeaders.ContentType], head.headers[HttpHeaders.ContentType])
                    assertTrue(response.headers[HttpHeaders.ContentType].orEmpty().contains("javascript"))
                    assertEquals("public, max-age=31536000, immutable", response.headers[HttpHeaders.CacheControl])
                    assertContentEquals(body, response.readRawBytes())
                    assertContentEquals(byteArrayOf(), head.readRawBytes())
                }
                assertContentEquals(bytes, GZIPInputStream(compressed.getValue("gzip").inputStream()).readBytes())
                val gzipTag = client.get(url) { header(HttpHeaders.AcceptEncoding, "gzip") }.headers[HttpHeaders.ETag]!!
                val conditional =
                    client.head(url) {
                        header(HttpHeaders.AcceptEncoding, "gzip")
                        header(HttpHeaders.IfNoneMatch, "\"old\", ${gzipTag.removePrefix("W/")}")
                    }
                assertEquals(HttpStatusCode.NotModified, conditional.status)
                assertEquals(gzipTag, conditional.headers[HttpHeaders.ETag])
                assertEquals("public, max-age=31536000, immutable", conditional.headers[HttpHeaders.CacheControl])
                assertContentEquals(byteArrayOf(), conditional.readRawBytes())
                val identity =
                    client.get(url) {
                        header(HttpHeaders.AcceptEncoding, "identity")
                        header(HttpHeaders.IfNoneMatch, gzipTag)
                    }
                assertEquals(HttpStatusCode.OK, identity.status)
                assertNotEquals(gzipTag, identity.headers[HttpHeaders.ETag])
                assertContentEquals(bytes, identity.readRawBytes())
            }
        }

    @Test
    fun `packaged html revalidates and missing assets never use the html fallback`() =
        withPackagedAssets { root, asset, _ ->
            File(asset.parentFile, "arbitrary-ABCDef12.css").writeText("body {}")
            File(asset.parentFile, "arbitrary-ABCDef12.css.gz").writeText("unlisted")
            File(asset.parentFile, "arbitrary-ABCDef12.css.br").writeText("unlisted")
            File(asset.parentFile, "pdf.worker.min-ABCDef12.mjs").writeText("export {}")
            val outside = Files.createTempFile("miniapp-outside", ".js")
            try {
                Files.createSymbolicLink(File(asset.parentFile, "outside.js").toPath(), outside)
                testApplication {
                    environment { config = miniAppStaticConfig(root) }
                    application { module() }
                    for (path in listOf(
                        "/miniapp/",
                        "/miniapp/index.html",
                        "/miniapp/venue/deep-link?startapp=table-example&path=assets",
                    )) {
                        val index = client.get(path) { header(HttpHeaders.IfNoneMatch, "\"prior-index\"") }
                        val head = client.head(path)
                        assertEquals(HttpStatusCode.OK, index.status)
                        assertEquals(index.status, head.status)
                        assertTrue(index.bodyAsText().contains("Packaged Mini App"))
                        assertEquals("no-cache", index.headers[HttpHeaders.CacheControl])
                        assertEquals("no-cache", head.headers[HttpHeaders.CacheControl])
                        assertEquals(index.headers[HttpHeaders.ContentLength], head.headers[HttpHeaders.ContentLength])
                        assertContentEquals(byteArrayOf(), head.readRawBytes())
                    }
                    for (path in listOf(
                        "missing-OLDHASH1.js",
                        "removed.css",
                        "removed.mjs",
                        "missing/child",
                        "outside.js",
                        "${asset.name}.gz",
                        "${asset.name}.br",
                        "%2e%2e%2findex.html",
                    )) {
                        val response = client.get("/miniapp/assets/$path")
                        assertEquals(HttpStatusCode.NotFound, response.status, path)
                        assertEquals("no-store", response.headers[HttpHeaders.CacheControl], path)
                        assertNull(response.headers[HttpHeaders.ETag], path)
                        assertTrue(!response.bodyAsText().contains("Packaged Mini App"), path)
                    }
                    for (name in listOf("arbitrary-ABCDef12.css", "pdf.worker.min-ABCDef12.mjs")) {
                        val response =
                            client.get(
                                "/miniapp/assets/$name",
                            ) { header(HttpHeaders.AcceptEncoding, "gzip, br") }
                        assertEquals(HttpStatusCode.OK, response.status)
                        assertEquals("no-cache", response.headers[HttpHeaders.CacheControl])
                        assertNull(response.headers[HttpHeaders.ContentEncoding])
                    }
                    assertEquals(HttpStatusCode.NotFound, client.get("/miniapp/.miniapp-versioned-assets").status)
                    val denied = client.get("/api/guest/catalog") { header(HttpHeaders.AcceptEncoding, "gzip, br") }
                    assertEquals(HttpStatusCode.Unauthorized, denied.status)
                    assertNull(denied.headers[HttpHeaders.ContentEncoding])
                    assertTrue(denied.headers[HttpHeaders.CacheControl]?.contains("immutable") != true)
                }
            } finally {
                Files.deleteIfExists(outside)
            }
        }

    @Test
    fun `an incomplete package only negotiates available representations and never uses immutable caching`() =
        withPackagedAssets { root, asset, bytes ->
            Files.delete(File(asset.parentFile, "${asset.name}.br").toPath())
            testApplication {
                environment { config = miniAppStaticConfig(root) }
                application { module() }
                val url = "/miniapp/assets/${asset.name}"
                val gzip = client.get(url) { header(HttpHeaders.AcceptEncoding, "br, gzip;q=0.5, identity;q=0") }
                assertEquals(HttpStatusCode.OK, gzip.status)
                assertEquals("gzip", gzip.headers[HttpHeaders.ContentEncoding])
                assertEquals("no-cache", gzip.headers[HttpHeaders.CacheControl])
                assertNull(gzip.headers[HttpHeaders.ETag])
                assertContentEquals(bytes, GZIPInputStream(gzip.readRawBytes().inputStream()).readBytes())
                val denied = client.get(url) { header(HttpHeaders.AcceptEncoding, "br, identity;q=0") }
                assertEquals(HttpStatusCode.NotAcceptable, denied.status)
                assertEquals("no-store", denied.headers[HttpHeaders.CacheControl])
            }
        }

    private fun miniAppStaticConfig(root: File) =
        MapApplicationConfig(
            "app.env" to "test",
            "api.session.jwtSecret" to "test-secret",
            "db.jdbcUrl" to "",
            "miniapp.staticDir" to root.absolutePath,
        )

    private fun withPackagedAssets(block: (File, File, ByteArray) -> Unit) {
        val root = createTempDirectory("miniapp-release-assets").toFile()
        try {
            File(root, "index.html").writeText("<!doctype html><title>Packaged Mini App</title>")
            val folder = File(root, "assets").apply { mkdir() }
            val asset = File(folder, "index-ABCDef12.js")
            File(root, ".miniapp-versioned-assets").writeText("assets/${asset.name}\n")
            val bytes = "console.log('Проверка')".toByteArray()
            asset.writeBytes(bytes)
            GZIPOutputStream(File(folder, "${asset.name}.gz").outputStream()).use { it.write(bytes) }
            File(folder, "${asset.name}.br").writeBytes(byteArrayOf(14, 21, 37))
            block(root, asset, bytes)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun `maintenance keeps operator reads and static assets readable without granting an api session`() {
        val staticDir = createTempDirectory("miniapp-maintenance-static").toFile()
        try {
            File(staticDir, "index.html").writeText("<!doctype html><title>Maintenance Static Mini App</title>")
            testApplication {
                environment {
                    config =
                        MapApplicationConfig(
                            "app.env" to "test",
                            "api.session.jwtSecret" to "test-secret",
                            "db.jdbcUrl" to "",
                            "miniapp.staticDir" to staticDir.absolutePath,
                            "telegram.trafficPolicy" to "PRODUCT",
                            "staging.maintenance.mode" to "V126_SMOKE",
                            "staging.maintenance.allowedUserIds" to "1234",
                            "staging.maintenance.allowedChatIds" to "1234",
                        )
                }
                application { module() }

                assertEquals(HttpStatusCode.OK, client.get("/health").status)
                assertEquals(HttpStatusCode.OK, client.get("/version").status)
                assertEquals(HttpStatusCode.OK, client.get("/miniapp/").status)
                assertEquals(HttpStatusCode.ServiceUnavailable, client.get("/api/guest/_ping").status)
            }
        } finally {
            staticDir.deleteRecursively()
        }
    }

    private fun withMiniAppDevServer(block: (String) -> Unit) {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            exchange.respondHtml("<!doctype html><title>Vite Mini App ${exchange.requestURI.path}</title>")
        }
        server.start()
        try {
            block("http://127.0.0.1:${server.address.port}")
        } finally {
            server.stop(0)
        }
    }

    private fun HttpExchange.respondHtml(body: String) {
        val bytes = body.toByteArray()
        responseHeaders.add("Content-Type", "text/html; charset=utf-8")
        sendResponseHeaders(200, bytes.size.toLong())
        responseBody.use { output ->
            output.write(bytes)
        }
    }
}
