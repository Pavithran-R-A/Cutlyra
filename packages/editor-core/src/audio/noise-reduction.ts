/**
 * Offline noise reduction for Cutlyra.
 *
 * This is a real spectral-subtraction denoiser, not a gate: each channel is
 * analysed in overlapping Hann-windowed frames, a per-bin noise profile is
 * estimated from the quietest frames, and the noise estimate is subtracted
 * from every frame's magnitude spectrum with a spectral floor so the residual
 * is smooth rather than musical noise. The inverse FFTs are overlap-added and
 * normalised by the summed window power, so a bypassed/zero-strength pass is
 * sample-identical and the output length is always the input length.
 *
 * MEMORY (the reason this file is shaped the way it is). The obvious
 * implementation keeps every frame's real/imaginary spectrum in RAM; at
 * 48 kHz stereo that is ~230 MB for one minute, 2.3 GB for ten and 6.9 GB for
 * thirty — an immediate OOM on a phone. This one never does:
 *
 *  - Pass 1 streams frames through two reusable FFT scratch buffers and keeps
 *    only a bounded per-bin profile sample store (`maxProfileFrames`, default
 *    512 doubles per bin, ~2.1 MB at 1024 frames). It is independent of clip
 *    length.
 *  - Pass 2 rebuilds each spectrum from the source PCM, applies the gain in
 *    place, inverse-transforms into one two-frame overlap-add accumulator and
 *    flushes a completed hop immediately (with 50 % overlap only frames f-1
 *    and f touch any output hop, so nothing older must be retained).
 *  - No temporary files are created at all, so there is nothing to orphan or
 *    leak on cancellation.
 *
 * Working set is therefore constant (~2.6 MB plus the caller's own PCM and the
 * result arrays) whether the clip is ten seconds or thirty minutes;
 * `estimateDenoiseWorkingBytes` reports it and the profile store is bounded by
 * `NOISE_REDUCTION_PROFILE_SAMPLE_BUDGET` for *every* frame-size / cap
 * combination, so no option can drive the allocation up.
 *
 * The caller's decoded PCM and the returned arrays are still proportional to
 * duration. That is the application layer's problem, not this function's: the
 * app reads and writes PCM through a bounded cache (`processed-audio.ts`)
 * that spills long clips to disk instead of holding four bytes per sample per
 * channel in RAM. Keeping this core allocation-free for long input is what
 * makes that possible.
 *
 * COOPERATION. `denoisePcm` is synchronous. `denoisePcmAsync` drives the exact
 * same generator body but yields to the event loop between report checkpoints,
 * so a long clip does not block a UI thread and an `AbortController` can fire
 * from a tap handler while the work is in progress. Both paths produce
 * bit-identical output.
 *
 * PROFILE APPROXIMATION. For clips with more than the effective profile
 * capacity analysis frames the profile is a deterministic uniform subsample
 * (every `stride`-th frame, `stride = ceil(analysisFrames / capacity)`)
 * instead of every frame. It is a pure integer selection — no randomness — so
 * the TypeScript model and the Kotlin port select exactly the same frames and
 * stay bit-exact; clips small enough to fit the cap (which includes every
 * parity fixture) are unaffected and produce the same samples as before. See
 * `NOISE_REDUCTION_ALGORITHM_VERSION`.
 *
 * Deterministic by construction: no randomness, fixed frame/hop, and profiles
 * come from a sorted per-bin percentile of a fixed selection of frames.
 * Preview and export can therefore run the same function over the same PCM and
 * agree bit-for-bit.
 */

export interface NoiseReductionParams {
	/** Bypass when false. */
	enabled: boolean;
	/** How aggressively the estimated noise floor is subtracted, 0..24 dB.
	 * This is a processing strength, not a guaranteed reduction. */
	strengthDb: number;
}

export const NOISE_REDUCTION_STRENGTH_MIN_DB = 0;
export const NOISE_REDUCTION_STRENGTH_MAX_DB = 24;

export const DEFAULT_NOISE_REDUCTION: NoiseReductionParams = {
	enabled: false,
	strengthDb: 12,
};

/**
 * Bump when the processed PCM for the same input/settings could change. It is
 * part of the processed-audio cache identity, so a bump invalidates caches
 * written by an older renderer instead of silently mixing two renderings.
 *
 * 2 — bounded-memory streaming implementation. Output is unchanged for clips
 *     within the profile sample cap; longer clips use a strided profile.
 */
export const NOISE_REDUCTION_ALGORITHM_VERSION = 2;

/** Per-bin profile samples retained in pass 1. ~2.1 MB at a 1024 frame. */
export const NOISE_REDUCTION_MAX_PROFILE_FRAMES = 512;

/** Hard ceiling accepted for `maxProfileFrames`, so memory can never be
 * unbounded through an option. */
export const NOISE_REDUCTION_PROFILE_CAP = 8192;

/** Frames smaller than this cannot resolve speech-band detail. */
export const NOISE_REDUCTION_MIN_FRAME_SIZE = 64;

/** Ceiling on the analysis frame. Also what a caller gets by rounding up. */
export const NOISE_REDUCTION_MAX_FRAME_SIZE = 16_384;

/**
 * Absolute ceiling on profile samples (per-bin values × frames) retained in
 * pass 1: 16 MiB of Float64. The effective capacity is the smallest of the
 * requested cap, `NOISE_REDUCTION_PROFILE_CAP` and this budget divided by the
 * bin count, so the working set stays bounded for a 16 k-point frame as well
 * as for the default 1 k-point one.
 */
export const NOISE_REDUCTION_PROFILE_SAMPLE_BUDGET = 2_097_152;

export function clampNoiseReductionStrength(value: number): number {
	if (!Number.isFinite(value)) return DEFAULT_NOISE_REDUCTION.strengthDb;
	return Math.max(
		NOISE_REDUCTION_STRENGTH_MIN_DB,
		Math.min(NOISE_REDUCTION_STRENGTH_MAX_DB, value),
	);
}

export function normalizeNoiseReductionParams(
	input: Partial<NoiseReductionParams> | undefined,
): NoiseReductionParams {
	return {
		enabled: input?.enabled === true,
		strengthDb: clampNoiseReductionStrength(
			input?.strengthDb ?? DEFAULT_NOISE_REDUCTION.strengthDb,
		),
	};
}

/**
 * Structural cancellation handle. `AbortSignal` satisfies it, so callers pass a
 * controller's signal without this package depending on DOM types.
 */
export interface DenoiseCancellation {
	readonly aborted: boolean;
}

export interface DenoiseProgress {
	/** 0..1 across every channel and both passes. Monotonic; 1 is only
	 * reported once the whole operation has completed. */
	fraction: number;
	/** 1 = profile analysis, 2 = subtraction and overlap-add. */
	pass: 1 | 2;
}

export interface DenoiseOptions {
	/** Channel-major samples. All channels must be the same length. */
	samples: Float32Array[];
	/** Analysis frame size; must be a finite number. Values are clamped into
	 * [`NOISE_REDUCTION_MIN_FRAME_SIZE`, `NOISE_REDUCTION_MAX_FRAME_SIZE`] and
	 * rounded up to a power of two. Default 1024. */
	frameSize?: number;
	/** Frames whose per-bin magnitude falls at/below this percentile form the
	 * noise profile. Default 0.2 (the quietest fifth). Must be finite. */
	noisePercentile?: number;
	/** Upper bound on the frames sampled for the profile (default 512, capped
	 * at `NOISE_REDUCTION_PROFILE_CAP` and by the profile sample budget).
	 * Longer clips are subsampled. */
	maxProfileFrames?: number;
	/** Polled between frames; aborting throws a named `AbortError` and leaves
	 * the input untouched. */
	cancellation?: DenoiseCancellation;
	/** Called at a bounded number of steps per pass (never per sample). */
	onProgress?: (progress: DenoiseProgress) => void;
}

export interface DenoiseResult {
	/** Denoised channel data, same shape as the input. */
	samples: Float32Array[];
	/** Frames processed per channel (0 for a bypassed/empty pass). */
	frames: number;
	/** Analysis frames that contributed to the profile (<= maxProfileFrames). */
	profileFrames: number;
	/** Uniform stride used to subsample the profile (1 = every frame). */
	profileStride: number;
}

const MIN_FRAME_SIZE = NOISE_REDUCTION_MIN_FRAME_SIZE;
const REPORT_STEPS = 200;

/**
 * Intermediate progress never reaches 1: only the final report does, so a
 * progress bar at 100 % always means the whole operation finished.
 */
const MAX_IN_PROGRESS = 0.999;

function nextPowerOfTwo(value: number): number {
	let size = MIN_FRAME_SIZE;
	while (size < value) size <<= 1;
	return size;
}

/**
 * In-place iterative radix-2 complex FFT. `real`/`imag` length must be a power
 * of two. Kept local so the denoiser has no runtime dependency and the same
 * numerical path is exercised on every platform (the Kotlin port mirrors it).
 */
function fft({
	real,
	imag,
	inverse,
}: {
	real: Float64Array;
	imag: Float64Array;
	inverse: boolean;
}): void {
	const size = real.length;
	for (let i = 1, j = 0; i < size; i++) {
		let bit = size >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) {
			const tr = real[i];
			real[i] = real[j];
			real[j] = tr;
			const ti = imag[i];
			imag[i] = imag[j];
			imag[j] = ti;
		}
	}
	const sign = inverse ? 1 : -1;
	for (let length = 2; length <= size; length <<= 1) {
		const angle = (sign * 2 * Math.PI) / length;
		const wReal = Math.cos(angle);
		const wImag = Math.sin(angle);
		for (let start = 0; start < size; start += length) {
			let curReal = 1;
			let curImag = 0;
			for (let k = 0; k < length / 2; k++) {
				const a = start + k;
				const b = a + length / 2;
				const evenReal = real[a];
				const evenImag = imag[a];
				const oddReal = real[b] * curReal - imag[b] * curImag;
				const oddImag = real[b] * curImag + imag[b] * curReal;
				real[a] = evenReal + oddReal;
				imag[a] = evenImag + oddImag;
				real[b] = evenReal - oddReal;
				imag[b] = evenImag - oddImag;
				const nextReal = curReal * wReal - curImag * wImag;
				curImag = curReal * wImag + curImag * wReal;
				curReal = nextReal;
			}
		}
	}
	if (inverse) {
		for (let i = 0; i < size; i++) {
			real[i] /= size;
			imag[i] /= size;
		}
	}
}

function hannWindow(size: number): Float64Array {
	const window = new Float64Array(size);
	for (let i = 0; i < size; i++) {
		window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
	}
	return window;
}

/** Median-of-low percentile for the per-bin noise profile. */
function percentile({
	sorted,
	fraction,
}: {
	sorted: ArrayLike<number>;
	fraction: number;
}): number {
	if (sorted.length === 0) return 0;
	const index = Math.min(
		sorted.length - 1,
		Math.max(0, Math.floor(fraction * (sorted.length - 1))),
	);
	return sorted[index];
}

/**
 * Resolve and validate the analysis frame. Non-finite values are rejected
 * (they used to propagate NaNs into every output sample); finite values are
 * clamped into the documented range and rounded up to a power of two.
 */
function resolveFrameSize(frameSize: number | undefined): number {
	if (frameSize === undefined) return 1024;
	if (!Number.isFinite(frameSize)) {
		throw new RangeError("noise reduction: frameSize must be a finite number");
	}
	const requested = Math.min(
		NOISE_REDUCTION_MAX_FRAME_SIZE,
		Math.max(MIN_FRAME_SIZE, Math.floor(frameSize)),
	);
	return nextPowerOfTwo(requested);
}

/**
 * Effective profile capacity: the requested cap clamped to
 * `NOISE_REDUCTION_PROFILE_CAP` and to the profile sample budget for this bin
 * count. Numeric out-of-range values are clamped (documented) so old callers
 * keep working; non-finite ones are rejected.
 */
function resolveProfileCapacity({
	maxProfileFrames,
	bins,
}: {
	maxProfileFrames: number | undefined;
	bins: number;
}): number {
	const requested = maxProfileFrames ?? NOISE_REDUCTION_MAX_PROFILE_FRAMES;
	if (!Number.isFinite(requested)) {
		throw new RangeError(
			"noise reduction: maxProfileFrames must be a finite number",
		);
	}
	const capped = Math.min(NOISE_REDUCTION_PROFILE_CAP, Math.floor(requested));
	const budgeted = Math.floor(NOISE_REDUCTION_PROFILE_SAMPLE_BUDGET / bins);
	return Math.max(1, Math.min(capped, budgeted));
}

function resolveNoisePercentile(noisePercentile: number | undefined): number {
	if (noisePercentile === undefined) return 0.2;
	if (!Number.isFinite(noisePercentile)) {
		throw new RangeError(
			"noise reduction: noisePercentile must be a finite number",
		);
	}
	return Math.max(0.01, Math.min(1, noisePercentile));
}

/**
 * Bytes the denoiser itself allocates, independent of clip length: the profile
 * sample store, one sort scratch buffer, two FFT frames, the two-frame
 * overlap-add accumulator, and the window tables. The caller's PCM and the
 * returned arrays are not counted here.
 */
export function estimateDenoiseWorkingBytes(
	options: { frameSize?: number; maxProfileFrames?: number } = {},
): number {
	const frame = resolveFrameSize(options.frameSize);
	const bins = frame / 2 + 1;
	const capacity = resolveProfileCapacity({
		maxProfileFrames: options.maxProfileFrames,
		bins,
	});
	const profileStore = capacity * bins * 8;
	const sortScratch = capacity * 8;
	const fftScratch = frame * 8 * 2;
	const accumulator = frame * 8;
	const windows = frame * 8 * 3;
	return profileStore + sortScratch + fftScratch + accumulator + windows;
}

function abortError(): Error {
	const error = new Error("noise reduction cancelled");
	error.name = "AbortError";
	return error;
}

/**
 * The one implementation, written as a generator so the synchronous entry
 * point, the cooperative entry point and any future worker bridge all run the
 * identical instruction sequence (and therefore produce identical samples).
 */
function* denoiseGenerator(
	options: DenoiseOptions & { params: Partial<NoiseReductionParams> },
): Generator<void, DenoiseResult, void> {
	const params = normalizeNoiseReductionParams(options.params);
	const input = options.samples;
	const copies = () => input.map((channel) => new Float32Array(channel));
	if (!params.enabled || params.strengthDb === 0 || input.length === 0) {
		return {
			samples: copies(),
			frames: 0,
			profileFrames: 0,
			profileStride: 1,
		};
	}
	const length = input[0]?.length ?? 0;
	if (length === 0 || input.some((channel) => channel.length !== length)) {
		throw new Error(
			"denoisePcm: every channel must have the same non-zero length",
		);
	}

	const frameSize = resolveFrameSize(options.frameSize);
	const hop = frameSize / 2;
	const bins = frameSize / 2 + 1;
	const capacity = resolveProfileCapacity({
		maxProfileFrames: options.maxProfileFrames,
		bins,
	});
	const noisePercentile = resolveNoisePercentile(options.noisePercentile);
	// Pad both ends by one frame so every original sample is covered by the
	// same number of overlapping windows as the interior. Without this the
	// first/last samples are normalised by a near-zero window power and blow up.
	const offset = frameSize;
	const paddedLength = length + 2 * frameSize;
	const frameCount = Math.max(1, Math.ceil(paddedLength / hop));
	const window = hannWindow(frameSize);
	const windowSquared = new Float64Array(frameSize);
	for (let i = 0; i < frameSize; i++) windowSquared[i] = window[i] * window[i];

	// Frames that sit entirely inside the zero padding carry no signal. Counting
	// them would make silence the quietest "frame" and drag the low percentile
	// down to zero — for a clip shorter than the padding span the whole profile
	// would be zero and the pass would return its input untouched. Only frames
	// that overlap real samples may contribute to the noise estimate.
	let analysisCount = 0;
	for (let frame = 0; frame < frameCount; frame++) {
		const firstSample = frame * hop - offset;
		if (firstSample < length && firstSample + frameSize > 0) analysisCount++;
	}
	const analysisTotal = Math.max(1, analysisCount);
	const stride = Math.max(1, Math.ceil(analysisCount / capacity));
	const profileFrames = Math.max(1, Math.ceil(analysisCount / stride));

	// The over-subtraction factor grows with strength; the spectral floor
	// shrinks so stronger settings leave less residual noise but can remove
	// more low-level detail. Strength 12 dB => alpha 2, floor -18 dB.
	const alpha = 1 + params.strengthDb / 12;
	const floorGain = Math.pow(10, -(params.strengthDb * 1.5) / 20);

	const reportEvery = Math.max(1, Math.floor(frameCount / REPORT_STEPS));
	const checkCancelled = () => {
		if (options.cancellation?.aborted) throw abortError();
	};

	// Progress is reported over the whole job: every channel contributes an
	// equal slice, and within a channel pass 1 covers [0, 0.5] and pass 2
	// [0.5, 1]. It never moves backwards and intermediate values stay below 1,
	// so 100 % can only be the finished operation.
	const channelCount = input.length;
	let lastFraction = 0;
	const emit = ({ fraction, pass }: DenoiseProgress) => {
		const bounded = Math.max(
			lastFraction,
			Math.min(MAX_IN_PROGRESS, Math.max(0, fraction)),
		);
		lastFraction = bounded;
		options.onProgress?.({ fraction: bounded, pass });
	};

	// Reusable scratch shared by every frame and every channel; this is what
	// keeps the working set constant.
	const real = new Float64Array(frameSize);
	const imag = new Float64Array(frameSize);

	// Pass 1: analyse and collect per-channel, per-bin magnitudes for the noise
	// profile. Channels must not share a profile, so the store is refilled for
	// each channel and only the finished profile is retained.
	const profileStore = new Float64Array(bins * profileFrames);
	const sortScratch = new Float64Array(profileFrames);
	const profiles = new Float64Array(bins);
	const result: Float32Array[] = [];
	for (let channel = 0; channel < channelCount; channel++) {
		const channelBase = channel / channelCount;
		const channelScale = 1 / channelCount;
		const local = (value: number) => channelBase + channelScale * value;
		const source = input[channel];
		let analysisOrdinal = 0;
		for (let frame = 0; frame < frameCount; frame++) {
			if (frame % reportEvery === 0) {
				checkCancelled();
				yield;
				emit({
					fraction: local(0.5 * (analysisOrdinal / analysisTotal)),
					pass: 1,
				});
			}
			const firstSample = frame * hop - offset;
			const isAnalysis = firstSample < length && firstSample + frameSize > 0;
			if (!isAnalysis) continue;
			const take = analysisOrdinal % stride === 0;
			const slot = take ? analysisOrdinal / stride : -1;
			analysisOrdinal++;
			if (!take) continue;

			for (let i = 0; i < frameSize; i++) {
				const index = firstSample + i;
				real[i] = index >= 0 && index < length ? source[index] * window[i] : 0;
				imag[i] = 0;
			}
			fft({ real, imag, inverse: false });
			const base = slot * bins;
			for (let bin = 0; bin < bins; bin++) {
				profileStore[base + bin] = Math.hypot(real[bin], imag[bin]);
			}
		}

		for (let bin = 0; bin < bins; bin++) {
			for (let sample = 0; sample < profileFrames; sample++) {
				sortScratch[sample] = profileStore[sample * bins + bin];
			}
			sortScratch.sort();
			profiles[bin] = percentile({
				sorted: sortScratch,
				fraction: noisePercentile,
			});
		}
		checkCancelled();
		yield;
		emit({ fraction: local(0.5), pass: 1 });

		// Pass 2 for this channel: subtract, apply the floor, inverse and
		// overlap-add one hop at a time. With 50 % overlap only frames f-1 and f
		// contribute to the hop [f*hop, f*hop+hop), so a two-frame accumulator
		// is the whole history we need.
		const output = new Float32Array(length);
		const accumulator = new Float64Array(frameSize);
		for (let frame = 0; frame < frameCount; frame++) {
			if (frame % reportEvery === 0) {
				checkCancelled();
				yield;
				emit({ fraction: local(0.5 + 0.5 * (frame / frameCount)), pass: 2 });
			}
			const start = frame * hop;
			for (let i = 0; i < frameSize; i++) {
				const index = start + i - offset;
				real[i] = index >= 0 && index < length ? source[index] * window[i] : 0;
				imag[i] = 0;
			}
			fft({ real, imag, inverse: false });
			for (let bin = 0; bin < bins; bin++) {
				const magnitude = Math.hypot(real[bin], imag[bin]);
				const cleaned = magnitude - alpha * profiles[bin];
				const gain =
					magnitude < 1e-12 ? 1 : Math.max(floorGain, cleaned / magnitude);
				real[bin] *= gain;
				imag[bin] *= gain;
				if (bin > 0 && bin < frameSize / 2) {
					real[frameSize - bin] *= gain;
					imag[frameSize - bin] *= gain;
				}
			}
			fft({ real, imag, inverse: true });
			for (let i = 0; i < frameSize; i++) accumulator[i] += real[i] * window[i];

			// The first hop of this frame is complete now; normalise it by the
			// summed window power of the frames that overlap it (f-1 then f, the
			// same order the old whole-clip accumulator used).
			for (let j = 0; j < hop; j++) {
				const index = start + j;
				if (index < 0 || index >= paddedLength) continue;
				let power = 0;
				if (frame >= 1) power += windowSquared[index - (frame - 1) * hop];
				power += windowSquared[index - start];
				const target = index - offset;
				if (target >= 0 && target < length) {
					output[target] = power > 1e-12 ? accumulator[j] / power : 0;
				}
			}
			for (let j = 0; j < hop; j++) {
				accumulator[j] = accumulator[j + hop];
				accumulator[j + hop] = 0;
			}
		}
		result.push(output);
		checkCancelled();
		yield;
		emit({ fraction: local(1), pass: 2 });
	}

	// The only report that may carry 1.
	options.onProgress?.({ fraction: 1, pass: 2 });
	return {
		samples: result,
		frames: frameCount,
		profileFrames,
		profileStride: stride,
	};
}

/**
 * Denoise channel-major PCM. Returns fresh arrays; the input is not mutated.
 * A disabled or zero-strength pass returns exact copies (no floating-point
 * round-trip), which is what "bypass" must mean for A/B comparison.
 */
export function denoisePcm(
	options: DenoiseOptions & { params: Partial<NoiseReductionParams> },
): DenoiseResult {
	const iterator = denoiseGenerator(options);
	for (;;) {
		const step = iterator.next();
		if (step.done) return step.value;
	}
}

/** Yield to the event loop so a UI thread is never blocked by a long clip. */
/**
 * Internals shared with `streaming-noise-reduction.ts`, which replays the same
 * arithmetic over windows. Exposed as one object rather than exported one by
 * one so the public surface of this module stays the denoise entry points.
 */
export const noiseReductionInternals = {
	abortError,
	fft,
	hannWindow,
	percentile,
	resolveFrameSize,
	resolveNoisePercentile,
	resolveProfileCapacity,
	MAX_IN_PROGRESS,
	REPORT_STEPS,
} as const;

function yieldToEventLoop(): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, 0);
	});
}

/**
 * Longest a single chunk may run before the driver hands the thread back.
 * Small enough that taps and animation frames stay responsive, large enough
 * that timer granularity (which is milliseconds, not microseconds) does not
 * dominate the actual processing time.
 */
export const DENOISE_ASYNC_SLICE_MS = 8;

function monotonicNow(): number {
	return globalThis.performance?.now?.() ?? Date.now();
}

/**
 * Cooperative variant of `denoisePcm`: identical samples, but it yields to the
 * event loop between checkpoints so callers can keep a UI responsive and abort
 * from outside the processing path. Cancellation is polled between chunks, not
 * inside a blocked run, and rejecting leaves the input untouched.
 */
export async function denoisePcmAsync(
	options: DenoiseOptions & { params: Partial<NoiseReductionParams> },
): Promise<DenoiseResult> {
	const iterator = denoiseGenerator(options);
	let sliceStarted = monotonicNow();
	for (;;) {
		const step = iterator.next();
		if (step.done) return step.value;
		if (monotonicNow() - sliceStarted < DENOISE_ASYNC_SLICE_MS) continue;
		await yieldToEventLoop();
		sliceStarted = monotonicNow();
	}
}
