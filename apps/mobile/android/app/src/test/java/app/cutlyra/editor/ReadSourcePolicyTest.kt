package app.cutlyra.editor

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * D-026 pinned at its decision point: which source references a native method
 * may even attempt to read.
 *
 * `resolveReadableSource` is the only gate in front of `WhisperTranscriber` and
 * `BackupArchive.import`. Before the fix both read whatever string the JS layer
 * passed; now `content://` passes (picker grants) and `file://`/bare paths must
 * survive `fileFromNativeUri`'s root confinement, while every other scheme is
 * refused before any I/O. That last part is what this suite locks down — it
 * needs no Android runtime, unlike the confinement check itself.
 */
class ReadSourcePolicyTest {
    private fun classify(raw: String?) = ReadSourcePolicy.classify(raw)

    @Test
    fun the_picker_grant_is_the_one_accepted_content_reference() {
        assertEquals(
            ReadSourcePolicy.Kind.CONTENT,
            classify("content://com.android.providers.media.documents/document/video%3A42"),
        )
        assertEquals(
            ReadSourcePolicy.Kind.CONTENT,
            classify("CONTENT://com.example/video/1"),
        )
        assertEquals(
            ReadSourcePolicy.Kind.CONTENT,
            classify("  content://com.android.externalstorage.documents/document/primary%3AMovies  "),
        )
    }

    @Test
    fun file_uris_and_bare_paths_must_reach_the_root_confinement_check() {
        assertEquals(ReadSourcePolicy.Kind.FILE_PATH, classify("file:///data/user/0/app.cutlyra.editor/files/a.mp4"))
        assertEquals(ReadSourcePolicy.Kind.FILE_PATH, classify("FILE:///data/user/0/x/y.m4a"))
        assertEquals(ReadSourcePolicy.Kind.FILE_PATH, classify("/data/user/0/app.cutlyra.editor/files/a.mp4"))
        assertEquals(ReadSourcePolicy.Kind.FILE_PATH, classify("./relative/path.mp4"))
        assertEquals(ReadSourcePolicy.Kind.FILE_PATH, classify("relative/path.mp4"))
        // A relative path whose colon comes after the first slash is still a
        // path, not a scheme.
        assertEquals(ReadSourcePolicy.Kind.FILE_PATH, classify("media/2026:01/clip.mp4"))
    }

    @Test
    fun every_other_scheme_is_refused_before_any_read() {
        for (rejected in listOf(
            "http://example.com/a.mp4",
            "https://example.com/a.mp4",
            "javascript:alert(1)",
            "data:text/plain;base64,SGk=",
            "ftp://example.com/a.mp4",
            "android.resource://app.cutlyra.editor/raw/x",
            "intent://scan/#Intent;scheme=zxing;end",
        )) {
            assertEquals(
                "must refuse $rejected",
                ReadSourcePolicy.Kind.REJECT,
                classify(rejected),
            )
        }
    }

    @Test
    fun empty_or_missing_sources_are_refused() {
        assertEquals(ReadSourcePolicy.Kind.REJECT, classify(null))
        assertEquals(ReadSourcePolicy.Kind.REJECT, classify(""))
        assertEquals(ReadSourcePolicy.Kind.REJECT, classify("   "))
        assertEquals(ReadSourcePolicy.Kind.REJECT, classify("\t\n"))
    }

    @Test
    fun a_leading_colon_is_not_a_scheme_separator() {
        // A leading ':' cannot start a scheme, so these are path candidates,
        // not URIs. They are not "accepted": fileFromNativeUri confines them to
        // the app's own roots and returns null for anything that does not
        // exist there, which the callers turn into PERMISSION_DENIED.
        assertEquals(ReadSourcePolicy.Kind.FILE_PATH, classify(":weird/path.mp4"))
        assertEquals(ReadSourcePolicy.Kind.FILE_PATH, classify(":"))
    }

    @Test
    fun duplicate_slashes_and_traversal_do_not_change_the_classification() {
        // Traversal is confined downstream (fileFromNativeUri); the policy must
        // not "helpfully" accept it as something else.
        assertEquals(
            ReadSourcePolicy.Kind.FILE_PATH,
            classify("file:///data/user/0/app.cutlyra.editor/files/../../databases/x"),
        )
        assertEquals(
            ReadSourcePolicy.Kind.FILE_PATH,
            classify("////data////user////0////x"),
        )
        assertEquals(
            ReadSourcePolicy.Kind.CONTENT,
            classify("content://com.example//../etc/passwd"),
        )
    }
}
