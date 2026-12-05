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
 * Deterministic by construction: no randomness, fixed frame/hop, and profiles
 * come from a sorted per-bin percentile. Preview and export can therefore run
 * the same function over the same PCM and agree bit-for-bit.
 */

export interface NoiseReductionParams {
	/** Bypass when false. */
	enabled: boolean;
	/** How aggressively the estimated noise floor is subtracted, 0..24 dB. */
	strengthDb: number;
}

export const NOISE_REDUCTION_STRENGTH_MIN_DB = 0;
export const NOISE_REDUCTION_STRENGTH_MAX_DB = 24;

export const DEFAULT_NOISE_REDUCTION: NoiseReductionParams = {
	enabled: false,
	strengthDb: 12,
};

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

export interface DenoiseOptions {
	/** Channel-major samples. All channels must be the same length. */
	samples: Float32Array[];
	/** Analysis frame size; must be a power of two >= 64. Default 1024. */
	frameSize?: number;
	/** Frames whose per-bin magnitude falls at/below this percentile form the
	 * noise profile. Default 0.2 (the quietest fifth). */
	noisePercentile?: number;
}

export interface DenoiseResult {
	/** Denoised channel data, same shape as the input. */
	samples: Float32Array[];
	/** Frames analysed per channel (0 for a bypassed/empty pass). */
	frames: number;
}

const MIN_FRAME_SIZE = 64;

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
	sorted: number[];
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
 * Denoise channel-major PCM. Returns fresh arrays; the input is not mutated.
 * A disabled or zero-strength pass returns exact copies (no floating-point
 * round-trip), which is what "bypass" must mean for A/B comparison.
 */
export function denoisePcm(
	options: DenoiseOptions & { params: Partial<NoiseReductionParams> },
): DenoiseResult {
	const params = normalizeNoiseReductionParams(options.params);
	const input = options.samples;
	const copies = () => input.map((channel) => new Float32Array(channel));
	if (!params.enabled || params.strengthDb === 0 || input.length === 0) {
		return { samples: copies(), frames: 0 };
	}
	const length = input[0]?.length ?? 0;
	if (length === 0 || input.some((channel) => channel.length !== length)) {
		throw new Error("denoisePcm: every channel must have the same non-zero length");
	}

	const requestedFrame = options.frameSize ?? 1024;
	const frameSize = nextPowerOfTwo(Math.max(MIN_FRAME_SIZE, requestedFrame));
	const hop = frameSize / 2;
	const noisePercentile = Math.max(0.01, Math.min(1, options.noisePercentile ?? 0.2));
	const bins = frameSize / 2 + 1;
	// Pad both ends by one frame so every original sample is covered by the
	// same number of overlapping windows as the interior. Without this the
	// first/last samples are normalised by a near-zero window power and blow up.
	const offset = frameSize;
	const paddedLength = length + 2 * frameSize;
	const frameCount = Math.max(1, Math.ceil(paddedLength / hop));
	const window = hannWindow(frameSize);
	const windowPower = new Float64Array(paddedLength);
	for (let frame = 0; frame < frameCount; frame++) {
		const start = frame * hop;
		for (let i = 0; i < frameSize; i++) {
			const index = start + i;
			if (index >= 0 && index < paddedLength) windowPower[index] += window[i] * window[i];
		}
	}

	// The over-subtraction factor grows with strength; the spectral floor
	// shrinks so stronger settings leave less residual noise but can remove
	// more low-level detail. Strength 12 dB => alpha 2, floor -18 dB.
	const alpha = 1 + params.strengthDb / 12;
	const floorGain = Math.pow(10, -(params.strengthDb * 1.5) / 20);

	const paddedOutput = input.map(() => new Float64Array(paddedLength));
	const channels = input.length;
	const spectraReal: Float64Array[][] = [];
	const spectraImag: Float64Array[][] = [];

	// Pass 1: analyse and collect per-channel, per-bin magnitudes for the
	// noise profile. Independent channels must not share a profile.
	const magnitudes: Float64Array[][] = Array.from({ length: channels }, () =>
		Array.from({ length: bins }, () => new Float64Array(frameCount)),
	);
	for (let channel = 0; channel < channels; channel++) {
		spectraReal[channel] = [];
		spectraImag[channel] = [];
		for (let frame = 0; frame < frameCount; frame++) {
			const real = new Float64Array(frameSize);
			const imag = new Float64Array(frameSize);
			const start = frame * hop;
			for (let i = 0; i < frameSize; i++) {
				const paddedIndex = start + i - offset;
				real[i] =
					paddedIndex >= 0 && paddedIndex < length
						? input[channel][paddedIndex] * window[i]
						: 0;
			}
			fft({ real, imag, inverse: false });
			spectraReal[channel].push(real);
			spectraImag[channel].push(imag);
			for (let bin = 0; bin < bins; bin++) {
				magnitudes[channel][bin][frame] = Math.hypot(real[bin], imag[bin]);
			}
		}
	}

	// Frames that sit entirely inside the zero padding carry no signal. Counting
	// them would make silence the quietest "frame" and drag the low percentile
	// down to zero — for a clip shorter than the padding span the whole profile
	// would be zero and the pass would return its input untouched. Only frames
	// that overlap real samples may contribute to the noise estimate.
	const analysisFrames: number[] = [];
	for (let frame = 0; frame < frameCount; frame++) {
		const firstSample = frame * hop - offset;
		if (firstSample < length && firstSample + frameSize > 0) analysisFrames.push(frame);
	}

	const profiles: Float64Array[] = [];
	for (let channel = 0; channel < channels; channel++) {
		const profile = new Float64Array(bins);
		for (let bin = 0; bin < bins; bin++) {
			const values = analysisFrames
				.map((frame) => magnitudes[channel][bin][frame])
				.sort((a, b) => a - b);
			profile[bin] = percentile({ sorted: values, fraction: noisePercentile });
		}
		profiles.push(profile);
	}

	// Pass 2: subtract, apply the floor, inverse and overlap-add.
	for (let channel = 0; channel < channels; channel++) {
		for (let frame = 0; frame < frameCount; frame++) {
			const real = spectraReal[channel][frame];
			const imag = spectraImag[channel][frame];
			const profile = profiles[channel];
			for (let bin = 0; bin < bins; bin++) {
				const magnitude = Math.hypot(real[bin], imag[bin]);
				const cleaned = magnitude - alpha * profile[bin];
				const gain = magnitude < 1e-12 ? 1 : Math.max(floorGain, cleaned / magnitude);
				real[bin] *= gain;
				imag[bin] *= gain;
				if (bin > 0 && bin < frameSize / 2) {
					real[frameSize - bin] *= gain;
					imag[frameSize - bin] *= gain;
				}
			}
			fft({ real, imag, inverse: true });
			const start = frame * hop;
			for (let i = 0; i < frameSize; i++) {
				const index = start + i;
				if (index >= 0 && index < paddedLength) {
					paddedOutput[channel][index] += real[i] * window[i];
				}
			}
		}
	}

	const output = paddedOutput.map((padded) => {
		const channel = new Float32Array(length);
		for (let i = 0; i < length; i++) {
			const index = offset + i;
			channel[i] = windowPower[index] > 1e-12 ? padded[index] / windowPower[index] : 0;
		}
		return channel;
	});

	return { samples: output, frames: frameCount };
}
