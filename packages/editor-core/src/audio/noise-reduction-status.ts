/**
 * Per-clip noise-reduction processing state, shared between the audio engine
 * and the UI.
 *
 * The UI must never guess: "enabled" in an element's params says what the user
 * asked for, not whether the processed PCM exists. This tracker is the single
 * source of truth for that, so a panel can show real progress, offer Cancel
 * while work is happening, offer Retry after a refusal, and refuse to claim
 * success before the result is actually usable.
 *
 * `generation` is the ownership token. Every cancel/reset bumps it, and a job
 * started under an older generation can never publish a state over the newer
 * one — a cancelled render that finishes a moment later cannot flip the panel
 * back to "ready", and a retried job owns the status its caller is watching.
 */

export type NoiseReductionProcessingStatus =
	| "idle"
	| "queued"
	| "processing"
	| "ready"
	| "cancelled"
	| "failed";

export interface NoiseReductionProcessingState {
	status: NoiseReductionProcessingStatus;
	/** 0..1. Reaches 1 only in `ready`, so a full bar always means usable. */
	progress: number;
	/** 1 = noise-profile analysis, 2 = subtraction/overlap-add. */
	pass: 1 | 2 | null;
	/** Actionable failure text; non-null only in `failed`. */
	error: string | null;
	/** Monotonic ownership token; see the module comment. */
	generation: number;
}

export const IDLE_NOISE_REDUCTION_STATE: NoiseReductionProcessingState = {
	status: "idle",
	progress: 0,
	pass: null,
	error: null,
	generation: 0,
};

export type NoiseReductionStatusListener = (
	state: NoiseReductionProcessingState & { elementId: string },
) => void;

export class NoiseReductionStatusTracker {
	private readonly states = new Map<string, NoiseReductionProcessingState>();
	private readonly listeners = new Set<NoiseReductionStatusListener>();

	/** Current state for one clip (a fresh idle state when never tracked). */
	get({ elementId }: { elementId: string }): NoiseReductionProcessingState {
		return this.states.get(elementId) ?? IDLE_NOISE_REDUCTION_STATE;
	}

	generationFor({ elementId }: { elementId: string }): number {
		return this.get({ elementId }).generation;
	}

	subscribe(listener: NoiseReductionStatusListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** Mark a job queued and return the generation it owns. */
	begin({ elementId }: { elementId: string }): number {
		const generation = this.generationFor({ elementId }) + 1;
		this.set({
			elementId,
			state: {
				status: "queued",
				progress: 0,
				pass: null,
				error: null,
				generation,
			},
		});
		return generation;
	}

	/** Progress from the denoiser. Ignored when the job is stale. */
	progress({
		elementId,
		generation,
		fraction,
		pass,
	}: {
		elementId: string;
		generation: number;
		fraction: number;
		pass: 1 | 2;
	}): void {
		const current = this.get({ elementId });
		if (current.generation !== generation) return;
		if (current.status === "cancelled" || current.status === "failed") return;
		const progress = Math.max(current.progress, Math.min(1, Math.max(0, fraction)));
		if (progress >= 1) return; // only `ready` may report 1
		this.set({
			elementId,
			state: { status: "processing", progress, pass, error: null, generation },
		});
	}

	/** The processed buffer exists and is usable. */
	ready({ elementId, generation }: { elementId: string; generation: number }): void {
		const current = this.get({ elementId });
		if (current.generation !== generation) return;
		if (current.status === "cancelled") return;
		this.set({
			elementId,
			state: {
				status: "ready",
				progress: 1,
				pass: 2,
				error: null,
				generation,
			},
		});
	}

	fail({
		elementId,
		generation,
		error,
	}: {
		elementId: string;
		generation: number;
		error: string;
	}): void {
		const current = this.get({ elementId });
		// A stale job may not overwrite a newer one; a cancelled job is not a
		// failure and must keep saying so.
		if (current.generation !== generation) return;
		if (current.status === "cancelled") return;
		this.set({
			elementId,
			state: {
				status: "failed",
				progress: current.progress,
				pass: null,
				error,
				generation,
			},
		});
	}

	/** Cancellation is its own outcome — deliberately not `failed`. */
	cancel({ elementId }: { elementId: string }): void {
		const generation = this.generationFor({ elementId }) + 1;
		this.set({
			elementId,
			state: {
				status: "cancelled",
				progress: 0,
				pass: null,
				error: null,
				generation,
			},
		});
	}

	/** Back to idle with a fresh generation (Retry / disabling the feature). */
	reset({ elementId }: { elementId: string }): number {
		const generation = this.generationFor({ elementId }) + 1;
		this.set({
			elementId,
			state: {
				status: "idle",
				progress: 0,
				pass: null,
				error: null,
				generation,
			},
		});
		return generation;
	}

	forget({ elementId }: { elementId: string }): void {
		if (this.states.delete(elementId)) {
			this.emit({ elementId, state: IDLE_NOISE_REDUCTION_STATE });
		}
	}

	private set({
		elementId,
		state,
	}: {
		elementId: string;
		state: NoiseReductionProcessingState;
	}): void {
		this.states.set(elementId, state);
		this.emit({ elementId, state });
	}

	private emit({
		elementId,
		state,
	}: {
		elementId: string;
		state: NoiseReductionProcessingState;
	}): void {
		for (const listener of this.listeners) {
			listener({ elementId, ...state });
		}
	}
}
