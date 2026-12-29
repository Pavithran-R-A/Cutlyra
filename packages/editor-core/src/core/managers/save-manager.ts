import type { EditorCore } from "@/core";

type SaveManagerOptions = {
	debounceMs?: number;
};

export class SaveManager {
	private debounceMs: number;
	private isPaused = false;
	private isSaving = false;
	private hasPendingSave = false;
	// The write currently in flight, so a flush that arrives mid-save can wait
	// for it instead of returning while nothing is written (D-044).
	private inFlightSave: Promise<void> | null = null;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private unsubscribeHandlers: Array<() => void> = [];

	constructor({
		editor,
		debounceMs = 800,
	}: {
		editor: EditorCore;
	} & SaveManagerOptions) {
		this.editor = editor;
		this.debounceMs = debounceMs;
	}

	private editor: EditorCore;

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
		this.hasPendingSave = true;
		this.queueSave();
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
		this.hasPendingSave = true;
		await this.saveNow();
	}

	getIsDirty(): boolean {
		return this.hasPendingSave || this.isSaving;
	}

	private queueSave(): void {
		if (this.isSaving) return;
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
		}
		this.saveTimer = setTimeout(() => {
			// A failed write must not become a bare unhandled rejection: the
			// app's window-level handler turns a pre-mount rejection into the
			// "Cutlyra failed to start" screen, and a save can legitimately
			// fail on a full device. Log it the way the other managers do.
			void this.saveNow().catch((error) => {
				console.error("Autosave failed:", error);
			});
		}, this.debounceMs);
	}

	private async saveNow(): Promise<void> {
		if (this.isSaving) return;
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
		} catch (error) {
			// The write failed, so the state is still owed: restore the pending flag
			// (the finally below re-queues it) and keep getIsDirty() honest. Without
			// this, a failed save cleared the flag and nothing ever retried the
			// edit, while the UI reported the project as saved (D-052).
			this.hasPendingSave = true;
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
