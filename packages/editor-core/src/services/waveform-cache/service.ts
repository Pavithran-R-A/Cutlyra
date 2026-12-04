"use client";

import { createAudioContext } from "@/media/audio";
import {
	buildSourceWaveformSummary,
	type SourceWaveformSummary,
} from "@/media/waveform-summary";

interface GetSourceWaveformSummaryArgs {
	sourceKey: string;
	audioBuffer?: AudioBuffer;
	sourceFile?: File;
	audioUrl?: string;
	signal?: AbortSignal;
}

const MAX_WAVEFORM_CACHE_ENTRIES = 16;

export class WaveformCache {
	private summaries = new Map<string, Promise<SourceWaveformSummary>>();

	getSourceSummary({
		sourceKey,
		audioBuffer,
		sourceFile,
		audioUrl,
		signal,
	}: GetSourceWaveformSummaryArgs): Promise<SourceWaveformSummary> {
		const existing = this.summaries.get(sourceKey);
		if (existing) {
			// LRU touch.
			this.summaries.delete(sourceKey);
			this.summaries.set(sourceKey, existing);
			return existing;
		}

		if (signal?.aborted) {
			return Promise.reject(new Error("Waveform build aborted"));
		}

		// Bounded cache: evict oldest when full.
		while (this.summaries.size >= MAX_WAVEFORM_CACHE_ENTRIES) {
			const oldest = this.summaries.keys().next().value;
			if (oldest === undefined) break;
			this.summaries.delete(oldest);
		}

		const promise = this.buildSummary({
			sourceKey,
			audioBuffer,
			sourceFile,
			audioUrl,
			signal,
		}).catch((error) => {
			this.summaries.delete(sourceKey);
			throw error;
		});

		this.summaries.set(sourceKey, promise);
		return promise;
	}

	clearSource({ sourceKey }: { sourceKey: string }): void {
		this.summaries.delete(sourceKey);
	}

	clearAll(): void {
		this.summaries.clear();
	}

	private async buildSummary({
		sourceKey,
		audioBuffer,
		sourceFile,
		audioUrl,
		signal,
	}: GetSourceWaveformSummaryArgs): Promise<SourceWaveformSummary> {
		const throwIfAborted = () => {
			if (signal?.aborted) {
				throw new Error("Waveform build aborted");
			}
		};
		if (audioBuffer) {
			return buildSourceWaveformSummary({ sourceKey, buffer: audioBuffer });
		}

		let arrayBuffer: ArrayBuffer | null = null;
		if (sourceFile && sourceFile.size > 0) {
			arrayBuffer = await sourceFile.arrayBuffer();
			throwIfAborted();
		} else if (audioUrl) {
			// NOT gated on response.ok: Capacitor iOS serves media as a
			// statusless URLResponse (status 0, ok=false, bytes fine) — the
			// same trap readPlayableBytes documents. Empty bytes are the
			// real failure signal.
			const response = await fetch(audioUrl, { signal });
			arrayBuffer = await response.arrayBuffer();
			throwIfAborted();
			if (arrayBuffer.byteLength === 0) {
				throw new Error(
					`Failed to fetch waveform source (status ${response.status}, 0 bytes)`,
				);
			}
		}

		if (!arrayBuffer) {
			throw new Error(`No waveform source available for ${sourceKey}`);
		}

		// Bound memory: decoding multi-hundred-MB media into an AudioBuffer
		// can exhaust the tab. Refuse huge sources up front instead of OOMing;
		// callers cache the failure as a null summary (flat placeholder strip).
		const MAX_WAVEFORM_SOURCE_BYTES = 25 * 1024 * 1024;
		if (arrayBuffer.byteLength > MAX_WAVEFORM_SOURCE_BYTES) {
			throw new Error(
				`Waveform source too large (${arrayBuffer.byteLength} bytes > ${MAX_WAVEFORM_SOURCE_BYTES}) for ${sourceKey}`,
			);
		}

		throwIfAborted();
		const audioContext = createAudioContext();
		try {
			const buffer = await audioContext.decodeAudioData(arrayBuffer.slice(0));
			return buildSourceWaveformSummary({ sourceKey, buffer });
		} finally {
			void audioContext.close();
		}
	}
}

export const waveformCache = new WaveformCache();
