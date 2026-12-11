package app.cutlyra.editor.export

/**
 * Bounded in-flight frame budget for the export encoder.
 *
 * `Transformer.Builder.experimentalSetMaxFramesInEncoder` (media3 1.11.0,
 * `@ExperimentalApi`) limits how many video frames may sit between the
 * encoder input surface and the release of their output buffers. The default
 * is unlimited (`C.INDEX_UNSET`), and `androidx/media#2342` recommends
 * 4..16 as the experimentally useful range: lower values use less memory but
 * can starve the encoder and slow the export.
 *
 * On the POCO M4 Pro 5G (`c2.mtk.avc.encoder`) an unbounded 1600x720 export
 * of a 41 s two-clip timeline let the codec output stash grow to its 400
 * buffer ceiling while GL memory climbed from 276 MB to 745 MB, and the
 * process was then killed externally before media3 could report an error.
 * A 480p export of the same timeline completed. The budget is therefore
 * applied from 960 px long edge upward, where each in-flight frame costs
 * multiple megabytes of RGBA/codec memory, and left generous for SD output
 * where the same frame count costs a fraction of that.
 */
object EncoderFrameBudget {
    /** media3 rejects non-positive values; keep the floor above that. */
    const val MIN_FRAMES = 2

    /** Upper bound recommended by androidx/media#2342. */
    const val MAX_FRAMES = 16

    /** HD and above: the smallest useful bound — measured on the POCO. */
    const val HD_FRAMES = 4

    /** SD: many small frames are cheap, so throughput is preferred. */
    const val SD_FRAMES = 16

    /** Long edge, in pixels, up to which output counts as SD. */
    const val SD_LONG_EDGE = 960

    /**
     * In-flight encoder frame bound for an output of [width]x[height].
     *
     * Unknown/zero geometry takes the conservative HD bound rather than
     * leaving the encoder unbounded.
     */
    fun framesFor(width: Int, height: Int): Int {
        if (width <= 0 || height <= 0) return HD_FRAMES
        val longEdge = maxOf(width, height)
        return if (longEdge <= SD_LONG_EDGE) SD_FRAMES else HD_FRAMES
    }
}
