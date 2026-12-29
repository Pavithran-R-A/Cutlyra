import type { EditorCore } from "@/core";

/**
 * SaveManager touches six members of EditorCore. Depend on that surface rather
 * than the whole class: it keeps this manager testable without a cast, and it
 * documents exactly what a save needs (D-053 regression tests build one of
 * these by hand).
 */
export type SaveManagerEditor = {
	scenes: { subscribe: (listener: () => void) => () => void };
	timeline: { subscribe: (listener: () => void) => () => void };
	project: {
		getActiveOrNull: () => { readonly metadata: { readonly id: string } } | null;
		getIsLoading: () => boolean;
		getMigrationState: () => { readonly isMigrating: boolean };
		saveCurrentProject: () => Promise<void>;
	};
};

type SaveManagerOptions = {
	debounceMs?: number;
};

/**
 * A write that keeps failing must not re-arm itself forever (D-053): before
 * this, a permanently full disk retried the whole project serialise every
 * 800 ms for the life of the process. After the last retry the timer stops and
 * `hasPendingSave` stays set, so `getIsDirty()` keeps telling the truth and an
 * explicit flush() or the user's next edit tries again.
 */
const MAX_AUTOSAVE_RETRIES = 5;
const MAX_AUTOSAVE_BACKOFF_MS = 30_000;

export class SaveManager {
	private debounceMs: number;
	private isPaused = false;
	private isSaving = false;
	private hasPendingSave = false;
	// The write currently in flight, so a flush that arrives mid-save can wait
	// for it instead of returning while nothing is written (D-044).
	private inFlightSave: Promise<void> | null = null;
	private consecutiveSaveFailures = 0;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private unsubscribeHandlers: Array<() => void> = [];

	constructor({
		editor,
		debounceMs = 800,
	}: {
		editor: SaveManagerEditor;
	} & SaveManagerOptions) {
		this.editor = editor;
		this.debounceMs = debounceMs;
	}

	private editor: SaveManagerEditor;

	start(): void {
		if (this.unsubscribeHandlers.length > 0) return;

		this.unsubscribeHandlers = [
			this.editor.scenes.subscribe(() => {
				this.markDirty();
			}),
			this.editor.timeline.subscribe(() => {
				this.markDirty();
			}),
		];
	}

	stop(): void {
		for (const unsubscribe of this.unsubscribeHandlers) {
			unsubscribe();
		}
		this.unsubscribeHandlers = [];
		this.clearTimer();
	}

	pause(): void {
		this.isPaused = true;
	}

	resume(): void {
		this.isPaused = false;
		if (this.hasPendingSave) {
			this.queueSave();
		}
	}

	markDirty({ force = false }: { force?: boolean } = {}): void {
		if (this.isPaused && !force) return;
		// A spent budget stops the TIMER from spinning on a full disk, but the
		// user's next edit is a deliberate retry: without this reset autosave
		// stayed dead for the rest of the process after one bad patch, even
		// once the user freed space (D-060).
		if (this.consecutiveSaveFailures >= MAX_AUTOSAVE_RETRIES) {
			this.consecutiveSaveFailures = 0;
		}
		this.hasPendingSave = true;
		this.queueSave();
	}

	/**
	 * Resolve once no write is in flight.
	 *
	 * The delete path uses this as a barrier: a save that lands between the
	 * "no other project references this media" check and the media delete can
	 * re-create the record, which would delete media for a project that is still
	 * listed (D-054).
	 */
	async awaitIdle(): Promise<void> {
		if (this.inFlightSave) {
			await this.inFlightSave;
		}
	}

	async flush(): Promise<void> {
		// A save already running has a snapshot that predates the edit which
		// made this flush necessary, and saveNow() returns early while a save is
		// in flight - so flushing during one used to write nothing at all. That
		// is exactly the backgrounded-last-edit loss D-044 exists to prevent, and
		// the deferred re-queue cannot save it either: the WebView is frozen, so
		// the 800 ms timer never fires. Wait for the in-flight write, then write
		// the newer state.
		if (this.inFlightSave) {
			await this.inFlightSave;
		}
		// A flush that cannot write must not spend the retry budget: resetting it
		// here would wipe a spent budget without making a single attempt, so the
		// "deliberate retry" below would never happen (A23 pass 5, F-1). The owed
		// edit stays pending and resume() re-queues it.
		if (this.isPaused) return;
		// An explicit flush (backgrounding, leaving the editor) is a deliberate
		// retry, so it gets a fresh budget.
		this.consecutiveSaveFailures = 0;
		this.hasPendingSave = true;
		await this.saveNow();
	}

	getIsDirty(): boolean {
		return this.hasPendingSave || this.isSaving;
	}

	private queueSave(): void {
		if (this.isSaving) return;
		// Paused by the delete barrier: the write would land between the
		// reference check and the media delete and re-create the record the
		// delete is about to drop (D-059). resume() re-queues.
		if (this.isPaused) return;
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		if (this.consecutiveSaveFailures >= MAX_AUTOSAVE_RETRIES) {
			// Budget spent: stop spinning. The edit is still owed, so the flag
			// stays set and the UI can keep saying "not saved".
			return;
		}
		const delay = Math.min(
			this.debounceMs * 2 ** Math.max(0, this.consecutiveSaveFailures - 1),
			MAX_AUTOSAVE_BACKOFF_MS,
		);
		this.saveTimer = setTimeout(() => {
			// A failed write must not become a bare unhandled rejection: the
			// app's window-level handler turns a pre-mount rejection into the
			// "Cutlyra failed to start" screen, and a save can legitimately
			// fail on a full device. Log it the way the other managers do.
			void this.saveNow().catch((error) => {
				console.error("Autosave failed:", error);
			});
		}, delay);
	}

	private async saveNow(): Promise<void> {
		if (this.isSaving) return;
		// Same barrier as queueSave: flush() also reaches this while paused.
		if (this.isPaused) return;
		if (!this.hasPendingSave) return;

		// getActive() throws when no project is open; the debounced timer can
		// fire after the user closed one, so this guard needs the nullable
		// getter to actually work.
		const activeProject = this.editor.project.getActiveOrNull();
		if (!activeProject) {
			// Nothing is open, so there is nothing left to save. Clearing the
			// flag keeps getIsDirty() honest — otherwise the web shell keeps
			// warning about unsaved changes for a project that no longer
			// exists. The loading/migration guards below must NOT clear it:
			// those saves are still owed and resume() re-queues them.
			this.hasPendingSave = false;
			this.clearTimer();
			return;
		}
		if (this.editor.project.getIsLoading()) return;
		if (this.editor.project.getMigrationState().isMigrating) return;

		this.isSaving = true;
		this.hasPendingSave = false;
		this.clearTimer();

		const attempt = this.editor.project.saveCurrentProject();
		// Both arms settle so a failed write cannot become an unhandled
		// rejection through this reference; the caller still sees the error.
		this.inFlightSave = attempt.then(
			() => undefined,
			() => undefined,
		);
		try {
			await attempt;
			this.consecutiveSaveFailures = 0;
		} catch (error) {
			// The write failed, so the state is still owed: restore the pending flag
			// (the finally below re-queues it) and keep getIsDirty() honest. Without
			// this, a failed save cleared the flag and nothing ever retried the
			// edit, while the UI reported the project as saved (D-052).
			this.hasPendingSave = true;
			this.consecutiveSaveFailures += 1;
			throw error;
		} finally {
			this.inFlightSave = null;
			this.isSaving = false;
			if (this.hasPendingSave) {
				this.queueSave();
			}
		}
	}

	private clearTimer(): void {
		if (!this.saveTimer) return;
		clearTimeout(this.saveTimer);
		this.saveTimer = null;
	}
}
