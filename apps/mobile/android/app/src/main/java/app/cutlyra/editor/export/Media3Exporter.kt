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
import java.util.concurrent.atomic.AtomicReference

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
 * id to disambiguate concurrent exports): [activeSession] is object-level
 * state, not per-call. A second `start()` while one is already running throws
 * rather than silently clobbering the first.
 *
 * LIFECYCLE: every attempt is an [ExportSession] and reaches exactly one
 * terminal outcome through [finish] — success, failure or cancellation. That
 * single path stops progress polling, releases processed-audio pins, recycles
 * overlay bitmaps, deletes an incomplete temporary output and frees the
 * encoder slots, so an immediate retry always works. Media3 does not
 * guarantee a listener callback for a cancelled `Transformer`, so `cancel`
 * finalises the session itself instead of waiting for one; whatever media3
 * then delivers arrives at an already-finalised session and is ignored.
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

    /** The attempt that currently owns the encoder, pre-pass and progress
     *  polling. Null means no attempt can be cancelled or affected. */
    private var activeSession: ExportSession? = null
    private var activeTransformer: Transformer? = null
    private var activeMainHandler: Handler? = null
    /** Cooperative cancellation for the pre-pass (media3 has no handle yet). */
    private var prepareCancelled = false
    /** Single background thread for the denoising pre-pass; never the main one. */
    private val prepareExecutor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "cutlyra-processed-audio")
    }

    /** Share of the progress bar the pre-pass occupies. Exports without noise
     *  reduction still report from this offset, so the bar never jumps back. */
    private const val PREPARE_PROGRESS_SHARE = 0.25f

    /** How long a cancelled attempt's overlay bitmaps are kept after the
     *  terminal event.
     *
     *  Media3 1.11.0 (`Transformer.cancel` → `ExportOperation.cancel`) exposes
     *  no public signal that its renderer thread has stopped, and it does not
     *  call the listener for a cancelled export (verified against the pinned
     *  sources: "If the export is not cancelled, either onError or onCompleted
     *  will be called"). The release boundary is therefore two-stage and
     *  per-attempt: [ExportResources.retireOverlay] runs immediately, so the
     *  attempt's `PrerenderedOverlay` serves only its transparent 1×1 bitmap
     *  from that moment, and the recycle of the full-frame bitmaps waits out
     *  the frame that was already fetched on the GL thread. On a normal
     *  completion or error the listener callback IS the boundary, so no
     *  delay is applied. */
    private const val OVERLAY_RECYCLE_GRACE_MS = 1_000L

    /** Releases bitmaps handed to an attempt that was rejected outright, so
     *  no export will ever read them. */
    private fun recycleOverlays(frames: List<PrerenderedOverlay.Frame>) {
        for (frame in frames) {
            if (!frame.bitmap.isRecycled) frame.bitmap.recycle()
        }
    }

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
            if (activeSession != null) {
                // These bitmaps were handed to this attempt and no export will
                // ever read them — release them with the rejected attempt
                // instead of leaving up to 14 MB each for the GC.
                recycleOverlays(overlayFrames)
                onEvent(Event.Error("an export is already in progress"))
                return@post
            }
            // Processed-audio artifacts are pinned inside this holder so the
            // session's single cleanup can release whatever exists at that
            // moment, including a pre-pass that finished after a cancel.
            val artifacts = AtomicReference<Map<String, ProcessedAudioExport.Artifact>>(emptyMap())
            // Materialized still PNGs for this attempt (see
            // `StillProxyMaterializer`): deleted by this attempt's own
            // cleanup, never shared with a newer attempt.
            val stillFiles = AtomicReference<List<File>>(emptyList())
            val stillDir = AtomicReference<File?>(null)
            // One overlay instance and one resource owner PER ATTEMPT. A late
            // callback, a cancel or an immediate retry from an older attempt
            // can only retire and release the bitmaps that attempt created;
            // it cannot touch the newer export's overlay.
            val prerenderedOverlay =
                if (overlayFrames.isEmpty()) null else PrerenderedOverlay(overlayFrames)
            val resources = ExportResources(
                overlay = prerenderedOverlay,
                postDelayed = { delayMs, block -> mainHandler.postDelayed(block, delayMs) },
                audioArtifacts = artifacts,
            )
            val session = ExportSession(
                outputFile = outputFile,
                onCleanup = {
                    resources.releaseAudio()
                    stillFiles.getAndSet(emptyList()).let { files ->
                        // Attempt-owned stills live in exactly one directory
                        // per attempt; deleting the files leaves the (now
                        // empty) directory for the workspace sweep.
                        StillProxyMaterializer.release(files)
                    }
                    stillDir.getAndSet(null)?.let { dir ->
                        ExportWorkspace.release(dir)
                        ExportWorkspace.deleteAttemptDir(dir)
                    }
                },
                onEvent = onEvent,
                resources = resources,
            )
            // Full-size RGBA overlay frames are 4.6 MB (720p) to ~14 MB
            // (1080p) EACH in the native heap. On-device, a ~17 s
            // caption-bearing export left the main process at >1 GB PSS with a
            // 162 MB native heap after returning to the editor, and LMK killed
            // the background process minutes later (`dumpsys activity
            // exit-info` reason=3 LOW_MEMORY, twice). Release them
            // deterministically on EVERY terminal outcome — including
            // cancellation, which media3 does not report — instead of relying
            // on GC/finalization.
            activeSession = session
            activeMainHandler = mainHandler
            prepareCancelled = false
            // Noise reduction has to be rendered BEFORE the composition is
            // built: it is a whole-clip spectral pass over decoded PCM, not a
            // streaming AudioProcessor, and each finished WAV becomes an
            // audio-only item. A failure here fails the export (fail-closed)
            // rather than exporting untreated audio.
            val cancellation = object : DenoiseCancellation {
                override fun isCancelled(): Boolean =
                    prepareCancelled || session.isCancelled
            }
            			prepareExecutor.execute {
				// Global free-storage admission BEFORE any render, still or encode
				// work: the export must refuse with one clear message when the
				// device cannot hold the estimated output, its Gallery copy and
				// the shared reserve (see ExportStoragePreflight).
				val storageRefusal = runCatching {
					val expectedStorage = ExportOutputVerifier.expectedFor(edl)
					val freeBytes = ExportStoragePreflight.availableBytes(outputFile)
					val requiredBytes = ExportStoragePreflight.requiredBytes(
						bitrateBitsPerSecond = edl.output.bitrate,
						durationUs = maxOf(
							expectedStorage.visualEndUs,
							expectedStorage.audioEndUs,
						),
					)
					ExportStoragePreflight.refusalMessage(freeBytes, requiredBytes)?.also { message ->
						android.util.Log.w(
							"cutlyra-export",
							"storage preflight refused export: free=$freeBytes " +
								"required=$requiredBytes ($message)",
						)
					}
				}.getOrElse { error ->
					// FAIL CLOSED (D-036). `getOrNull()` here turned any failure
					// inside the admission check into `null`, which is the same
					// value that means "there is enough space" - so a broken
					// check exported blind. Measured on the POCO: a 1200 s
					// export at 20 Mbps requiring 6.14 GB was admitted with
					// 2.91 GB free. A check that cannot decide must refuse.
					android.util.Log.e(
						"cutlyra-export",
						"storage preflight failed; refusing the export instead of " +
							"exporting without a storage check",
						error,
					)
					"Could not check free storage before exporting. " +
						"Free some space and try again."
				}
				if (storageRefusal != null) {
					mainHandler.post { finish(session, Event.Error(storageRefusal)) }
					return@execute
				}
				val rendered = try {
                    ProcessedAudioExport.renderForEdl(
                        context = context,
                        edl = edl,
                        ticksPerSecond = edl.meta.ticksPerSecond,
                        cancellation = cancellation,
                        onProgress = { fraction ->
                            mainHandler.post {
                                if (activeSession === session && !session.hasOutcome) {
                                    onEvent(
                                        Event.Progress((fraction * PREPARE_PROGRESS_SHARE).toFloat()),
                                    )
                                }
                            }
                        },
                    )
                } catch (cancelled: CancellationException) {
                    mainHandler.post { finish(session, Event.Error("export cancelled")) }
                    return@execute
                } catch (unsupported: ExportUnsupportedException) {
                    mainHandler.post {
                        finish(
                            session,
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
                        finish(session, Event.Error(diagnosticMessage(error, "noise reduction failed")))
                    }
                    return@execute
                }
                // Still-proxy materialization runs HERE, on the background
                // prepare thread, never on the main handler: frame
                // extraction and PNG compression over many high-resolution
                // stills blocked the UI on the POCO. It is transactional
                // (a failure deletes this attempt's partial files) and
                // cooperative (cancellation is checked between assets).
                // It must finish BEFORE the composition is built, because
                // it rewrites asset URIs; the main-thread block below only
                // stores the result and starts the export.
                val materialized = try {
                    val attemptDir = ExportWorkspace.createAttemptDir(
                        ExportWorkspace.root(context),
                    )
                    ExportWorkspace.claim(attemptDir)
                    stillDir.set(attemptDir)
                    val startedNs = System.nanoTime()
                    val result = StillProxyMaterializer.rewrite(
                        context = context,
                        edl = edl,
                        attemptDir = attemptDir,
                        cancellation = cancellation,
                    )
                    android.util.Log.i(
                        "cutlyra-export",
                        "still preparation: ${result.files.size} still(s) in " +
                            "${(System.nanoTime() - startedNs) / 1_000_000}ms",
                    )
                    result
                } catch (cancelled: CancellationException) {
                    mainHandler.post { finish(session, Event.Error("export cancelled")) }
                    return@execute
                } catch (unsupported: ExportUnsupportedException) {
                    mainHandler.post {
                        finish(
                            session,
                            Event.Error(
                                diagnosticMessage(
                                    unsupported,
                                    "still proxy could not be prepared",
                                ),
                            ),
                        )
                    }
                    return@execute
                } catch (error: Exception) {
                    android.util.Log.e("cutlyra-export", "still preparation failed", error)
                    mainHandler.post {
                        finish(session, Event.Error(diagnosticMessage(error, "still proxy could not be prepared")))
                    }
                    return@execute
                }
                mainHandler.post {
                    if (session.isCleanedUp) {
                        // A cancel finalised this attempt while preparation
                        // was still running: its cleanup already ran, so
                        // release these late still files ourselves.
                        StillProxyMaterializer.release(materialized.directory, materialized.files)
                        return@post
                    }
                    artifacts.set(rendered)
                    if (session.isCancelled || activeSession !== session) {
                        finish(session, Event.Error("export cancelled"))
                        return@post
                    }
                    stillFiles.set(materialized.files)
                    beginExport(
                        session = session,
                        context = context,
                        edl = materialized.edl,
                        overlayFrames = overlayFrames,
                        prerenderedOverlay = prerenderedOverlay,
                        processedAudio = rendered,
                        mainHandler = mainHandler,
                    )
                }
            }
        }
    }

    private fun beginExport(
        session: ExportSession,
        context: Context,
        edl: Edl,
        overlayFrames: List<PrerenderedOverlay.Frame>,
        prerenderedOverlay: PrerenderedOverlay?,
        processedAudio: Map<String, ProcessedAudioExport.Artifact>,
        mainHandler: Handler,
    ) {
        run {
            try {
                // Semantic expectation, derived from the canonical plan
                // BEFORE encoding: the same compressed timeline the
                // composition will play. Verification compares the encoded
                // file against this, never against Media3's self-report.
                val expected = ExportOutputVerifier.expectedFor(edl)
                val composition = EdlToComposition.buildComposition(
                    edl,
                    overlayFrames,
                    processedAudio,
                    prerenderedOverlay = prerenderedOverlay,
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
                    session = session,
                    context = context,
                    composition = composition,
                    expected = expected,
                    mainHandler = mainHandler,
                    useSoftwareEncoder = false,
                    maxFramesInEncoder = encoderFrames,
                    outputParams = outputParams,
                    progressOffset = PREPARE_PROGRESS_SHARE,
                )
            } catch (e: ExportUnsupportedException) {
                finish(
                    session,
                    Event.Error(diagnosticMessage(e, "EDL has an unsupported construct for native export")),
                )
            } catch (e: Exception) {
                // Stage 11 physical QA (iQOO I2221): media3 can throw a
                // message-less exception synchronously out of
                // `Transformer.start()` — surfacing only the fallback string
                // hid the real fault. Log the full stack and name the class.
                android.util.Log.e("cutlyra-export", "export failed to start", e)
                finish(session, Event.Error(diagnosticMessage(e, "export failed to start")))
            }
        }
    }

    /**
     * THE single terminal path for one attempt.
     *
     * Deletes an uncommitted output, frees the encoder slots, releases this
     * attempt's audio pins and overlay bitmaps (once), and publishes at most
     * one terminal event. A late callback from a superseded attempt (a
     * `Transformer` that was cancelled after the user already started the next
     * export) finds both gates closed and cannot touch the new attempt's
     * state — it releases only the resources its own session owns.
     *
     * `internal` so the instrumentation suite can deliver a late callback that
     * belongs to an older attempt, exactly as a cancelled Media3 export can.
     */
    internal fun finish(session: ExportSession, event: Event, overlayRecycleDelayMs: Long = 0L) {
        // Delete before publishing so the listener can retry immediately: a
        // cancelled or failed attempt must not leave a partial file behind.
        // A completed file is never deleted — a cancel that arrives during
        // verification or Gallery publication must not destroy the user's
        // finished video.
        if (event !is Event.Done && !session.outputIsCommitted) {
            session.outputFile.delete()
        }
        if (activeSession === session) {
            activeSession = null
            activeTransformer = null
            activeMainHandler = null
            prepareCancelled = false
        }
        session.cleanupOnce()
        // This attempt's OWN resources. Retire first so a renderer that outlives
        // the cancel is handed the transparent bitmap, never one that is about
        // to be recycled. Before the terminal event is published: a caller that
        // reacts to Done by inspecting the handed-in bitmaps must see them
        // released, exactly as the pre-session code did.
        session.resources?.let { resources ->
            resources.retireOverlay()
            resources.releaseOverlay(overlayRecycleDelayMs)
        }
        if (session.publishOutcomeOnce()) session.onEvent(event)
    }

    /** Best-effort: cancels this attempt's pre-pass and `Transformer` and
     * finalises it immediately. A no-op if nothing is running — matches
     * `Transformer.cancel()`'s own "safe to call even if not exporting"
     * contract. */
    fun cancel() {
        val session = activeSession ?: return
        session.requestCancel()
        // Stop serving this attempt's live overlay frames now: from here on a
        // renderer that still runs gets the transparent bitmap, so the recycle
        // in `finish` cannot race a fresh upload.
        session.resources?.retireOverlay()
        // The pre-pass has no media3 handle yet, so it is cancelled through its
        // own flag; the transformer (if one exists) is cancelled on the main
        // thread exactly as before.
        prepareCancelled = true
        val transformer = activeTransformer
        val handler = activeMainHandler ?: return
        handler.post {
            // Stopping the encoder may synchronously deliver `onError`; that
            // path finds the attempt already finalising and stays silent.
            transformer?.cancel()
            finish(
                session,
                Event.Error("export cancelled"),
                overlayRecycleDelayMs = OVERLAY_RECYCLE_GRACE_MS,
            )
        }
    }

    /** The attempt that currently owns the exporter, if any. The
     *  instrumentation suite uses it to deliver a late callback belonging to
     *  an older attempt. */
    internal fun activeSessionForTest(): ExportSession? = activeSession

    private fun runExport(
        session: ExportSession,
        context: Context,
        composition: Composition,
        expected: ExportOutputVerifier.ExpectedOutput,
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
    ) {
        val outputFile = session.outputFile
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
                    if (activeSession !== session) {
                        // Superseded before the callback arrived: clean up,
                        // never publish, never touch the newer attempt.
                        finish(session, Event.Error("export finished after it was superseded"))
                        return
                    }
                    // From here on the file is a finished video: a cancel
                    // during verification/publication must not delete it.
                    // NOTE: commit happens BEFORE semantic verification, so
                    // a verification failure must delete the rejected file
                    // itself and must never publish it (see
                    // verifyOutputAndReport) — a committed-but-rejected
                    // file is removed there explicitly.
                    session.commitOutput()
                    verifyOutputAndReport(session, exportResult, expected, mainHandler)
                }

                override fun onError(
                    finishedComposition: Composition,
                    exportResult: ExportResult,
                    exportException: ExportException,
                ) {
                    if (activeSession !== session) {
                        finish(
                            session,
                            Event.Error(
                                diagnosticMessage(exportException, "export failed after it was superseded"),
                            ),
                        )
                        return
                    }
                    if (session.isCancelled) {
                        // A cancelled export is terminal: never start the
                        // software retry tier for it, and never leave the
                        // half-written file behind (finish deletes it).
                        finish(session, Event.Error("export cancelled"))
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
                            session = session,
                            context = context,
                            composition = composition,
                            expected = expected,
                            mainHandler = mainHandler,
                            useSoftwareEncoder = true,
                            maxFramesInEncoder = maxFramesInEncoder,
                            outputParams = outputParams,
                            progressOffset = progressOffset,
                        )
                    } else {
                        // No partial file left behind — plan M9 exit criteria.
                        finish(
                            session,
                            Event.Error(
                                diagnosticMessage(
                                    exportException,
                                    "export failed on both hardware and software encoders",
                                ),
                            ),
                        )
                    }
                }
            })
            .build()

        if (activeSession !== session) {
            // Cancelled between building the Composition and starting it.
            finish(session, Event.Error("export cancelled"))
            return
        }
        activeTransformer = transformer
        activeMainHandler = mainHandler
        try {
            transformer.start(composition, outputFile.absolutePath)
        } catch (e: Exception) {
            // Stage 11 physical QA (iQOO I2221): a synchronous throw out of
            // `start()` used to leave this singleton's slots assigned forever
            // — every later export then failed with "an export is already in
            // progress" until the whole process was killed. finish() (called
            // by the caller's catch) now frees them.
            activeTransformer = null
            throw e
        }
        pollProgress(session, transformer, mainHandler, progressOffset)
    }

    /** Plan M9 item 7: "Output integrity check before declaring success...
     * silent corruption is a documented WebCodecs/Safari failure mode and
     * the same defensive posture applies here." Re-probes the file Media3
     * itself just wrote, independent of `ExportResult`'s self-reported
     * numbers, using the same `MediaProbe` M4 already uses for imports. */
    private fun verifyOutputAndReport(
        session: ExportSession,
        exportResult: ExportResult,
        expected: ExportOutputVerifier.ExpectedOutput,
        mainHandler: Handler,
    ) {
        val outputFile = session.outputFile
        if (!outputFile.exists() || outputFile.length() == 0L) {
            outputFile.delete()
            finish(session, Event.Error("export reported success but output file is missing or empty"))
            return
        }
        // Probing and the bounded timestamp scan are codec/file work: run
        // them on the prepare executor, never the main thread, and check
        // cancellation before and after so a cancel during verification
        // stays terminal and publishes no success. finish() publishes at
        // most one outcome, so a racing cancel cannot double-report.
        prepareExecutor.execute {
            var failure: String? = null
            try {
                // Probing doesn't need a mime hint here — MediaProbe's own
                // extractor-based fallback (see that file) handles it.
                MediaProbe.probe(outputFile, mimeTypeHint = null)
            } catch (e: Exception) {
                failure =
                    "export produced an unreadable/corrupt file: ${diagnosticMessage(e, "probe failed")}"
            }
            // Semantic verification BEFORE success is reported or the file is
            // published: a readable, non-empty but TRUNCATED file (the Product
            // Ad defect shape) must fail here, be deleted, and never reach the
            // Gallery. The check is a bounded timestamp pass over the tracks
            // (see ExportOutputVerifier), never a second decode.
            if (failure == null) {
                when (val verdict = ExportOutputVerifier.verify(outputFile, expected)) {
                    is ExportOutputVerifier.Verdict.Pass -> Unit
                    is ExportOutputVerifier.Verdict.Fail -> {
                        android.util.Log.e(
                            "cutlyra-export",
                            "semantic verification failed for ${outputFile.name}: ${verdict.reason}",
                        )
                        failure = verdict.reason
                    }
                }
            }
            val cancelledDuringVerify = session.isCancelled
            mainHandler.post {
                when {
                    cancelledDuringVerify -> {
                        outputFile.delete()
                        finish(session, Event.Error("export cancelled"))
                    }
                    failure != null -> {
                        outputFile.delete()
                        finish(session, Event.Error(failure!!))
                    }
                    else -> finish(
                        session,
                        Event.Done(outputFile, exportResult.approximateDurationMs, outputFile.length()),
                    )
                }
            }
        }
    }

    private fun pollProgress(
        session: ExportSession,
        transformer: Transformer,
        mainHandler: Handler,
        progressOffset: Float,
    ) {
        // Terminal already (cancel/error/Done) or this poller belongs to a
        // Transformer a software retry replaced: stop.
        if (activeSession !== session || activeTransformer !== transformer) return
        val holder = ProgressHolder()
        val state = transformer.getProgress(holder)
        if (state == Transformer.PROGRESS_STATE_AVAILABLE && !session.hasOutcome) {
            val local = holder.progress / 100f
            session.onEvent(Event.Progress(progressOffset + (1f - progressOffset) * local))
        }
        if (state == Transformer.PROGRESS_STATE_NOT_STARTED) {
            return // terminal; Done/Error already fired via the Listener.
        }
        mainHandler.postDelayed(
            { pollProgress(session, transformer, mainHandler, progressOffset) },
            PROGRESS_POLL_INTERVAL_MS,
        )
    }
}
