package app.cutlyra.editor

/**
 * Which kinds of source reference a native method may even attempt to read.
 *
 * D-026: `transcribe` and `importArchive` took whatever URI/path the JS layer
 * handed them and read it. The only legitimate producer is the WebView's own
 * picker, which yields a `content://` grant. Everything else a compromised or
 * buggy JS layer could pass — `/data/data/<other app>/…`, `/sdcard/…`,
 * `http://…`, `javascript:…` — used to reach `File`/`ContentResolver` calls.
 *
 * Two decisions live here, and only two, because only these can be stated
 * without a `Context`:
 *
 *  - `CONTENT`: a `content://` reference. It still has to be *granted*, and
 *    that check belongs to `ContentResolver` at read time.
 *  - `FILE_PATH`: a `file://` URI or a bare path. Confinement to the app's own
 *    roots is `fileFromNativeUri`'s job; this only says the confinement check
 *    must run.
 *  - `REJECT`: any other scheme (`http`, `javascript`, `data`, …), an empty
 *    value, or something that does not parse as a reference at all.
 *
 * Pure on purpose: this file exists so the branch that decides *whether* an
 * untrusted value is read can be unit-tested without an Android runtime.
 */
internal object ReadSourcePolicy {
    enum class Kind {
        CONTENT,
        FILE_PATH,
        REJECT,
    }

    fun classify(raw: String?): Kind {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return Kind.REJECT
        val colon = trimmed.indexOf(':')
        val slash = trimmed.indexOf('/')
        // No scheme at all, or the first slash comes before the first colon:
        // a bare (possibly relative) path, which must still be confined.
        if (colon <= 0 || (slash in 0 until colon)) return Kind.FILE_PATH
        return when (trimmed.substring(0, colon).lowercase()) {
            "content" -> Kind.CONTENT
            "file" -> Kind.FILE_PATH
            else -> Kind.REJECT
        }
    }
}
