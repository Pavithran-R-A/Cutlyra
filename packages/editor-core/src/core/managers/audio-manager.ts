import type { EditorCore } from "@/core";
import { toast } from "@/core/notifications";
import { TICKS_PER_SECOND } from "@/wasm";
import { clampRetimeRate } from "@/retime/rate";
import {
	isRampedRetime,
	shouldMaintainPitchForRetime,
} from "@/retime/ramp";
import type { AudioClipSource } from "@/media/audio";
import { createAudioContext, collectAudioClips, denoiseAudioBuffer } from "@/media/audio";
import {
	ProcessedAudioCache,
	createOpfsProcessedAudioStorage,
	createMemoryProcessedAudioStorage,
} from "@/audio/processed-audio-cache";
import {
	normalizeNoiseReductionParams,
	type DenoiseProgress,
	type NoiseReductionParams,
} from "@/audio/noise-reduction";
import {
	NoiseReductionStatusTracker,
	type NoiseReductionProcessingState,
	type NoiseReductionStatusListener,
} from "@/audio/noise-reduction-status";
import {
	MAX_PREPARED_SPAN_SECONDS,
	decidePreparedBufferAdmission,
	describePreparedBufferRefusal,
	estimatePreparedBufferBytesAfterDecode,
	estimatePreparedBufferBytesBeforeDecode,
} from "@/audio/prepared-buffer-admission";
import {
	buildAudioGainAutomation,
	getElementAudioRole,
	hasAnimatedVolume,
	hasAudioDucking,
	type ClipDuckingContext,
} from "@/timeline/audio-state";
import {
	DEFAULT_AUDIO_DUCKING,
	clampDuckingSettings,
	collectDuckIntervals,
	type AudioDuckingSettings,
	type DuckInterval,
} from "@/timeline/audio-ducking";
import { createAudioMasteringChain } from "@/media/audio-mastering";
import { normalizeEqParams, isEqDefault } from "@/audio/eq";
import { createEqFilterChain } from "@/audio/eq-webaudio";
import {
	getClipTimeAtSourceTime,
	getSourceTimeAtClipTime,
	renderRetimedBuffer,
} from "@/retime";
import {
	ALL_FORMATS,
	AudioBufferSink,
	BlobSource,
	BufferTarget,
	Conversion,
	Input,
	Mp4OutputFormat,
	Output,
	type WrappedAudioBuffer,
} from "mediabunny";
import {
	createPlayableSource,
	readPlayableBytes,
} from "@/media/playable-source";
import {
	getNativeAudioRouter,
	type NativeAudioRouterClip,
} from "@/media/native-audio-router";

export class AudioManager {
	private audioContext: AudioContext | null = null;
	private masterGain: GainNode | null = null;
	private outputAnalyser: AnalyserNode | null = null;
	private playbackStartTime = 0;
	private playbackStartContextTime = 0;
	private scheduleTimer: number | null = null;
	private lookaheadSeconds = 2;
	private scheduleIntervalMs = 500;
	private clips: AudioClipSource[] = [];
	private processedAudioCache: ProcessedAudioCache | null = null;
	private sinks = new Map<string, AudioBufferSink>();
	private inputs = new Map<string, Input>();
	/** sourceKeys whose sink init already failed — without this the play
	 *  loop re-attempts (and re-logs) the same failing open every tick
	 *  (observed as endless warn spam on device, 2026-08-19). Cleared with
	 *  the sinks in disposeSinks(). */
	private failedSinkSources = new Set<string>();
	private activeClipIds = new Set<string>();
	private clipIterators = new Map<
		string,
		AsyncGenerator<WrappedAudioBuffer, void, unknown>
	>();
	private queuedSources = new Set<AudioBufferSourceNode>();
	private preparedClipBuffers = new Map<string, Promise<AudioBuffer | null>>();
	// Aggregate in-flight prepared-buffer byte budget. Tracks an estimate of
	// the decoded + trimmed + processed + retimed buffers held for each clip so
	// that several simultaneous denoised clips cannot OOM the tab.
	private preparedClipBufferBytes = new Map<string, number>();
	/** Byte reservations for prepared renders that are IN FLIGHT. Without
	 *  these, several clips admitted at the same time each pass the budget
	 *  check before any of them allocates. Released when the render settles. */
	private preparedClipReservations = new Map<string, number>();
	private preparedClipCancellations = new Map<string, { aborted: boolean }>();
	/** Prepared-render cache key -> owning clip, so Cancel/Retry can target
	 *  every cache key a single element produced (trim and retime both move
	 *  the key). */
	private noiseReductionJobs = new Map<
		string,
		{
			elementId: string;
			cancellation: { aborted: boolean };
			/** The render this job owns, so Cancel/Retry can tell its own
			 *  promise from a newer one that took the same cache key. */
			promise?: Promise<AudioBuffer | null>;
		}
	>();
	/** Per-clip processing state shared with the UI (see
	 *  audio/noise-reduction-status.ts). */
	private readonly noiseReductionStatus = new NoiseReductionStatusTracker();
	private readonly PREPARED_BUFFER_BUDGET_BYTES = 256 * 1024 * 1024;
	private decodedBuffers = new Map<string, Promise<AudioBuffer | null>>();
	private playbackSessionId = 0;
	private lastIsPlaying = false;
	private lastVolume = 1;
	private playbackLatencyCompensationSeconds = 0;
	/** True while the current playback session's audio is mixed NATIVELY
	 *  (media/native-audio-router.ts) — the WebAudio scheduling below is
	 *  skipped entirely for the session. */
	private routedNatively = false;
	/** Clips the last native-route start had to leave OUT of the mix (no
	 *  native-backed path) — diagnostics for getStats()/#autotest; anything
	 *  above 0 means some clip is silent this session and a
	 *  `[cutlyra-audio]` warn named it. */
	private lastNativeSkippedCount = 0;
	/** Music-bed ducking for the current playback session, computed from the
	 *  same placed clips the mix uses (see `timeline/audio-ducking.ts`). */
	private duckIntervals: DuckInterval[] = [];
	private duckSettings: AudioDuckingSettings = DEFAULT_AUDIO_DUCKING;
	private unsubscribers: Array<() => void> = [];

	constructor(private editor: EditorCore) {
		this.lastVolume = this.editor.playback.getVolume();

		this.unsubscribers.push(
			this.editor.playback.subscribe(this.handlePlaybackChange),
			this.editor.timeline.subscribe(this.handleTimelineChange),
			this.editor.media.subscribe(this.handleTimelineChange),
			this.editor.playback.onSeek(this.handleSeek),
		);
	}

	dispose(): void {
		for (const unsub of this.unsubscribers) {
			unsub();
		}
		this.unsubscribers = [];
		this.releasePlaybackResources();
	}

	/**
	 * Release everything that holds an OS-level audio resource — the
	 * `AudioContext` graph, Media3/native router inputs, queued Web Audio
	 * sources, prepared PCM buffers and in-flight prepared renders — WITHOUT
	 * unsubscribing from playback/timeline/media.
	 *
	 * D-029: `dispose()` had no production caller (the editor is a process
	 * singleton), so a session that opened a project, played it and went back to
	 * the project list kept its AudioContext and decoded buffers alive for the
	 * rest of the process. That is real device memory: the prepared-buffer budget
	 * alone is 256 MiB, and Media3 input handles survive process death only.
	 *
	 * Safe to call at any time. `ensureAudioContext()` recreates the graph lazily
	 * on the next playback, and `failedSinkSources` is reset by `disposeSinks()`,
	 * so a reopened project rebuilds its sinks exactly as a cold start would.
	 */
	releasePlaybackResources(): void {
		this.stopPlayback();
		this.disposeSinks();
		for (const c of this.preparedClipCancellations.values()) {
			c.aborted = true;
		}
		this.preparedClipCancellations.clear();
		this.preparedClipBuffers.clear();
		this.preparedClipBufferBytes.clear();
		this.preparedClipReservations.clear();
		this.decodedBuffers.clear();
		if (this.audioContext) {
			void this.audioContext.close();
			this.audioContext = null;
			this.masterGain = null;
			this.outputAnalyser = null;
		}
	}

	private handlePlaybackChange = (): void => {
		const isPlaying = this.editor.playback.getIsPlaying();
		const volume = this.editor.playback.getVolume();

		if (volume !== this.lastVolume) {
			this.lastVolume = volume;
			this.updateGain();
		}

		if (isPlaying !== this.lastIsPlaying) {
			this.lastIsPlaying = isPlaying;
			if (isPlaying) {
				void this.startPlayback({
					time: this.editor.playback.getCurrentTime() / TICKS_PER_SECOND,
				});
			} else {
				this.stopPlayback();
			}
		}
	};

	private handleSeek = (time: number): void => {
		if (this.editor.playback.getIsScrubbing()) {
			this.stopPlayback();
			return;
		}

		if (this.editor.playback.getIsPlaying()) {
			void this.startPlayback({ time: time / TICKS_PER_SECOND });
			return;
		}

		this.stopPlayback();
	};

	private handleTimelineChange = (): void => {
		this.disposeSinks();
		for (const c of this.preparedClipCancellations.values()) {
			c.aborted = true;
		}
		this.preparedClipCancellations.clear();
		for (const c of this.preparedClipCancellations.values()) {
			c.aborted = true;
		}
		this.preparedClipCancellations.clear();
		this.preparedClipBuffers.clear();
		this.preparedClipBufferBytes.clear();
		this.decodedBuffers.clear();

		if (!this.editor.playback.getIsPlaying()) return;

		void this.startPlayback({
			time: this.editor.playback.getCurrentTime() / TICKS_PER_SECOND,
		});
	};

	private getProcessedAudioCache(): ProcessedAudioCache {
		if (this.processedAudioCache) return this.processedAudioCache;
		const storage =
			typeof window !== "undefined" &&
			typeof (globalThis as { navigator?: { storage?: { getDirectory?: unknown } } }).navigator?.storage?.getDirectory ===
				"function"
				? createOpfsProcessedAudioStorage({ directoryName: "cutlyra-processed-audio" })
				: createMemoryProcessedAudioStorage();
		this.processedAudioCache = new ProcessedAudioCache({ storage });
		return this.processedAudioCache;
	}

	private ensureAudioContext(): AudioContext | null {
		if (this.audioContext) return this.audioContext;
		if (typeof window === "undefined") return null;
		// `window` existing does not mean WebAudio does: a headless harness and
		// an old WebView both expose `window` with no `AudioContext` constructor,
		// and `createAudioContext()` would then throw
		// "undefined is not a constructor" out of `unlock()` / `getOutputLevel()`
		// on a path where every caller treats audio as optional. Ask for the
		// constructor first and treat construction failure as "no audio here".
		const constructor =
			(window as typeof window & { webkitAudioContext?: unknown }).AudioContext ??
			(window as typeof window & { webkitAudioContext?: unknown }).webkitAudioContext;
		if (typeof constructor !== "function") return null;

		try {
			this.audioContext = createAudioContext();
		} catch {
			this.audioContext = null;
			return null;
		}
		const { input } = createAudioMasteringChain({
			audioContext: this.audioContext,
			destination: this.audioContext.destination,
		});
		this.masterGain = input;
		this.masterGain.gain.value = this.lastVolume;
		// Parallel analyser tap on the master bus: getOutputRms() below is
		// the strongest headless evidence that audio actually FLOWS ("sinks
		// opened" passed while the founder heard silence, 2026-08-19).
		this.outputAnalyser = this.audioContext.createAnalyser();
		this.outputAnalyser.fftSize = 2048;
		this.masterGain.connect(this.outputAnalyser);
		return this.audioContext;
	}

	/**
	 * The canonical iOS WebAudio unlock ritual, to be called SYNCHRONOUSLY
	 * inside a user-gesture handler (no awaits before it): ensures the
	 * context exists, kicks resume(), and starts a one-sample silent buffer.
	 * WKWebView blesses audio-session activation by gesture affinity; the
	 * engine's own resume happens after async hops in startPlayback, which
	 * is the last known silent-on-device-only failure shape (2026-08-19).
	 * Idempotent and cheap — safe on every play tap.
	 */
	unlock(): void {
		const audioContext = this.ensureAudioContext();
		if (!audioContext) return;
		if (audioContext.state === "suspended") {
			void audioContext.resume();
		}
		try {
			const silent = audioContext.createBuffer(1, 1, audioContext.sampleRate);
			const node = audioContext.createBufferSource();
			node.buffer = silent;
			node.connect(audioContext.destination);
			node.start(0);
		} catch {
			// Best-effort — a failure here changes nothing about playback.
		}
	}

	/**
	 * Plays a short raw test tone straight through the SAME context and
	 * destination the editor uses — the device-side bisector for "is
	 * WebAudio output working at all in this webview" vs "our graph is
	 * silent". Returns the post-start context state for display.
	 */
	playTestTone({ seconds = 0.8 }: { seconds?: number } = {}): string {
		const audioContext = this.ensureAudioContext();
		if (!audioContext) return "none";
		this.unlock();
		try {
			const oscillator = audioContext.createOscillator();
			oscillator.frequency.value = 440;
			const gain = audioContext.createGain();
			gain.gain.value = 0.3;
			oscillator.connect(gain);
			gain.connect(audioContext.destination);
			oscillator.start();
			oscillator.stop(audioContext.currentTime + seconds);
			oscillator.addEventListener("ended", () => {
				oscillator.disconnect();
				gain.disconnect();
			});
		} catch (error) {
			console.error("[soundcheck] tone failed:", error);
		}
		console.error(
			`[soundcheck] state=${audioContext.state} sampleRate=${audioContext.sampleRate} AudioDecoder=${typeof (globalThis as { AudioDecoder?: unknown }).AudioDecoder !== "undefined"} ua=${typeof navigator !== "undefined" ? navigator.userAgent : "?"}`,
		);
		return audioContext.state;
	}

	/** Maps the session's audible clips into the native router's schedule
	 *  and starts it. False (→ WebAudio fallback) when no router is
	 *  registered, NO clip has a native-backed path, or the platform
	 *  declines.
	 *
	 *  Per-clip skip, not all-or-nothing (changed 2026-08-20): one clip
	 *  without a native path (a blob:-backed asset, a stale URL) used to
	 *  abort the WHOLE native session — and on the device this router
	 *  exists for, the WebAudio fallback renders SILENTLY, so importing one
	 *  such clip killed ALL audio ("audio breaks entirely when I import
	 *  audio"). A skipped clip cannot double-play: when this returns true
	 *  the WebAudio scheduling below never runs for the session, so the
	 *  skipped clip is simply silent — and named loudly in the console. */
	private async tryStartNativeRoute({
		atSec,
	}: {
		atSec: number;
	}): Promise<boolean> {
		const router = getNativeAudioRouter();
		if (!router) return false;

		const schedule: NativeAudioRouterClip[] = [];
		// The native router has no EQ stage, so a session with any active EQ
		// must run on WebAudio (where connectWithEq inserts the filter chain).
		for (const clip of this.clips) {
			const rawEq = (clip.timelineElement.params as { eq?: unknown } | undefined)?.eq;
			if (rawEq && typeof rawEq === "object") {
				const normalized = normalizeEqParams(rawEq as Partial<{ bass: number; mid: number; treble: number; bypass: boolean }>);
				if (!normalized.bypass && !isEqDefault(normalized)) return false;
			}
			// Native router has no denoised path; force WebAudio when any clip
			// has noise reduction enabled so the processed buffer is used.
			const rawNr = (clip.timelineElement.params as { noiseReduction?: unknown } | undefined)?.noiseReduction;
			if (
				rawNr &&
				typeof rawNr === "object" &&
				(rawNr as { enabled?: unknown }).enabled === true
			) {
				return false;
			}
		}
		this.lastNativeSkippedCount = 0;
		let skippedCount = 0;
		// The native router takes ONE constant gain per clip, so it cannot
		// express the ducking envelope. A session with any ducked bed therefore
		// must run on WebAudio, where the envelope is scheduled sample-
		// accurately — otherwise the preview would not duck while the export
		// does.
		for (const clip of this.clips) {
			if (hasAudioDucking({ element: clip.timelineElement, ducking: this.duckingContextFor({ clip }) })) {
				return false;
			}
		}
		for (const clip of this.clips) {
			if (clip.muted) continue;
			// The native router takes ONE rate per clip, so a speed ramp cannot
			// be represented there. Fall back to the WebAudio path, which
			// renders the curve sample-accurately.
			if (isRampedRetime({ retime: clip.retime })) return false;
			const url = clip.url;
			const path = url ? router.toNativePath(url) : null;
			if (!path) {
				skippedCount++;
				console.warn(
					`[cutlyra-audio] clip ${clip.id} has no native-backed path (url=${url ?? "(none)"}) — skipped in the native mix, it will be silent this session`,
				);
				continue;
			}
			schedule.push({
				path,
				startSec: clip.startTime,
				durationSec: clip.duration,
				sourceOffsetSec: clip.trimStart,
				volume: clip.volume,
				rate: clampRetimeRate({ rate: clip.retime?.rate ?? 1 }),
			});
		}
		if (schedule.length === 0) return false;
		this.lastNativeSkippedCount = skippedCount;
		if (skippedCount > 0) {
			console.warn(
				`[cutlyra-audio] native mix starting with ${skippedCount} clip(s) skipped of ${schedule.length + skippedCount}`,
			);
		}
		try {
			return await router.start({ clips: schedule, atSec });
		} catch (error) {
			console.warn("native audio route failed — WebAudio fallback:", error);
			return false;
		}
	}

	/** Measured output level regardless of route: native mix RMS when
	 *  routed, WebAudio analyser RMS otherwise. The #/autotest sound
	 *  assertion uses this. */
	async getOutputLevel(): Promise<number> {
		if (this.routedNatively) {
			const router = getNativeAudioRouter();
			if (router) return router.level();
		}
		return this.getOutputRms();
	}

	/** RMS of the master bus right now (0 when idle/silent). Diagnostics —
	 *  see the #/autotest sound assertion. */
	getOutputRms(): number {
		if (!this.outputAnalyser) return 0;
		const data = new Float32Array(this.outputAnalyser.fftSize);
		this.outputAnalyser.getFloatTimeDomainData(data);
		let sum = 0;
		for (const v of data) sum += v * v;
		return Math.sqrt(sum / data.length);
	}

	private updateGain(): void {
		if (!this.masterGain) return;
		this.masterGain.gain.value = this.lastVolume;
	}

	/** Build the Web Audio EQ filter chain (if any) for a clip, based on
	 *  its timeline element's `eq` params. Returns null when flat/bypassed
	 *  so the caller connects source -> clipGain directly. */
	private createEqNodesForClip({
		audioContext,
		clip,
	}: {
		audioContext: AudioContext;
		clip: AudioClipSource;
	}): AudioNode[] | null {
		const rawEq = (clip.timelineElement.params as { eq?: unknown } | undefined)?.eq;
		if (!rawEq || typeof rawEq !== "object") return null;
		const normalized = normalizeEqParams(
			rawEq as Partial<{ bass: number; mid: number; treble: number; bypass: boolean }>,
		);
		if (normalized.bypass || isEqDefault(normalized)) return null;
		return createEqFilterChain({ context: audioContext, params: normalized });
	}

	private getPlaybackTime(): number {
		if (!this.audioContext) return this.playbackStartTime;
		const elapsed =
			this.audioContext.currentTime - this.playbackStartContextTime;
		return this.playbackStartTime + elapsed;
	}

	private async startPlayback({ time }: { time: number }): Promise<void> {
		const audioContext = this.ensureAudioContext();
		if (!audioContext) return;

		this.stopPlayback();
		this.playbackSessionId++;
		this.playbackLatencyCompensationSeconds = 0;

		// Render tracks, not nominal ones: transitions shift main-track clips
		// (and remap overlay/audio starts) — audio scheduled at nominal time
		// would drift out of sync with the compressed video by exactly each
		// transition's duration.
		const tracks =
			this.editor.timeline.getRenderTracks() ??
			this.editor.scenes.getActiveScene().tracks;
		const mediaAssets = this.editor.media.getAssets();
		const duration = this.editor.timeline.getTotalDuration();

		if (duration <= 0) return;

		if (audioContext.state === "suspended") {
			await audioContext.resume();
		}

		this.clips = await collectAudioClips({ tracks, mediaAssets });
		if (!this.editor.playback.getIsPlaying()) return;

		this.duckSettings = clampDuckingSettings(
			{
				settings:
					this.editor.project.getActive()?.settings.audioDucking ??
					DEFAULT_AUDIO_DUCKING,
			},
		);
		this.duckIntervals = collectDuckIntervals({
			clips: this.clips.map((clip) => ({
				startTime: clip.startTime,
				duration: clip.duration,
				muted: clip.muted,
				audioRole: getElementAudioRole({ element: clip.timelineElement }),
			})),
			ticksPerSecond: TICKS_PER_SECOND,
		});

		this.playbackStartTime = time;
		this.playbackStartContextTime = audioContext.currentTime;

		// Native routing first (see media/native-audio-router.ts): on the
		// platform where WebAudio output is broken, the whole schedule is
		// mixed natively and the WebAudio path below never runs.
		this.routedNatively = await this.tryStartNativeRoute({ atSec: time });
		if (this.routedNatively) {
			if (!this.editor.playback.getIsPlaying()) {
				void getNativeAudioRouter()?.stop();
				this.routedNatively = false;
			}
			return;
		}

		this.scheduleUpcomingClips();

		if (typeof window !== "undefined") {
			this.scheduleTimer = window.setInterval(() => {
				this.scheduleUpcomingClips();
			}, this.scheduleIntervalMs);
		}
	}

	private scheduleUpcomingClips(): void {
		if (!this.editor.playback.getIsPlaying()) return;

		const currentTime = this.getPlaybackTime();
		const windowEnd = currentTime + this.lookaheadSeconds;

		for (const clip of this.clips) {
			if (clip.muted) continue;
			if (this.activeClipIds.has(clip.id)) continue;

			const clipEnd = clip.startTime + clip.duration;
			if (clipEnd <= currentTime) continue;
			if (clip.startTime > windowEnd) continue;

			this.activeClipIds.add(clip.id);
			if (this.shouldUsePreparedClipBuffer({ clip })) {
				void this.schedulePreparedClip({
					clip,
					startTime: currentTime,
					sessionId: this.playbackSessionId,
				});
			} else {
				void this.runClipIterator({
					clip,
					startTime: currentTime,
					sessionId: this.playbackSessionId,
				});
			}
		}
	}

	private stopPlayback(): void {
		if (this.routedNatively) {
			this.routedNatively = false;
			void getNativeAudioRouter()?.stop();
		}
		if (this.scheduleTimer && typeof window !== "undefined") {
			window.clearInterval(this.scheduleTimer);
		}
		this.scheduleTimer = null;

		for (const iterator of this.clipIterators.values()) {
			void iterator.return();
		}
		this.clipIterators.clear();
		this.activeClipIds.clear();

		for (const source of this.queuedSources) {
			try {
				source.stop();
			} catch {}
			source.disconnect();
		}
		this.queuedSources.clear();

		for (const c of this.preparedClipCancellations.values()) {
			c.aborted = true;
		}
		this.preparedClipCancellations.clear();
	}

	private async runClipIterator({
		clip,
		startTime,
		sessionId,
	}: {
		clip: AudioClipSource;
		startTime: number;
		sessionId: number;
	}): Promise<void> {
		const audioContext = this.ensureAudioContext();
		if (!audioContext) return;

		const sink = await this.getAudioSink({ clip });
		if (!sink || !this.editor.playback.getIsPlaying()) return;
		if (sessionId !== this.playbackSessionId) return;

		const clipStart = clip.startTime;
		const clipEnd = clip.startTime + clip.duration;
		const playbackTimeAfterSinkReady = this.getPlaybackTime();
		const iteratorStartTime = Math.max(
			startTime,
			clipStart,
			playbackTimeAfterSinkReady,
		);
		if (iteratorStartTime >= clipEnd) {
			return;
		}
		const sourceStartTime =
			clip.trimStart +
			getSourceTimeAtClipTime({
				clipTime: iteratorStartTime - clip.startTime,
				retime: clip.retime,
				clipDuration: clip.duration,
			});

		const iterator = sink.buffers(sourceStartTime);
		this.clipIterators.set(clip.id, iterator);
		let consecutiveDroppedBufferCount = 0;

		for await (const { buffer, timestamp } of iterator) {
			if (!this.editor.playback.getIsPlaying()) return;
			if (sessionId !== this.playbackSessionId) return;

			const timelineTime =
				clip.startTime +
				getClipTimeAtSourceTime({
					sourceTime: timestamp - clip.trimStart,
					retime: clip.retime,
					clipDuration: clip.duration,
				});
			if (timelineTime >= clipEnd) break;

			const node = audioContext.createBufferSource();
			node.buffer = buffer;
			if (clip.retime) {
				node.playbackRate.value = clampRetimeRate({ rate: clip.retime.rate });
			}
			const clipGain = audioContext.createGain();
			clipGain.gain.value = clip.volume;
			const eqNodes = this.createEqNodesForClip({ audioContext, clip });
			if (eqNodes) {
				node.connect(eqNodes[0]);
				for (let i = 0; i < eqNodes.length - 1; i++) {
					eqNodes[i].connect(eqNodes[i + 1]);
				}
				eqNodes[eqNodes.length - 1].connect(clipGain);
			} else {
				node.connect(clipGain);
			}
			clipGain.connect(this.masterGain ?? audioContext.destination);

			const startTimestamp =
				this.playbackStartContextTime +
				this.playbackLatencyCompensationSeconds +
				(timelineTime - this.playbackStartTime);

			if (startTimestamp >= audioContext.currentTime) {
				node.start(startTimestamp);
				consecutiveDroppedBufferCount = 0;
			} else {
				const offset = audioContext.currentTime - startTimestamp;
				if (offset < buffer.duration) {
					node.start(audioContext.currentTime, offset);
					consecutiveDroppedBufferCount = 0;
				} else {
					consecutiveDroppedBufferCount += 1;
					if (consecutiveDroppedBufferCount >= 5) {
						const nextCompensationSeconds = Math.max(
							this.playbackLatencyCompensationSeconds,
							Math.min(0.25, offset + 0.01),
						);
						if (
							nextCompensationSeconds >
							this.playbackLatencyCompensationSeconds + 0.001
						) {
							this.playbackLatencyCompensationSeconds = nextCompensationSeconds;
						}
						const resyncStartTime = this.getPlaybackTime();
						this.clipIterators.delete(clip.id);
						void this.runClipIterator({
							clip,
							startTime: resyncStartTime,
							sessionId,
						});
						return;
					}
					continue;
				}
			}

			this.queuedSources.add(node);
			node.addEventListener("ended", () => {
				node.disconnect();
				clipGain.disconnect();
				this.queuedSources.delete(node);
			});

			const aheadTime = timelineTime - this.getPlaybackTime();
			if (aheadTime >= 1) {
				await this.waitUntilCaughtUp({ timelineTime, targetAhead: 1 });
				if (sessionId !== this.playbackSessionId) return;
			}
		}

		this.clipIterators.delete(clip.id);
		// don't remove from activeClipIds - prevents scheduler from restarting this clip
		// the set is cleared on stopPlayback anyway
	}

	private async schedulePreparedClip({
		clip,
		startTime,
		sessionId,
	}: {
		clip: AudioClipSource;
		startTime: number;
		sessionId: number;
	}): Promise<void> {
		const audioContext = this.ensureAudioContext();
		if (!audioContext) return;

		const buffer = await this.getPreparedClipBuffer({ clip });
		if (!buffer || !this.editor.playback.getIsPlaying()) return;
		if (sessionId !== this.playbackSessionId) return;

		const clipStart = clip.startTime;
		const clipEnd = clip.startTime + clip.duration;
		const playbackTimeAfterReady = this.getPlaybackTime();
		const effectiveStartTime = Math.max(
			startTime,
			clipStart,
			playbackTimeAfterReady,
		);
		if (effectiveStartTime >= clipEnd) {
			return;
		}

		const node = audioContext.createBufferSource();
		node.buffer = buffer;
		const clipGain = audioContext.createGain();
		const eqNodes = this.createEqNodesForClip({ audioContext, clip });
		if (eqNodes) {
			node.connect(eqNodes[0]);
			for (let i = 0; i < eqNodes.length - 1; i++) {
				eqNodes[i].connect(eqNodes[i + 1]);
			}
			eqNodes[eqNodes.length - 1].connect(clipGain);
		} else {
			node.connect(clipGain);
		}
		clipGain.connect(this.masterGain ?? audioContext.destination);

		const startTimestamp =
			this.playbackStartContextTime +
			this.playbackLatencyCompensationSeconds +
			(effectiveStartTime - this.playbackStartTime);
		const clipOffset = effectiveStartTime - clipStart;
		let actualStartTimestamp = startTimestamp;
		let actualClipOffset = clipOffset;

		if (startTimestamp >= audioContext.currentTime) {
			node.start(startTimestamp, clipOffset);
		} else {
			const lateOffset = audioContext.currentTime - startTimestamp;
			actualStartTimestamp = audioContext.currentTime;
			actualClipOffset = clipOffset + lateOffset;
			node.start(actualStartTimestamp, actualClipOffset);
		}

		this.scheduleClipGainAutomation({
			audioContext,
			clip,
			clipGain,
			startTimestamp: actualStartTimestamp,
			startLocalTime: actualClipOffset,
		});

		this.queuedSources.add(node);
		node.addEventListener("ended", () => {
			node.disconnect();
			if (eqNodes) for (const n of eqNodes) n.disconnect();
			clipGain.disconnect();
			this.queuedSources.delete(node);
		});
	}

	private waitUntilCaughtUp({
		timelineTime,
		targetAhead,
	}: {
		timelineTime: number;
		targetAhead: number;
	}): Promise<void> {
		return new Promise((resolve) => {
			const checkInterval = setInterval(() => {
				if (!this.editor.playback.getIsPlaying()) {
					clearInterval(checkInterval);
					resolve();
					return;
				}

				const playbackTime = this.getPlaybackTime();
				if (timelineTime - playbackTime < targetAhead) {
					clearInterval(checkInterval);
					resolve();
				}
			}, 100);
		});
	}

	/** Read-only diagnostics (apps/mobile's #/autotest audio verdict —
	 *  speakers can't be heard headlessly, but "context running + sinks
	 *  opened + none failed" is the strongest in-page audio evidence). */
	getStats(): {
		contextState: AudioContextState | "none";
		activeSinks: number;
		failedSinks: number;
		decodedBuffers: number;
		scheduledClips: number;
		activeClips: number;
		queuedSources: number;
		routedNatively: boolean;
		nativeSkippedClips: number;
	} {
		return {
			contextState: this.audioContext?.state ?? "none",
			activeSinks: this.sinks.size,
			failedSinks: this.failedSinkSources.size,
			decodedBuffers: this.decodedBuffers.size,
			scheduledClips: this.clips.length,
			activeClips: this.activeClipIds.size,
			queuedSources: this.queuedSources.size,
			routedNatively: this.routedNatively,
			nativeSkippedClips: this.lastNativeSkippedCount,
		};
	}

	/** Live per-clip noise-reduction state: idle / queued / processing /
	 *  ready / cancelled / failed, with monotonic progress. */
	getNoiseReductionStatus({
		elementId,
	}: {
		elementId: string;
	}): NoiseReductionProcessingState {
		return this.noiseReductionStatus.get({ elementId });
	}

	subscribeNoiseReduction(listener: NoiseReductionStatusListener): () => void {
		return this.noiseReductionStatus.subscribe(listener);
	}

	/**
	 * Render a clip's denoised buffer outside playback, so a panel can show
	 * real progress and a definitive outcome instead of only warming up while
	 * something plays. Resolves when the job settles; failures are reported
	 * through `getNoiseReductionStatus`, not thrown.
	 */
	async prepareNoiseReduction({
		elementId,
	}: {
		elementId: string;
	}): Promise<void> {
		const clip = await this.findClipForElement({ elementId });
		if (!clip) {
			// The request was accepted (the user just switched the feature on),
			// so it must end in a state the panel can show. Returning silently
			// left the UI at idle/queued forever with no way to retry.
			const generation = this.noiseReductionStatus.begin({ elementId });
			this.noiseReductionStatus.fail({
				elementId,
				generation,
				error:
					"This clip is no longer in the project. Reopen it and try again.",
			});
			return;
		}
		if (!this.readNoiseReductionParamsForClip({ clip })) {
			// Nothing was asked for (the feature is off): not a failure, but no
			// request may leave a queued/processing state behind either.
			const current = this.noiseReductionStatus.get({ elementId });
			if (current.status === "queued" || current.status === "processing") {
				this.noiseReductionStatus.reset({ elementId });
			}
			return;
		}
		await this.getPreparedClipBuffer({ clip }).catch(() => null);
	}

	/**
	 * Abort the render for one clip. Only this clip's waiters are cancelled;
	 * the cache keeps a shared render alive for other waiters (see
	 * ProcessedAudioCache.awaitRender). Cancellation is a distinct outcome
	 * from failure and is reported as such.
	 */
	cancelNoiseReduction({ elementId }: { elementId: string }): void {
		for (const [cacheKey, job] of this.noiseReductionJobs) {
			if (job.elementId !== elementId) continue;
			job.cancellation.aborted = true;
			// Only drop what THIS job owns. A newer render for the same element
			// and key must keep its promise, its bytes and its cancellation
			// registration, or the newer generation's state would be
			// unobservable and its memory reservation leaked.
			if (this.noiseReductionJobs.get(cacheKey) !== job) continue;
			this.noiseReductionJobs.delete(cacheKey);
			if (job.promise && this.preparedClipBuffers.get(cacheKey) !== job.promise) {
				continue;
			}
			this.preparedClipCancellations.delete(cacheKey);
			this.preparedClipBuffers.delete(cacheKey);
			this.preparedClipBufferBytes.delete(cacheKey);
		}
		this.noiseReductionStatus.cancel({ elementId });
	}

	/** Clear the failed/cancelled result and start a fresh render. */
	async retryNoiseReduction({
		elementId,
	}: {
		elementId: string;
	}): Promise<void> {
		for (const [cacheKey, job] of this.noiseReductionJobs) {
			if (job.elementId !== elementId) continue;
			job.cancellation.aborted = true;
			// Only drop what THIS job owns. A newer render for the same element
			// and key must keep its promise, its bytes and its cancellation
			// registration, or the newer generation's state would be
			// unobservable and its memory reservation leaked.
			if (this.noiseReductionJobs.get(cacheKey) !== job) continue;
			this.noiseReductionJobs.delete(cacheKey);
			if (job.promise && this.preparedClipBuffers.get(cacheKey) !== job.promise) {
				continue;
			}
			this.preparedClipCancellations.delete(cacheKey);
			this.preparedClipBuffers.delete(cacheKey);
			this.preparedClipBufferBytes.delete(cacheKey);
		}
		this.noiseReductionStatus.reset({ elementId });
		await this.prepareNoiseReduction({ elementId });
	}

	/** Forget a clip's processing state (element deleted / feature disabled). */
	resetNoiseReduction({ elementId }: { elementId: string }): void {
		this.noiseReductionStatus.reset({ elementId });
	}

	private readNoiseReductionParamsForClip({
		clip,
	}: {
		clip: AudioClipSource;
	}): NoiseReductionParams | null {
		const raw = (clip.timelineElement.params as { noiseReduction?: unknown } | undefined)
			?.noiseReduction;
		if (!raw || typeof raw !== "object") return null;
		if ((raw as { enabled?: unknown }).enabled !== true) return null;
		return normalizeNoiseReductionParams(
			raw as Partial<{ enabled: boolean; strengthDb: number }>,
		);
	}

	private async findClipForElement({
		elementId,
	}: {
		elementId: string;
	}): Promise<AudioClipSource | null> {
		// Authority first. `this.clips` is the snapshot captured when playback
		// last scheduled sinks; a noise-reduction setting committed afterwards
		// (the panel's toggle, which never plays the clip) is absent from it,
		// and resolving the stale copy silently prepared the untreated clip.
		const tracks =
			this.editor.timeline.getRenderTracks() ??
			this.editor.scenes.getActiveScene().tracks;
		const collected = await collectAudioClips({
			tracks,
			mediaAssets: this.editor.media.getAssets(),
		});
		const fresh = collected.find((clip) => clip.id === elementId);
		if (fresh) return fresh;
		// The snapshot is only a fallback for a clip the render tracks no
		// longer describe (e.g. mid-edit), never an override of the truth.
		return this.clips.find((clip) => clip.id === elementId) ?? null;
	}

	private disposeSinks(): void {
		for (const iterator of this.clipIterators.values()) {
			void iterator.return();
		}
		this.clipIterators.clear();
		this.activeClipIds.clear();

		for (const input of this.inputs.values()) {
			input.dispose();
		}
		this.inputs.clear();
		this.sinks.clear();
		// Timeline edits can replace a broken source (e.g. re-import) — give
		// failed sources a fresh chance whenever sinks are rebuilt.
		this.failedSinkSources.clear();
	}

	private shouldUsePreparedClipBuffer({
		clip,
	}: {
		clip: AudioClipSource;
	}): boolean {
		return (
			// WebKit shipped WebCodecs AudioDecoder YEARS after VideoDecoder —
			// on iOS versions without it the streaming sink can never produce
			// a single buffer (silence, no error). The prepared path decodes
			// through WebAudio's own decoder instead (see decodeClipBuffer's
			// fallback), which every iOS version has.
			typeof (globalThis as { AudioDecoder?: unknown }).AudioDecoder ===
				"undefined" ||
			this.hasCurveRetime({ clip }) ||
			hasAnimatedVolume({ element: clip.timelineElement }) ||
			hasAudioDucking({ element: clip.timelineElement, ducking: this.duckingContextFor({ clip }) }) ||
			shouldMaintainPitchForRetime({ retime: clip.retime }) ||
			// Noise reduction is applied only in the prepared-buffer path
			// (getPreparedClipBuffer), so a clip with it enabled must route
			// through that path or its audio plays untreated.
			(() => {
				const rawNr = (clip.timelineElement.params as { noiseReduction?: unknown } | undefined)?.noiseReduction;
				return (
					!!rawNr &&
					typeof rawNr === "object" &&
											(rawNr as { enabled?: unknown }).enabled === true
				);
			})()
		);
	}

	/** The ducking view of one placed clip (its own output-timeline start). */
	private duckingContextFor({
		clip,
	}: {
		clip: AudioClipSource;
	}): ClipDuckingContext {
		return {
			intervals: this.duckIntervals,
			settings: this.duckSettings,
			clipStartTicks: Math.round(clip.startTime * TICKS_PER_SECOND),
			ticksPerSecond: TICKS_PER_SECOND,
		};
	}

	private hasCurveRetime({ clip }: { clip: AudioClipSource }): boolean {
		// The prepared-buffer path is the only one that can follow a speed
		// curve, so a ramp must route through it just like the legacy curve
		// mode did.
		if (isRampedRetime({ retime: clip.retime })) return true;
		return false;
	}

	private scheduleClipGainAutomation({
		audioContext,
		clip,
		clipGain,
		startTimestamp,
		startLocalTime,
	}: {
		audioContext: AudioContext;
		clip: AudioClipSource;
		clipGain: GainNode;
		startTimestamp: number;
		startLocalTime: number;
	}): void {
		clipGain.gain.cancelScheduledValues(startTimestamp);
		clipGain.gain.setValueAtTime(clip.volume, startTimestamp);

		const ducking = this.duckingContextFor({ clip });
		const ducked = hasAudioDucking({ element: clip.timelineElement, ducking });
		if (!hasAnimatedVolume({ element: clip.timelineElement }) && !ducked) {
			return;
		}

		const points = buildAudioGainAutomation({
			element: clip.timelineElement,
			fromLocalTime: startLocalTime,
			toLocalTime: clip.duration,
			ducking: ducked ? ducking : null,
		});

		if (points.length === 0) {
			return;
		}

		clipGain.gain.setValueAtTime(points[0].gain, startTimestamp);
		for (let index = 1; index < points.length; index++) {
			const point = points[index];
			const pointTimestamp =
				startTimestamp + (point.localTime - startLocalTime);
			if (pointTimestamp < audioContext.currentTime) {
				continue;
			}

			clipGain.gain.linearRampToValueAtTime(point.gain, pointTimestamp);
		}
	}

	private buildPreparedClipCacheKey({
		clip,
	}: {
		clip: AudioClipSource;
	}): string {
		return JSON.stringify({
			id: clip.id,
			sourceKey: clip.sourceKey,
			startTime: clip.startTime,
			duration: clip.duration,
			trimStart: clip.trimStart,
			trimEnd: clip.trimEnd,
			retime: clip.retime ?? null,
		});
	}

	private sumPreparedBufferBytes(): number {
		let total = 0;
		for (const bytes of this.preparedClipBufferBytes.values()) total += bytes;
		return total;
	}

	private sumPreparedBufferReservations(): number {
		let total = 0;
		for (const bytes of this.preparedClipReservations.values()) total += bytes;
		return total;
	}

	private async getPreparedClipBuffer({
		clip,
	}: {
		clip: AudioClipSource;
	}): Promise<AudioBuffer | null> {
		const cacheKey = this.buildPreparedClipCacheKey({ clip });
		const existing = this.preparedClipBuffers.get(cacheKey);
		if (existing) {
			return this.reconcilePreparedClipBuffer({
				clip,
				cacheKey,
				promise: existing,
			});
		}

		const elementId = clip.id;
		const cancellation = { aborted: false };
		this.preparedClipCancellations.set(cacheKey, cancellation);
		// The generation is this job's ownership token: a cancel/retry bumps
		// it, and a job holding an older token can no longer publish state.
		const nrParams = this.readNoiseReductionParamsForClip({ clip });
		const generation =
			nrParams !== null ? this.noiseReductionStatus.begin({ elementId }) : null;
		const job: {
			elementId: string;
			cancellation: { aborted: boolean };
			promise?: Promise<AudioBuffer | null>;
		} | null = generation !== null ? { elementId, cancellation } : null;
		if (job) {
			this.noiseReductionJobs.set(cacheKey, job);
		}

		const promise = (async () => {
			const audioContext = this.ensureAudioContext();
			if (!audioContext) {
				// Every accepted generation must reach a terminal state. Returning
				// here left the panel "queued" forever with no retry offered.
				if (generation !== null) {
					this.noiseReductionStatus.fail({
						elementId,
						generation,
						error:
							"Audio is unavailable on this device right now. Close other audio apps and retry.",
					});
				}
				return null;
			}

			// Admission BEFORE the decode. Source length and a conservative rate/
			// channel assumption come from metadata, so obviously over-budget or
			// over-length work is refused without allocating a whole decode.
			const sourceSpanSeconds = Math.max(
				0,
				getSourceTimeAtClipTime({
					clipTime: clip.duration,
					retime: clip.retime,
					clipDuration: clip.duration,
				}),
			);
			if (nrParams && sourceSpanSeconds > MAX_PREPARED_SPAN_SECONDS) {
				if (generation !== null) {
					this.noiseReductionStatus.fail({
						elementId,
						generation,
						error: describePreparedBufferRefusal({ kind: "length" }),
					});
				}
				return null;
			}
			const beforeDecode = estimatePreparedBufferBytesBeforeDecode({
				trimStartSeconds: clip.trimStart,
				spanSeconds: sourceSpanSeconds > 0 ? sourceSpanSeconds : clip.duration,
				clipDurationSeconds: clip.duration,
			});
			const beforeAdmission = decidePreparedBufferAdmission({
				bytes: beforeDecode.bytes,
				budgetBytes: this.PREPARED_BUFFER_BUDGET_BYTES,
				heldBytes: this.sumPreparedBufferBytes(),
				reservedBytes: this.sumPreparedBufferReservations(),
			});
			if (!beforeAdmission.ok) {
				console.warn(
					"Prepared clip buffer budget exceeded before decode; refusing",
				);
				toast.warning({
					message: "Not enough memory for noise reduction",
					description: "Try shorter clips or close other projects.",
				});
				if (generation !== null) {
					this.noiseReductionStatus.fail({
						elementId,
						generation,
						error: describePreparedBufferRefusal({
							kind: "memory",
							budgetBytes: this.PREPARED_BUFFER_BUDGET_BYTES,
						}),
					});
				}
				return null;
			}
			this.preparedClipReservations.set(cacheKey, beforeAdmission.bytes);

			const decodedBuffer = await this.getDecodedBuffer({ clip });
			if (!decodedBuffer) {
				if (generation !== null) {
					this.noiseReductionStatus.fail({
						elementId,
						generation,
						error:
							"This clip's audio could not be decoded. Try replacing the media file.",
					});
				}
				return null;
			}

			// Exact aggregate budget from the real buffer shape, replacing this
			// render's own conservative reservation.
			const channels = decodedBuffer.numberOfChannels;
			const estimatedBytes = estimatePreparedBufferBytesAfterDecode({
				decodedFrames: decodedBuffer.length,
				channelCount: channels,
				clipDurationSeconds: clip.duration,
				sampleRate: decodedBuffer.sampleRate,
			});
			const admission = decidePreparedBufferAdmission({
				bytes: estimatedBytes,
				budgetBytes: this.PREPARED_BUFFER_BUDGET_BYTES,
				heldBytes: this.sumPreparedBufferBytes(),
				reservedBytes: this.sumPreparedBufferReservations(),
				replacingBytes: this.preparedClipReservations.get(cacheKey) ?? 0,
			});
			if (!admission.ok) {
				console.warn(
					"Prepared clip buffer budget exceeded; refusing to allocate",
				);
				toast.warning({
					message: "Not enough memory for noise reduction",
					description: "Try shorter clips or close other projects.",
				});
				if (generation !== null) {
					this.noiseReductionStatus.fail({
						elementId,
						generation,
						error: describePreparedBufferRefusal({
							kind: "memory",
							budgetBytes: this.PREPARED_BUFFER_BUDGET_BYTES,
						}),
					});
				}
				return null;
			}
			this.preparedClipReservations.set(cacheKey, estimatedBytes);
			this.preparedClipBufferBytes.set(cacheKey, estimatedBytes);

			let sourceBuffer = decodedBuffer;
			let trimStart = clip.trimStart;
			if (nrParams) {
				const params = nrParams;
				// Unify with export: process the selected source span, not the
				// whole file, so the noise profile matches the exported clip.
				const sampleRate = decodedBuffer.sampleRate;
				const startSample = Math.max(
					0,
					Math.round(clip.trimStart * sampleRate),
				);
				// Source span must follow the retime mapping (constant speed,
				// ramps, reversed) instead of the rendered clip duration, otherwise
				// non-1x clips denoise the wrong number of source samples.
				const sourceSpanSeconds = getSourceTimeAtClipTime({
					clipTime: clip.duration,
					retime: clip.retime,
					clipDuration: clip.duration,
				});
				const spanSamples = Math.max(
					1,
					Math.round(sourceSpanSeconds * sampleRate),
				);
				const endSample = Math.min(
					decodedBuffer.length,
					startSample + spanSamples,
				);
				const spanLength = Math.max(1, endSample - startSample);
			// Capability limit: a single prepared (denoised) buffer must fit
			// in a bounded window. Refuse over-long spans instead of allocating
			// an unbounded AudioBuffer that can OOM the tab.
						const MAX_PREPARED_SPAN_SAMPLES =
				MAX_PREPARED_SPAN_SECONDS * 48000;
			if (spanLength > MAX_PREPARED_SPAN_SAMPLES) {
				console.warn("Prepared clip span too long for in-memory buffer; refusing");
				toast.warning({
					message: "Noise reduction unavailable for this clip",
					description: "Clip is longer than the supported 10-minute limit.",
				});
				if (generation !== null) {
					this.noiseReductionStatus.fail({
						elementId,
						generation,
						error: describePreparedBufferRefusal({ kind: "length" }),
					});
				}
				return null;
			}
				const spanBuffer = audioContext.createBuffer(
					decodedBuffer.numberOfChannels,
					spanLength,
					sampleRate,
				);
				for (let c = 0; c < decodedBuffer.numberOfChannels; c++) {
					spanBuffer
						.getChannelData(c)
						.set(decodedBuffer.getChannelData(c).subarray(startSample, endSample));
				}
				try {
					const denoised = await denoiseAudioBuffer({
						buffer: spanBuffer,
						params,
						cache: this.getProcessedAudioCache(),
						sourceId: clip.sourceKey,
						contentRevision: `${clip.sourceKey}:${clip.file.size}:${clip.file.lastModified}`,
						retimeFingerprint: clip.retime
							? `retime:${JSON.stringify(clip.retime)}`
							: "none",
						audioContext,
											trimStartSample: startSample,
					trimEndSample: endSample,
					cancellation,
					onProgress:
						generation !== null
							? (progress: DenoiseProgress) => {
									this.noiseReductionStatus.progress({
										elementId,
										generation,
										fraction: progress.fraction,
										pass: progress.pass,
									});
								}
							: undefined,
				});
				sourceBuffer = denoised;
				trimStart = 0;
			} catch (error) {
				// Cancellation is its own outcome — it must not surface as a
				// failure toast, and must not overwrite the cancelled state.
				if (cancellation.aborted) {
					return null;
				}
				console.warn("Failed to denoise preview audio:", error);
				toast.error({
					message: "Noise reduction failed",
					description: String(error),
				});
				if (generation !== null) {
					this.noiseReductionStatus.fail({
						elementId,
						generation,
						error: `Noise reduction failed: ${error instanceof Error ? error.message : String(error)}`,
					});
				}
				return null;
			}
		}

			const rendered = await renderRetimedBuffer({
				audioContext,
				sourceBuffer,
				trimStart,
				clipDuration: clip.duration,
				retime: clip.retime,
				maintainPitch: shouldMaintainPitchForRetime({ retime: clip.retime }),
			});
			// Ready only once the usable buffer exists — never on a progress
			// report alone.
			if (rendered && generation !== null) {
				this.noiseReductionStatus.ready({ elementId, generation });
			}
			return rendered;
		})();

		this.preparedClipBuffers.set(cacheKey, promise);
		if (job) job.promise = promise;
		promise
			.then((buffer) => {
				// A render that resolves to nothing (refused, cancelled, unavailable)
				// must not stay pinned: the next request has to re-attempt instead
				// of replaying a dead promise, and its byte accounting and
				// cancellation registration must be released.
				if (buffer === null) this.evictPreparedClipRender({ cacheKey, promise });
			})
			.catch((error: unknown) => {
				this.evictPreparedClipRender({ cacheKey, promise });
				if (generation !== null && !cancellation.aborted) {
					this.noiseReductionStatus.fail({
						elementId,
						generation,
						error: `Noise reduction failed: ${error instanceof Error ? error.message : String(error)}`,
					});
				}
			})
			.finally(() => {
				// The render has settled: its reservation is no longer in flight.
				this.preparedClipReservations.delete(cacheKey);
				if (this.noiseReductionJobs.get(cacheKey)?.cancellation === cancellation) {
					this.noiseReductionJobs.delete(cacheKey);
				}
			});
		return promise;
	}

	/**
	 * A cache hit must not only hand back the buffer: the panel reads this
	 * manager's per-clip state, so a caller that arrives after the render
	 * already settled (Undo/Redo restoring the same settings, switching back
	 * to a clip) has to be told the artifact exists instead of sitting at
	 * idle forever.
	 *
	 * `buildPreparedClipCacheKey` covers id, source, start, duration, trim and
	 * retiming, and the settings are read from the same clip the key was built
	 * from, so a hit is by definition the artifact this request asked for.
	 */
	private async reconcilePreparedClipBuffer({
		clip,
		cacheKey,
		promise,
	}: {
		clip: AudioClipSource;
		cacheKey: string;
		promise: Promise<AudioBuffer | null>;
	}): Promise<AudioBuffer | null> {
		const elementId = clip.id;
		const buffer = await promise.catch(() => null);
		if (buffer === null) {
			this.evictPreparedClipRender({ cacheKey, promise });
			return null;
		}
		if (this.readNoiseReductionParamsForClip({ clip }) === null) return buffer;
		if (this.noiseReductionStatus.get({ elementId }).status === "ready") {
			return buffer;
		}
		const generation = this.noiseReductionStatus.begin({ elementId });
		this.noiseReductionStatus.ready({ elementId, generation });
		return buffer;
	}

	/** Drop one prepared render from the cache if (and only if) it is still
	 *  the entry pinned under its key. A newer render may own the key by now. */
	private evictPreparedClipRender({
		cacheKey,
		promise,
	}: {
		cacheKey: string;
		promise: Promise<AudioBuffer | null>;
	}): void {
		if (this.preparedClipBuffers.get(cacheKey) !== promise) return;
		this.preparedClipBuffers.delete(cacheKey);
		this.preparedClipBufferBytes.delete(cacheKey);
		this.preparedClipCancellations.delete(cacheKey);
	}

	private async getDecodedBuffer({
		clip,
	}: {
		clip: AudioClipSource;
	}): Promise<AudioBuffer | null> {
		const existing = this.decodedBuffers.get(clip.sourceKey);
		if (existing) {
			return existing;
		}

		const promise = this.decodeClipBuffer({ clip });
		this.decodedBuffers.set(clip.sourceKey, promise);
		return promise;
	}

	/** Whole-clip decode through WebAudio's OWN decoder — the fallback for
	 *  WebKit builds without WebCodecs AudioDecoder (mediabunny's sink can
	 *  never yield there), and for any mediabunny decode that comes back
	 *  empty. decodeAudioData handles mp4/AAC (the proxy's format) on every
	 *  iOS version. */
	private async decodeClipBufferViaWebAudio({
		clip,
		audioContext,
	}: {
		clip: AudioClipSource;
		audioContext: AudioContext;
	}): Promise<AudioBuffer | null> {
		let bytes: ArrayBuffer;
		try {
			bytes = await readPlayableBytes({
				file: clip.file,
				url: clip.url ?? null,
			});
		} catch (error) {
			console.warn(
				`WebAudio fallback: no bytes to decode (file.size=${clip.file.size}, url=${clip.url ?? "(none)"}):`,
				error instanceof Error ? `${error.name}: ${error.message}` : String(error),
			);
			return null;
		}

		// Audio-only assets (m4a/mp3/wav) decode directly.
		try {
			return await audioContext.decodeAudioData(bytes.slice(0));
		} catch {
			// Fall through — WebKit's decodeAudioData REJECTS movie
			// containers outright (proven in the forced-fallback sim run,
			// 2026-08-19: the video proxy failed here and the device would
			// have stayed silent). Extract the audio track below.
		}

		// Remux the audio track into an audio-only mp4 — a pure PACKET COPY
		// via mediabunny's Conversion (no decoding, so it needs no
		// WebCodecs), then decode that.
		try {
			const input = new Input({
				source: new BlobSource(new Blob([bytes])),
				formats: ALL_FORMATS,
			});
			const target = new BufferTarget();
			const output = new Output({
				format: new Mp4OutputFormat({ fastStart: "in-memory" }),
				target,
			});
			const conversion = await Conversion.init({
				input,
				output,
				video: { discard: true },
			});
			await conversion.execute();
			if (!target.buffer) {
				console.warn("WebAudio fallback: audio remux produced no buffer");
				return null;
			}
			return await audioContext.decodeAudioData(target.buffer);
		} catch (error) {
			console.warn(
				"WebAudio fallback decode failed (audio remux path):",
				error,
			);
			return null;
		}
	}

	private async decodeClipBuffer({
		clip,
	}: {
		clip: AudioClipSource;
	}): Promise<AudioBuffer | null> {
		const audioContext = this.ensureAudioContext();
		if (!audioContext) {
			return null;
		}

		if (
			typeof (globalThis as { AudioDecoder?: unknown }).AudioDecoder ===
			"undefined"
		) {
			return this.decodeClipBufferViaWebAudio({ clip, audioContext });
		}

		let input: Input;
		try {
			input = new Input({
				source: createPlayableSource({ file: clip.file, url: clip.url }),
				formats: ALL_FORMATS,
			});
		} catch (error) {
			console.warn("Audio clip has no playable source:", error);
			return null;
		}

		try {
			const audioTrack = await input.getPrimaryAudioTrack();
			if (!audioTrack) {
				return null;
			}

			const sink = new AudioBufferSink(audioTrack);
			const chunks: AudioBuffer[] = [];
			let totalSamples = 0;

			for await (const { buffer } of sink.buffers(0)) {
				chunks.push(buffer);
				totalSamples += buffer.length;
			}

			if (chunks.length === 0) {
				return this.decodeClipBufferViaWebAudio({ clip, audioContext });
			}

			const targetSampleRate = audioContext.sampleRate;
			const nativeSampleRate = chunks[0].sampleRate;
			const numChannels = Math.min(2, chunks[0].numberOfChannels);
			const nativeChannels = Array.from(
				{ length: numChannels },
				() => new Float32Array(totalSamples),
			);

			let offset = 0;
			for (const chunk of chunks) {
				for (let channel = 0; channel < numChannels; channel++) {
					nativeChannels[channel].set(
						chunk.getChannelData(Math.min(channel, chunk.numberOfChannels - 1)),
						offset,
					);
				}
				offset += chunk.length;
			}

			const outputSamples = Math.ceil(
				totalSamples * (targetSampleRate / nativeSampleRate),
			);
			const offlineContext = new OfflineAudioContext(
				numChannels,
				outputSamples,
				targetSampleRate,
			);
			const nativeBuffer = audioContext.createBuffer(
				numChannels,
				totalSamples,
				nativeSampleRate,
			);

			for (let channel = 0; channel < numChannels; channel++) {
				nativeBuffer.copyToChannel(nativeChannels[channel], channel);
			}

			const sourceNode = offlineContext.createBufferSource();
			sourceNode.buffer = nativeBuffer;
			sourceNode.connect(offlineContext.destination);
			sourceNode.start(0);

			return await offlineContext.startRendering();
		} catch (error) {
			console.warn("Failed to decode clip audio (mediabunny) — trying WebAudio fallback:", error);
			return this.decodeClipBufferViaWebAudio({ clip, audioContext });
		} finally {
			input.dispose();
		}
	}

	private async getAudioSink({
		clip,
	}: {
		clip: AudioClipSource;
	}): Promise<AudioBufferSink | null> {
		const existingSink = this.sinks.get(clip.sourceKey);
		if (existingSink) return existingSink;
		if (this.failedSinkSources.has(clip.sourceKey)) return null;

		try {
			const input = new Input({
				source: createPlayableSource({ file: clip.file, url: clip.url }),
				formats: ALL_FORMATS,
			});
			const audioTrack = await input.getPrimaryAudioTrack();
			if (!audioTrack) {
				input.dispose();
				return null;
			}

			const sink = new AudioBufferSink(audioTrack);
			this.inputs.set(clip.sourceKey, input);
			this.sinks.set(clip.sourceKey, sink);
			return sink;
		} catch (error) {
			this.failedSinkSources.add(clip.sourceKey);
			console.warn(
				`Failed to initialize audio sink (source: ${
					clip.file.size > 0
						? `file bytes (${clip.file.size})`
						: `url ${clip.url ?? "(none)"}`
				}):`,
				error,
			);
			return null;
		}
	}
}
