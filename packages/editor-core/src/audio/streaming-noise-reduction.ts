/**
 * Bounded-memory denoising over a random-access source and an incremental sink.
 *
 * `denoisePcm` takes the whole clip as `Float32Array`s and returns the whole
 * processed clip, so a thirty-minute stereo source needs ~690 MB of PCM in and
 * another ~690 MB out before the cache can help — the DSP scratch being
 * constant does not make the application constant. This driver runs the same
 * arithmetic over windows instead: the source is read in blocks, pass 1 keeps
 * only the bounded profile store, and pass 2 hands completed hops to a sink.
 *
 * The instruction sequence mirrors `denoiseGenerator` exactly, in the same
 * order, so the samples are bit-identical; the tests assert that against
 * `denoisePcm` rather than trusting it.
 */
import {
	type DenoiseCancellation,
	type DenoiseProgress,
	type NoiseReductionParams,
	noiseReductionInternals,
	normalizeNoiseReductionParams,
} from "./noise-reduction";

const {
	abortError,
	fft,
	hannWindow,
	percentile,
	resolveFrameSize,
	resolveNoisePercentile,
	resolveProfileCapacity,
	MAX_IN_PROGRESS,
	REPORT_STEPS,
} = noiseReductionInternals;

/** Random-access PCM: one bounded window of one channel, zero-padded outside
 *  `[0, frameCount)`. */
export interface DenoisePcmSource {
	readonly channelCount: number;
	readonly frameCount: number;
	read(request: {
		channel: number;
		startFrame: number;
		frameCount: number;
	}): Promise<Float32Array>;
}

/** Receives completed output hops in ascending order, one channel at a time. */
export interface DenoisePcmSink {
	write(request: {
		channel: number;
		startFrame: number;
		samples: Float32Array;
	}): Promise<void>;
}

export interface DenoiseStreamOptions {
	source: DenoisePcmSource;
	sink: DenoisePcmSink;
	params: Partial<NoiseReductionParams>;
	frameSize?: number;
	noisePercentile?: number;
	maxProfileFrames?: number;
	cancellation?: DenoiseCancellation;
	onProgress?: (progress: DenoiseProgress) => void;
	/** Source frames held at once. Defaults to four analysis frames, which is
	 *  independent of clip length. */
	blockFrames?: number;
}

export interface DenoiseStreamResult {
	frames: number;
	profileFrames: number;
	profileStride: number;
	/** Largest number of source frames the reader held simultaneously. */
	peakResidentFrames: number;
}

export async function denoisePcmStreaming(
	options: DenoiseStreamOptions,
): Promise<DenoiseStreamResult> {
	const params = normalizeNoiseReductionParams(options.params);
	const { source, sink } = options;
	const channelCount = source.channelCount;
	const length = source.frameCount;
	if (!Number.isInteger(channelCount) || channelCount <= 0) {
		throw new RangeError("noise reduction: source must have at least one channel");
	}
	if (!Number.isFinite(length) || length <= 0) {
		throw new RangeError("noise reduction: source must have at least one frame");
	}

	const frameSize = resolveFrameSize(options.frameSize);
	const hop = frameSize / 2;
	const bins = frameSize / 2 + 1;
	const capacity = resolveProfileCapacity({
		maxProfileFrames: options.maxProfileFrames,
		bins,
	});
	const noisePercentile = resolveNoisePercentile(options.noisePercentile);
	const offset = frameSize;
	const paddedLength = length + 2 * frameSize;
	const frameCount = Math.max(1, Math.ceil(paddedLength / hop));
	const window = hannWindow(frameSize);
	const windowSquared = new Float64Array(frameSize);
	for (let i = 0; i < frameSize; i++) windowSquared[i] = window[i] * window[i];

	let analysisCount = 0;
	for (let frame = 0; frame < frameCount; frame++) {
		const firstSample = frame * hop - offset;
		if (firstSample < length && firstSample + frameSize > 0) analysisCount++;
	}
	const analysisTotal = Math.max(1, analysisCount);
	const stride = Math.max(1, Math.ceil(analysisCount / capacity));
	const profileFrames = Math.max(1, Math.ceil(analysisCount / stride));

	const alpha = 1 + params.strengthDb / 12;
	const floorGain = Math.pow(10, -(params.strengthDb * 1.5) / 20);
	const reportEvery = Math.max(1, Math.floor(frameCount / REPORT_STEPS));

	const checkCancelled = () => {
		if (options.cancellation?.aborted) throw abortError();
	};
	let lastFraction = 0;
	const emit = ({ fraction, pass }: DenoiseProgress) => {
		const bounded = Math.max(
			lastFraction,
			Math.min(MAX_IN_PROGRESS, Math.max(0, fraction)),
		);
		lastFraction = bounded;
		options.onProgress?.({ fraction: bounded, pass });
	};

	const blockFrames = resolveBlockFrames({
		requested: options.blockFrames,
		frameSize,
	});
	const reader = new BlockPcmReader({ source, blockFrames, frameSize });

	// Bypass: the in-memory denoiser returns exact copies when the pass is off
	// or at zero strength, so the streaming driver copies hops and skips the
	// transform entirely rather than round-tripping through the STFT.
	if (!params.enabled || params.strengthDb === 0) {
		for (let channel = 0; channel < channelCount; channel++) {
			for (let start = 0; start < length; start += hop) {
				checkCancelled();
				const count = Math.min(hop, length - start);
				const samples = await reader.read({ channel, startFrame: start });
				await sink.write({
					channel,
					startFrame: start,
					samples: samples.subarray(0, count),
				});
			}
		}
		options.onProgress?.({ fraction: 1, pass: 2 });
		return {
			frames: frameCount,
			profileFrames,
			profileStride: stride,
			peakResidentFrames: reader.peakResidentFrames,
		};
	}

	const real = new Float64Array(frameSize);
	const imag = new Float64Array(frameSize);
	const profileStore = new Float64Array(bins * profileFrames);
	const sortScratch = new Float64Array(profileFrames);
	const profiles = new Float64Array(bins);
	const accumulator = new Float64Array(frameSize);

	for (let channel = 0; channel < channelCount; channel++) {
		const channelBase = channel / channelCount;
		const channelScale = 1 / channelCount;
		const local = (value: number) => channelBase + channelScale * value;

		let analysisOrdinal = 0;
		for (let frame = 0; frame < frameCount; frame++) {
			if (frame % reportEvery === 0) {
				checkCancelled();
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

			const samples = await reader.read({ channel, startFrame: firstSample });
			for (let i = 0; i < frameSize; i++) {
				real[i] = samples[i] * window[i];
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
		emit({ fraction: local(0.5), pass: 1 });

		const hopOut = new Float32Array(hop);
		accumulator.fill(0);
		for (let frame = 0; frame < frameCount; frame++) {
			checkCancelled();
			const start = frame * hop;
			const samples = await reader.read({
				channel,
				startFrame: start - offset,
			});
			for (let i = 0; i < frameSize; i++) {
				real[i] = samples[i] * window[i];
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

			// The hop [start, start + hop) is complete now. Only the part that
			// lands inside the real clip is published; the rest is padding.
			let firstWritten = -1;
			let lastWritten = -1;
			for (let j = 0; j < hop; j++) {
				const index = start + j;
				if (index < 0 || index >= paddedLength) continue;
				let power = 0;
				if (frame >= 1) power += windowSquared[index - (frame - 1) * hop];
				power += windowSquared[index - start];
				const target = index - offset;
				if (target >= 0 && target < length) {
					hopOut[j] = power > 1e-12 ? accumulator[j] / power : 0;
					if (firstWritten < 0) firstWritten = j;
					lastWritten = j;
				} else {
					hopOut[j] = 0;
				}
			}
			for (let j = 0; j < hop; j++) {
				accumulator[j] = accumulator[j + hop];
				accumulator[j + hop] = 0;
			}

			if (firstWritten >= 0 && lastWritten >= firstWritten) {
				await sink.write({
					channel,
					startFrame: start + firstWritten - offset,
					samples: hopOut.subarray(firstWritten, lastWritten + 1),
				});
			}
			if (frame % reportEvery === 0) {
				emit({ fraction: local(0.5 + 0.5 * (frame / frameCount)), pass: 2 });
			}
		}
		checkCancelled();
		emit({ fraction: local(1), pass: 2 });
	}

	// The only report that may carry 1.
	options.onProgress?.({ fraction: 1, pass: 2 });
	return {
		frames: frameCount,
		profileFrames,
		profileStride: stride,
		peakResidentFrames: reader.peakResidentFrames,
	};
}

/**
 * Hard ceiling for one source read (4 194 304 frames). A block this large is
 * ~16 MiB per channel — the point is that it is a CONSTANT, not that it is
 * generous: an infinite or NaN request would otherwise reach an allocation.
 */
export const MAX_BLOCK_FRAMES = 1 << 22;

/** Resolve and clamp the block size. Non-finite input is a programming error. */
function resolveBlockFrames({
	requested,
	frameSize,
}: {
	requested?: number;
	frameSize: number;
}): number {
	if (requested === undefined) return frameSize * 4;
	if (!Number.isFinite(requested) || !Number.isInteger(requested)) {
		throw new RangeError(
			`noise reduction: blockFrames must be a finite integer, received ${requested}`,
		);
	}
	return Math.min(MAX_BLOCK_FRAMES, Math.max(frameSize, requested));
}

/**
 * Bounded random-access reader. Holds at most `MAX_CACHED_BLOCKS` decoded
 * blocks, so a pass never depends on clip length.
 */
const MAX_CACHED_BLOCKS = 4;

class BlockPcmReader {
	private readonly source: DenoisePcmSource;
	private readonly blockFrames: number;
	private readonly frameSize: number;
	private readonly blocks = new Map<string, Float32Array>();
	private readonly order: string[] = [];
	peakResidentFrames = 0;

	constructor({
		source,
		blockFrames,
		frameSize,
	}: {
		source: DenoisePcmSource;
		blockFrames: number;
		frameSize: number;
	}) {
		this.source = source;
		this.blockFrames = blockFrames;
		this.frameSize = frameSize;
	}

	async read({
		channel,
		startFrame,
	}: {
		channel: number;
		startFrame: number;
	}): Promise<Float32Array> {
		const out = new Float32Array(this.frameSize);
		let written = 0;
		let cursor = startFrame;
		while (written < this.frameSize) {
			const blockIndex = Math.floor(cursor / this.blockFrames);
			const blockStart = blockIndex * this.blockFrames;
			const block = await this.load({ channel, blockIndex, blockStart });
			const within = cursor - blockStart;
			const take = Math.min(this.frameSize - written, this.blockFrames - within);
			out.set(block.subarray(within, within + take), written);
			written += take;
			cursor += take;
		}
		return out;
	}

	private async load({
		channel,
		blockIndex,
		blockStart,
	}: {
		channel: number;
		blockIndex: number;
		blockStart: number;
	}): Promise<Float32Array> {
		const key = `${channel}:${blockIndex}`;
		const cached = this.blocks.get(key);
		if (cached) return cached;

		const window = await this.source.read({
			channel,
			startFrame: blockStart,
			frameCount: this.blockFrames,
		});
		if (!(window instanceof Float32Array) || window.length !== this.blockFrames) {
			throw new Error(
				"noise reduction: source returned a window of the wrong shape",
			);
		}
		const copy = new Float32Array(this.blockFrames);
		copy.set(window);
		this.blocks.set(key, copy);
		this.order.push(key);
		while (this.order.length > MAX_CACHED_BLOCKS) {
			const evicted = this.order.shift();
			if (evicted) this.blocks.delete(evicted);
		}
		this.peakResidentFrames = Math.max(
			this.peakResidentFrames,
			this.blocks.size * this.blockFrames,
		);
		return copy;
	}
}
