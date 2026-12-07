/**
 * Admission arithmetic for the prepared (denoised) clip path.
 *
 * The previous guard ran AFTER the clip had been decoded, so three
 * simultaneous denoised clips could each allocate a full decode before any of
 * them was refused — the guard prevented the final allocation but not the ones
 * that actually exhausted memory. These functions are pure so the decisions
 * can be tested without an AudioContext:
 *
 *  - a CONSERVATIVE pre-decode estimate from metadata the engine already has
 *    (trim, clip duration, retime), which can refuse obvious over-budget work
 *    before a decode happens;
 *  - an EXACT estimate once the decoded buffer exists;
 *  - an aggregate decision that counts buffers already held AND renders
 *    already in flight (reservations), which is what makes concurrent clips
 *    safe rather than only sequential ones.
 *
 * This is a per-prepared-buffer budget. It is not a claim of whole-application
 * memory safety: the decoder, the WebAudio graph and the renderer each hold
 * their own memory, and only measurement covers those.
 */

/** Conservative assumptions used before the real sample rate is known. */
export const CONSERVATIVE_SAMPLE_RATE = 48000;
export const CONSERVATIVE_CHANNEL_COUNT = 2;

/** One prepared (denoised) clip must fit in this bounded window. */
export const MAX_PREPARED_SPAN_SECONDS = 10 * 60;

/** Decoded + trimmed + processed + retimed copies are held simultaneously. */
const BUFFER_COPIES = 3;

export interface PreparedBufferEstimate {
	/** Exact or conservative bytes for this clip's prepared path. */
	bytes: number;
	/** Source seconds the denoiser will read. */
	spanSeconds: number;
}

/**
 * Pre-decode estimate. Deliberately pessimistic: it assumes 48 kHz stereo and
 * a whole-source decode, so a clip it refuses would almost certainly be
 * refused after decoding too. It can UNDER-estimate for sources above 48 kHz
 * or more than two channels, which is why the exact post-decode check still
 * runs.
 */
export function estimatePreparedBufferBytesBeforeDecode({
	trimStartSeconds,
	spanSeconds,
	clipDurationSeconds,
}: {
	trimStartSeconds: number;
	spanSeconds: number;
	clipDurationSeconds: number;
}): PreparedBufferEstimate {
	const span = Math.max(0, spanSeconds);
	// Seconds -> frames at the conservative rate: the whole source is decoded,
	// so the trim offset counts as well as the span itself.
	const decodedFrames =
		Math.ceil(Math.max(0, trimStartSeconds) + span) * CONSERVATIVE_SAMPLE_RATE;
	const renderedFrames =
		Math.ceil(Math.max(0, clipDurationSeconds)) * CONSERVATIVE_SAMPLE_RATE;
	const heldFrames = decodedFrames * BUFFER_COPIES + renderedFrames;
	return {
		spanSeconds: span,
		bytes: heldFrames * CONSERVATIVE_CHANNEL_COUNT * 4,
	};
}

/** Exact estimate from the decoded buffer, mirroring what is actually held. */
export function estimatePreparedBufferBytesAfterDecode({
	decodedFrames,
	channelCount,
	clipDurationSeconds,
	sampleRate,
}: {
	decodedFrames: number;
	channelCount: number;
	clipDurationSeconds: number;
	sampleRate: number;
}): number {
	const renderedFrames = Math.ceil(Math.max(0, clipDurationSeconds) * sampleRate);
	return (decodedFrames * BUFFER_COPIES + renderedFrames) * channelCount * 4;
}

export interface PreparedBufferAdmission {
	ok: boolean;
	/** Bytes this clip would add once admitted (its estimate). */
	bytes: number;
	/** Held + reserved + this clip. */
	totalBytes: number;
}

/**
 * Aggregate decision. `replacingBytes` is what this cache key already
 * accounts for (0 for a new render): a re-render of the same clip must not be
 * counted twice against the budget.
 */
export function decidePreparedBufferAdmission({
	bytes,
	budgetBytes,
	heldBytes,
	reservedBytes,
	replacingBytes = 0,
}: {
	bytes: number;
	budgetBytes: number;
	heldBytes: number;
	reservedBytes: number;
	replacingBytes?: number;
}): PreparedBufferAdmission {
	const totalBytes = heldBytes + reservedBytes - replacingBytes + bytes;
	return {
		ok: totalBytes <= budgetBytes,
		bytes,
		totalBytes,
	};
}

/** Human-readable refusal, shown to the user verbatim. */
export function describePreparedBufferRefusal({
	kind,
	budgetBytes,
}: {
	kind: "memory" | "length";
	budgetBytes?: number;
}): string {
	if (kind === "length") {
		return `This clip is longer than the supported ${MAX_PREPARED_SPAN_SECONDS / 60}-minute limit for noise reduction. Split it and clean each part.`;
	}
	const megabytes =
		budgetBytes === undefined ? null : Math.round(budgetBytes / (1024 * 1024));
	return `Not enough memory to process this clip${
		megabytes === null ? "" : ` (${megabytes} MB prepared-audio budget is full)`
	}. Retry after closing other projects, or use a shorter clip.`;
}
