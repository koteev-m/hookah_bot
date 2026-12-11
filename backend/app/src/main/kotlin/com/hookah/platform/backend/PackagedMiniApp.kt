package com.hookah.platform.backend

import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.parseHeaderValue
import io.ktor.server.application.ApplicationCall
import io.ktor.server.http.content.LocalFileContent
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.head
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption

private val pathSegment = Regex("[A-Za-z0-9_][A-Za-z0-9_.-]*")
private val versionedAsset = Regex("assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\\.(js|css)")
private val qualityValue = Regex("0(?:\\.[0-9]{0,3})?|1(?:\\.0{0,3})?")
private val scriptAndStyleExtensions = setOf("js", "mjs", "css")
private const val IMMUTABLE_ASSET = "public, max-age=31536000, immutable"

internal fun Route.packagedMiniApp(directory: File) {
    val root = directory.canonicalFile
    val inventory = root.resolve(".miniapp-versioned-assets")
    val versioned =
        if (inventory.safeRegularFile()) inventory.readLines().filter(versionedAsset::matches).toSet() else emptySet()
    get("/") { call.packagedFile(root, emptyList(), headersOnly = false) }
    head("/") { call.packagedFile(root, emptyList(), headersOnly = true) }
    get("{path...}") { call.packagedFile(root, call.pathParameters.getAll("path").orEmpty(), false, versioned) }
    head("{path...}") { call.packagedFile(root, call.pathParameters.getAll("path").orEmpty(), true, versioned) }
}

private fun File.safeRegularFile(): Boolean =
    Files.isRegularFile(toPath(), LinkOption.NOFOLLOW_LINKS) && canonicalFile == this

private fun encodingQualities(headers: List<String>): Map<String, Double> {
    val qualities = mutableMapOf<String, Double>()
    for (value in headers.flatMap { it.split(',') }) {
        val item = value.split(';', limit = 2)
        val coding = item[0].trim().lowercase()
        val parameter = item.getOrNull(1)
        val quality =
            if (parameter == null) {
                1.0
            } else {
                val parts = parameter.split('=', limit = 2).map { it.trim() }
                val parsed = parts.getOrNull(1)?.takeIf { qualityValue.matches(it) }?.toDouble()
                if (parts[0].equals("q", ignoreCase = true)) parsed ?: 0.0 else 0.0
            }
        qualities.merge(coding, quality, ::minOf)
    }
    return qualities
}

private fun preferredCoding(
    headers: List<String>,
    available: Set<String>,
): String? {
    val quality = encodingQualities(headers)
    val wildcard = quality["*"]
    // Identity is an acceptable fallback unless refused, and competes by weight when explicitly listed.
    val identity = quality["identity"] ?: if (wildcard == 0.0) 0.0 else Double.MIN_VALUE
    return listOf(
        "br" to (quality["br"] ?: wildcard ?: 0.0),
        "gzip" to (quality["gzip"] ?: wildcard ?: 0.0),
        "identity" to identity,
    ).filter { it.first in available && it.second > 0.0 }.maxByOrNull { it.second }?.first
}

private suspend fun ApplicationCall.packagedFile(
    root: File,
    path: List<String>,
    headersOnly: Boolean,
    versioned: Set<String> = emptySet(),
) {
    val name = path.lastOrNull().orEmpty()
    if (path.any { !pathSegment.matches(it) } || name.endsWith(".br", true) || name.endsWith(".gz", true)) {
        missingPackagedFile()
        return
    }

    val relative = path.joinToString("/")
    val requested = root.resolve(relative)
    val extension = name.substringAfterLast('.', "").lowercase()
    val staticRequest = path.firstOrNull() == "assets" || extension in scriptAndStyleExtensions
    val file =
        when {
            requested.safeRegularFile() -> requested
            staticRequest -> {
                missingPackagedFile()
                return
            }
            else -> root.resolve("index.html")
        }
    if (!file.safeRegularFile()) {
        missingPackagedFile()
        return
    }

    val type = LocalFileContent(file).contentType
    if (relative !in versioned) {
        response.header(HttpHeaders.CacheControl, "no-cache")
        respondPackagedFile(file, type, headersOnly)
        return
    }

    val representations =
        buildMap {
            put("identity", file)
            val gzip = file.resolveSibling(file.name + ".gz")
            val brotli = file.resolveSibling(file.name + ".br")
            if (gzip.safeRegularFile()) put("gzip", gzip)
            if (brotli.safeRegularFile()) put("br", brotli)
        }
    response.headers.append(HttpHeaders.Vary, HttpHeaders.AcceptEncoding)
    val coding = preferredCoding(request.headers.getAll(HttpHeaders.AcceptEncoding).orEmpty(), representations.keys)
    if (coding == null) {
        response.header(HttpHeaders.CacheControl, "no-store")
        respond(HttpStatusCode.NotAcceptable)
        return
    }

    if (representations.size == 3) {
        val etag = "\"$name-$coding\""
        response.header(HttpHeaders.CacheControl, IMMUTABLE_ASSET)
        // Weak validators also work across rebuilds with different encoder versions for the same release asset.
        response.header(HttpHeaders.ETag, "W/$etag")
        val validators = request.headers.getAll(HttpHeaders.IfNoneMatch).orEmpty().flatMap { parseHeaderValue(it) }
        if (validators.any { it.value == "*" || it.value.removePrefix("W/") == etag }) {
            respond(HttpStatusCode.NotModified)
            return
        }
    } else {
        response.header(HttpHeaders.CacheControl, "no-cache")
    }
    if (coding != "identity") response.header(HttpHeaders.ContentEncoding, coding)
    respondPackagedFile(representations.getValue(coding), type, headersOnly)
}

private suspend fun ApplicationCall.missingPackagedFile() {
    response.header(HttpHeaders.CacheControl, "no-store")
    respond(HttpStatusCode.NotFound)
}

private suspend fun ApplicationCall.respondPackagedFile(
    file: File,
    type: ContentType,
    headersOnly: Boolean,
) {
    if (headersOnly) {
        respond(
            object : OutgoingContent.NoContent() {
                override val status = HttpStatusCode.OK
                override val contentType = type
                override val contentLength = file.length()
            },
        )
    } else {
        respond(LocalFileContent(file, type))
    }
}
