package app.cutlyra.editor.export

import android.content.Context
import android.media.MediaCodecInfo
import android.os.Handler
import android.os.Looper
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EncoderSelector
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.export.audio.ProcessedAudioExport
import app.cutlyra.editor.media.MediaProbe
import java.io.File
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * EDL -> hardware-encoded MP4 (plan M9 "Both" items 5-7): progress +
 * cancellation, a defensive hardware->software retry on `ExportException`
 * (`08` §8's documented device-specific `ExportException`/MediaCodec
 * failures, `androidx/media#1504`/`#2751`), and an output-integrity
 * re-probe before declaring success. Structurally mirrors M4's
 * `ProxyTranscoder` (same main-`Looper` requirement — see that file's doc
 * comment — same sealed-`Event`-callback shape) but drives a multi-sequence
 * `Composition` (`EdlToComposition`) through `Transformer.start(Composition,
 * String)` instead of a single-item transcode.
 *
 * Single-export-at-a-time by design (matches `packages/native-bridge/src/
 * types.ts`'s `ExportProgress`, which — unlike `ProxyProgress` — carries no
 * id to disambiguate concurrent exports): `activeTransformer`/
 * `activeMainHandler` are object-level state, not per-call. A second
 * `start()` while one is already running throws rather than silently
 * clobbering the first.
 */
object Media3Exporter {
    private const val PROGRESS_POLL_INTERVAL_MS = 250L

    /** Sentinel: do not call `experimentalSetMaxFramesInEncoder` at all;
     *  media3 then renders output frames automatically. */
    private const val UNBOUNDED_ENCODER_FRAMES = 0

    private fun diagnosticMessage(error: Throwable, fallback: String): String {
        var current: Throwable? = error
        while (current != null) {
            val message = current.message?.trim()
            if (!message.isNullOrEmpty()) return message
            current = current.cause
        }
        return "$fallback (${error.javaClass.simpleName})"
    }

    /** Software-codec name prefixes on Android's `MediaCodecList` — the
     * standard signature (no dedicated `isSoftwareOnly()` API existed before
     * API 29's `MediaCodecInfo.isSoftwareOnly()`, which IS available at our
     * `minSdk` 29 floor and is what `SoftwareOnlyEncoderSelector` actually
     * uses below; the name-prefix comment is kept only as a human-readable
     * cross-check). */
    private class SoftwareOnlyEncoderSelector : EncoderSelector {
        override fun selectEncoderInfos(mimeType: String): com.google.common.collect.ImmutableList<MediaCodecInfo> {
            val all = EncoderSelector.DEFAULT.selectEncoderInfos(mimeType)
            val softwareOnly = all.filter { it.isSoftwareOnly }
            return com.google.common.collect.ImmutableList.copyOf(
                softwareOnly.ifEmpty { all }, // no software encoder for this mime: fall back to the default list
            )
        }
    }

    sealed interface Event {
        data class Progress(val fraction: Float) : Event
        data class Done(val outputFile: File, val durationMs: Long, val fileSizeBytes: Long) : Event
        data class Error(val message: String) : Event
    }

    private var activeTransformer: Transformer? = null
    private var activeMainHandler: Handler? = null
    /** Set by [cancel]; stops the encoder, the software retry tier, and
     *  removes this export's temporary output. Reset on the next start. */
    private var cancelRequested = false
    /** The file the live export writes, so [cancel] can remove it. */
    private var activeOutputFile: File? = null
    /** True while the denoising pre-pass runs, before media3 sees anything. */
    private var preparing = false
    /** Cooperative cancellation for the pre-pass (media3 has no handle yet). */
    private var prepareCancelled = false
    /** Single background thread for the denoising pre-pass; never the main one. */
    private val prepareExecutor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "cutlyra-processed-audio")
    }

    /** Share of the progress bar the pre-pass occupies. Exports without noise
     *  reduction still report from this offset, so the bar never jumps back. */
    private const val PREPARE_PROGRESS_SHARE = 0.25f

    fun start(
        context: Context,
        edl: Edl,
        outputFile: File,
        /** Preview-rendered text/caption images (round 37) — see
         *  `PrerenderedOverlay`. Empty ⇒ the native Spannable fallback. */
        overlayFrames: List<PrerenderedOverlay.Frame> = emptyList(),
        onEvent: (Event) -> Unit,
    ) {
        val mainHandler = Handler(Looper.getMainLooper())
        mainHandler.post {
            if (activeTransformer != null || preparing) {
                onEvent(Event.Error("an export is already in progress"))
                return@post
            }
            preparing = true
            prepareCancelled = false
            cancelRequested = false
            // Noise reduction has to be rendered BEFORE the composition is
            // built: it is a whole-clip spectral pass over decoded PCM, not a
            // streaming AudioProcessor, and each finished WAV becomes an
            // audio-only item. A failure here fails the export (fail-closed)
            // rather than exporting untreated audio.
            prepareExecutor.execute {
                val artifacts = try {
                    ProcessedAudioExport.renderForEdl(
                        context = context,
                        edl = edl,
                        ticksPerSecond = edl.meta.ticksPerSecond,
                        cancellation = object : DenoiseCancellation {
                            override fun isCancelled(): Boolean = prepareCancelled
                        },
                        onProgress = { fraction ->
                            mainHandler.post {
                                if (preparing) {
                                    onEvent(
                                        Event.Progress((fraction * PREPARE_PROGRESS_SHARE).toFloat()),
                                    )
                                }
                            }
                        },
                    )
                } catch (cancelled: CancellationException) {
                    mainHandler.post {
                        preparing = false
                        onEvent(Event.Error("export cancelled"))
                    }
                    return@execute
                } catch (unsupported: ExportUnsupportedException) {
                    mainHandler.post {
                        preparing = false
                        onEvent(
                            Event.Error(
                                diagnosticMessage(
                                    unsupported,
                                    "noise reduction could not be applied",
                                ),
                            ),
                        )
                    }
                    return@execute
                } catch (error: Exception) {
                    android.util.Log.e("cutlyra-export", "processed-audio preparation failed", error)
                    mainHandler.post {
                        preparing = false
                        onEvent(Event.Error(diagnosticMessage(error, "noise reduction failed")))
                    }
                    return@execute
                }
                mainHandler.post {
                    preparing = false
                    if (prepareCancelled) {
                        // Cancelled between the last artifact and the
                        // composition: Media3 will never read them.
                        ProcessedAudioExport.releaseArtifacts(artifacts)
                        onEvent(Event.Error("export cancelled"))
                        return@post
                    }
                    beginExport(
                        context = context,
                        edl = edl,
                        outputFile = outputFile,
                        overlayFrames = overlayFrames,
                        processedAudio = artifacts,
                        mainHandler = mainHandler,
                        onEvent = onEvent,
                    )
                }
            }
        }
    }

    private fun beginExport(
        context: Context,
        edl: Edl,
        outputFile: File,
        overlayFrames: List<PrerenderedOverlay.Frame>,
        processedAudio: Map<String, ProcessedAudioExport.Artifact>,
        mainHandler: Handler,
        onEvent: (Event) -> Unit,
    ) {
        // The artifacts stay pinned for exactly as long as Media3 reads them:
        // released on this export's single terminal event (done or error,
        // through both encoder tiers), never earlier.
        val report: (Event) -> Unit = { event ->
            if (event is Event.Done || event is Event.Error) {
                ProcessedAudioExport.releaseArtifacts(processedAudio)
                // Same terminal point as the artifact release above: the
                // Transformer is done starting frames, and the software/
                // hardware retry tier reuses the Composition (not the
                // report gate), so no later event below can be a retry
                // that still needs these bitmaps. Full-size RGBA overlay
                // frames are 4.6 MB (720p) to ~14 MB (1080p) EACH in the
                // native heap and nothing in this path recycled them:
                // on-device, a ~17 s caption-bearing export left the main
                // process at >1 GB PSS with a 162 MB native heap after
                // returning to the editor, and LMK killed the background
                // process minutes later (`dumpsys activity exit-info`
                // reason=3 LOW_MEMORY, twice). Release them deterministically
                // here instead of relying on GC/finalization.
                for (frame in overlayFrames) {
                    if (!frame.bitmap.isRecycled) frame.bitmap.recycle()
                }
            }
            onEvent(event)
        }
        run {
            try {
                val composition = EdlToComposition.buildComposition(
                    edl,
                    overlayFrames,
                    processedAudio,
                )
                // GitHub #40 / PAV-104: one bounded line describing exactly
                // WHAT was requested, so a codec failure's private log tells
                // the developer the size/profile/fps/bitrate that was asked
                // for — separate from whatever raw codec diagnostic the
                // exception chain carries (the sheet translates BOTH for the
                // customer; see mobile-ui editor/export-errors.ts).
                val outputParams =
                    "${edl.output.resolutionWidth}x${edl.output.resolutionHeight}" +
                        "@${edl.output.fps.numerator}/${edl.output.fps.denominator}fps" +
                        " br=${edl.output.bitrate} codec=${edl.output.videoCodec}" +
                        " container=${edl.output.container}"
                // Bounded encoder in-flight frames (see EncoderFrameBudget):
                // without a bound the POCO's MTK H.264 encoder accumulates
                // hundreds of pending output buffers, GL memory climbs, and
                // an external SIGKILL ends the export before media3 can
                // report an error. media3 enforces the bound by rendering
                // each frame explicitly with its presentation time, so it is
                // applied only where media3 does not need a VideoCompositor
                // (see EdlToComposition.usesVideoCompositor: that rendering
                // path loses composited transition layers on the emulator).
                val encoderFrames = if (EdlToComposition.usesVideoCompositor(edl)) {
                    UNBOUNDED_ENCODER_FRAMES
                } else {
                    EncoderFrameBudget.framesFor(
                        edl.output.resolutionWidth,
                        edl.output.resolutionHeight,
                    )
                }
                android.util.Log.i(
                    "cutlyra-export",
                    "encoder frame budget=" +
                        (if (encoderFrames > 0) "$encoderFrames" else "unbounded (video compositor)") +
                        " requested=$outputParams",
                )
                runExport(
                    context = context,
                    composition = composition,
                    outputFile = outputFile,
                    mainHandler = mainHandler,
                    useSoftwareEncoder = false,
                    maxFramesInEncoder = encoderFrames,
                    outputParams = outputParams,
                    progressOffset = PREPARE_PROGRESS_SHARE,
                    onEvent = report,
                )
            } catch (e: ExportUnsupportedException) {
                report(Event.Error(diagnosticMessage(e, "EDL has an unsupported construct for native export")))
            } catch (e: Exception) {
                // Stage 11 physical QA (iQOO I2221): media3 can throw a
                // message-less exception synchronously out of
                // `Transformer.start()` — surfacing only the fallback string
                // hid the real fault. Log the full stack and name the class.
                android.util.Log.e("cutlyra-export", "export failed to start", e)
                report(Event.Error(diagnosticMessage(e, "export failed to start")))
            }
        }
    }

    /** Best-effort: posts to the export's own main handler if one is
     * recorded. A no-op if nothing is running — matches
     * `Transformer.cancel()`'s own "safe to call even if not exporting"
     * contract. */
    fun cancel() {
        // The pre-pass has no media3 handle yet, so it is cancelled through its
        // own flag; the transformer (if one exists) is cancelled on the main
        // thread exactly as before.
        prepareCancelled = true
        cancelRequested = true
        val outputFile = activeOutputFile
        activeOutputFile = null
        // Remove the temporary output now rather than when the listener
        // fires: an open file keeps its bytes until the writer closes, and
        // unlinking on Android/Linux is always allowed.
        outputFile?.delete()
        val handler = activeMainHandler ?: return
        handler.post {
            activeTransformer?.cancel()
            activeTransformer = null
            activeMainHandler = null
        }
    }

    private fun runExport(
        context: Context,
        composition: Composition,
        outputFile: File,
        mainHandler: Handler,
        useSoftwareEncoder: Boolean,
        /** In-flight encoder frame bound (see `EncoderFrameBudget`). */
        maxFramesInEncoder: Int,
        /** Requested output geometry/quality (GitHub #40) — logged on every
         *  failure path so the private log answers "what did we ask for?"
         *  without the customer ever seeing it. */
        outputParams: String,
        /** Where media3's own 0..1 progress starts on the shared bar. */
        progressOffset: Float,
        onEvent: (Event) -> Unit,
    ) {
        val encoderFactoryBuilder = DefaultEncoderFactory.Builder(context)
            // EXACT output geometry (GitHub #19 / Linear PAV-69, Stage-4
            // D-NEW-1: "1080p export is encoded as 1920×1088").
            //
            // Media3 1.11.0's DefaultEncoderFactory, WITH fallback enabled,
            // routes every video request through
            // `EncoderUtil.getSupportedResolution`, whose own doc says it
            // "will be aligned to the encoder's alignment requirement ... [and]
            // may not preserve the original aspect ratio": it rounds the
            // requested size UP to the encoder's advertised
            // VideoCapabilities alignment BEFORE configuring it. On the POCO
            // M4 Pro that turned a requested 1920×1080 into a CONFIGURED
            // 1920×1088 (Stage-4 logcat:
            // `cutlyra-export: overlay frames decoded=0 target=1920x1080`
            // followed by `[c2.mtk.avc.encoder] ... mWidth 1920 mHeight
            // 1088`), and the muxer then wrote a 1920×1088 track with
            // SAR 1:1 — DAR 30:17 on every 1080p-class export. Heights that
            // are already multiples of 16 (720p, 4K) were unaffected, which
            // is exactly the defect's observed shape.
            //
            // With fallback disabled media3 configures the encoder at the
            // EXACT requested size; H.264 encoders then signal the padded
            // coded size with SPS frame-cropping, so the container reports
            // the geometry the user asked for. The capability filtering
            // this skips is advisory only (resolution/bitrate/ bitrate-mode
            // clamps, all with sane defaults) — and if a device encoder
            // genuinely refuses the requested format, MediaCodec.configure
            // throws and this class's existing tier-2 software-encoder retry
            // takes over (software encoders accept arbitrary even sizes), so
            // genuine incompatibility degrades to a slower exact-size
            // encode, never to silently wrong geometry.
            .setEnableFallback(false)
            .setEnableFormatFallback(false)
        if (useSoftwareEncoder) {
            encoderFactoryBuilder.setVideoEncoderSelector(SoftwareOnlyEncoderSelector())
        }

        val transformerBuilder = Transformer.Builder(context)
            // Brickwall across the summed mix — see LimitingAudioMixer for why
            // this is the only reachable place to do it.
            .setAudioMixerFactory(LimitingAudioMixer.Factory())
            .setEncoderFactory(encoderFactoryBuilder.build())
        if (maxFramesInEncoder > 0) {
            transformerBuilder.experimentalSetMaxFramesInEncoder(maxFramesInEncoder)
        }
        val transformer = transformerBuilder
            .addListener(object : Transformer.Listener {
                override fun onCompleted(finishedComposition: Composition, exportResult: ExportResult) {
                    activeTransformer = null
                    activeMainHandler = null
                    activeOutputFile = null
                    verifyOutputAndReport(outputFile, exportResult, onEvent)
                }

                override fun onError(
                    finishedComposition: Composition,
                    exportResult: ExportResult,
                    exportException: ExportException,
                ) {
                    activeTransformer = null
                    activeMainHandler = null
                    activeOutputFile = null
                    if (cancelRequested) {
                        // A cancelled export is terminal: never start the
                        // software retry tier for it, and never leave the
                        // half-written file behind.
                        outputFile.delete()
                        onEvent(Event.Error("export cancelled"))
                        return
                    }
                    // media3's own ExportException.message is often just a
                    // category ("Asset loader error") with the real fault in
                    // the cause chain, so log both — the message alone sent us
                    // chasing three different root causes on the emulator.
                    android.util.Log.e(
                        "cutlyra-export",
                        "export failed (softwareEncoder=$useSoftwareEncoder) " +
                            "requested=$outputParams " +
                            "errorCode=${exportException.errorCode} " +
                            "message=${exportException.message} " +
                            "cause=${exportException.cause}",
                        exportException,
                    )
                    if (!useSoftwareEncoder) {
                        // Retry tier 2 (plan M9 item 3): same Composition
                        // (already includes the Presentation
                        // normalization pass from `EdlToComposition`),
                        // forced onto a software encoder rather than
                        // whatever hardware codec just failed.
                        outputFile.delete()
                        runExport(
                            context = context,
                            composition = composition,
                            outputFile = outputFile,
                            mainHandler = mainHandler,
                            useSoftwareEncoder = true,
                            maxFramesInEncoder = maxFramesInEncoder,
                            outputParams = outputParams,
                            progressOffset = progressOffset,
                            onEvent = onEvent,
                        )
                    } else {
                        outputFile.delete() // no partial file left behind — plan M9 exit criteria.
                        onEvent(Event.Error(diagnosticMessage(exportException, "export failed on both hardware and software encoders")))
                    }
                }
            })
            .build()

        activeTransformer = transformer
        activeMainHandler = mainHandler
        activeOutputFile = outputFile
        try {
            transformer.start(composition, outputFile.absolutePath)
        } catch (e: Exception) {
            activeOutputFile = null
            // Stage 11 physical QA (iQOO I2221): a synchronous throw out of
            // `start()` used to leave this singleton's slots assigned forever
            // — every later export then failed with "an export is already in
            // progress" until the whole process was killed. Release them so
            // the next attempt can actually run.
            activeTransformer = null
            activeMainHandler = null
            throw e
        }
        pollProgress(transformer, mainHandler, progressOffset, onEvent)
    }

    /** Plan M9 item 7: "Output integrity check before declaring success...
     * silent corruption is a documented WebCodecs/Safari failure mode and
     * the same defensive posture applies here." Re-probes the file Media3
     * itself just wrote, independent of `ExportResult`'s self-reported
     * numbers, using the same `MediaProbe` M4 already uses for imports. */
    private fun verifyOutputAndReport(outputFile: File, exportResult: ExportResult, onEvent: (Event) -> Unit) {
        if (!outputFile.exists() || outputFile.length() == 0L) {
            onEvent(Event.Error("export reported success but output file is missing or empty"))
            return
        }
        try {
            // Probing doesn't need a mime hint here — MediaProbe's own
            // extractor-based fallback (see that file) handles it.
            MediaProbe.probe(outputFile, mimeTypeHint = null)
        } catch (e: Exception) {
            outputFile.delete()
            onEvent(Event.Error("export produced an unreadable/corrupt file: ${diagnosticMessage(e, "probe failed")}"))
            return
        }
        onEvent(Event.Done(outputFile, exportResult.approximateDurationMs, outputFile.length()))
    }

    private fun pollProgress(
        transformer: Transformer,
        mainHandler: Handler,
        progressOffset: Float,
        onEvent: (Event) -> Unit,
    ) {
        val holder = ProgressHolder()
        val state = transformer.getProgress(holder)
        if (state == Transformer.PROGRESS_STATE_AVAILABLE) {
            val local = holder.progress / 100f
            onEvent(Event.Progress(progressOffset + (1f - progressOffset) * local))
        }
        if (state == Transformer.PROGRESS_STATE_NOT_STARTED) {
            return // terminal; Done/Error already fired via the Listener.
        }
        mainHandler.postDelayed(
            { pollProgress(transformer, mainHandler, progressOffset, onEvent) },
            PROGRESS_POLL_INTERVAL_MS,
        )
    }
}
