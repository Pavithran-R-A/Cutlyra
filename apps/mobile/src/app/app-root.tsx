/**
 * The real Cutlyra mobile app: project list -> CapCut-parity editor
 * (`@cutlyra/mobile-ui`'s `EditorShell`), driven by the singleton
 * `EditorCore` the same way apps/web's /projects page is.
 *
 * This file is the app-shell layer, so Capacitor-adjacent concerns
 * (routing, boot, native chrome) belong here — but note it still reaches
 * the engine only through `@cutlyra/editor-core` and the UI only through
 * `@cutlyra/mobile-ui`; the bridge-import gate's boundary (no Capacitor
 * imports inside packages/) is unaffected.
 *
 * Projects boot REAL: `editor.project.createNewProject`/`.loadProject`
 * runs to completion before `EditorShell` mounts, so the shell's
 * `getActive()` call always has a project, and its `bootstrap` prop gets a
 * stable no-op (module-level const — see the exhaustive-deps note on
 * EditorShell's own mount effect) instead of the dev-harness demo project.
 */
import "@cutlyra/mobile-ui/tokens.css";
import "@cutlyra/mobile-ui/components.css";
import "./app-root.css";
import { Component, StrictMode, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
	EditorCore,
	mediaTimeToSeconds,
	registerNativeMediaPathResolver,
	registerNativeAudioRouter,
	toast,
	type MediaTime,
} from "@cutlyra/editor-core";
import { getNativeBridge } from "@cutlyra/native-bridge";
import { loadFontAtlas, loadFonts } from "@cutlyra/editor-core/fonts/local-fonts";
import { useEditor } from "@cutlyra/editor-core/react";
import { EditorShell, ensurePreviewGpu, ProPanel } from "@cutlyra/mobile-ui";
import { type BrandKit, type BrandKitDraft, createBrandKit } from "@/pro/brand-kit";
import { MAX_BRAND_KITS } from "@/pro/brand-kits-store";
import { applyKitToSelection, selectedTextElementRefs, type ApplyKitResult } from "@/pro/apply-kit";
import type { ProState } from "@/pro/entitlements";
import { checkProFeatureReadiness } from "@/pro/feature-readiness";
import { getProStore, listenForProBillingUpdates } from "../pro/billing";
import { getKitStore, probeKitStorage } from "../pro/kit-storage";
import { installSystemBackNavigation } from "./back-navigation";
import {
	archiveFileName,
	describeBackupError,
	runBackupProject,
	runRestoreProject,
	toBackupError,
} from "./backup";

const NOOP_BOOTSTRAP = async () => {};

/** CRITICAL finding #3 of the 2026-08-18 test sweep: a throw during React
 *  render unmounted the entire root with ZERO console output and no visible
 *  surface — the app just went black (third instance of the silent-death
 *  class). Every crash must be loud: this boundary paints the error +
 *  component stack on screen and logs it. */
class CrashBoundary extends Component<
	{ children: ReactNode },
	{ error: unknown; stack: string | null }
> {
	state: { error: unknown; stack: string | null } = { error: null, stack: null };

	static getDerivedStateFromError(error: unknown) {
		return { error };
	}

	componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
		console.error("Cutlyra crashed:", error, info.componentStack);
		this.setState({ stack: info.componentStack ?? null });
	}

	render() {
		if (this.state.error !== null) {
			const err = this.state.error;
			const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
			return (
				<div className="kc-crash">
					<p className="kc-crash__title">Cutlyra crashed</p>
					<pre className="kc-crash__detail">
						{detail}
						{this.state.stack ? `\n${this.state.stack}` : ""}
					</pre>
					<button
						type="button"
						className="kc-home__new"
						onClick={() => this.setState({ error: null, stack: null })}
					>
						Try again
					</button>
				</div>
			);
		}
		return this.props.children;
	}
}

type Screen =
	| { name: "home" }
	| { name: "editor" }
	| { name: "privacy" }
	| { name: "legal" }
	| { name: "backup" }
	| { name: "pro" };

/**
 * Leaving the editor must not silently drop the last edits. Both call sites
 * used to run a bare `void editor.project.saveCurrentProject()`, so a rejected
 * save (full disk, quota) was only console.error'd: the user was returned to
 * the project list believing the work had been written, and it was gone on the
 * next open. Await the write, and say so when it fails.
 *
 * The audio teardown (D-029) runs in the `finally`, so it still happens when
 * the save fails, but never before the write has settled.
 */
/**
 * How long Back waits for the exit-save before leaving anyway. The save is a
 * full project serialise plus a drain of pending media transactions, and
 * neither has a timeout, so an unbounded await would make Back look dead on a
 * large project (or a blocked IndexedDB write) with no spinner to explain it.
 */
const LEAVE_SAVE_TIMEOUT_MS = 4000;

function leaveEditorSession({ onLeft }: { onLeft: () => void }): void {
	const editor = EditorCore.getInstance();
	const leave = () => {
		editor.audio.releasePlaybackResources();
		onLeft();
	};
	void Promise.race([
		editor.project.saveCurrentProject(),
		new Promise<void>((_resolve, reject) => {
			setTimeout(() => {
				reject(new Error("exit save timed out"));
			}, LEAVE_SAVE_TIMEOUT_MS);
		}),
	])
		.catch((error: unknown) => {
			console.error("Failed to save before leaving the editor:", error);
			toast.error({
				message: "Couldn't save your changes",
				description: "Leaving anyway - your last edits may not be kept",
			});
		})
		.finally(leave);
}

function App() {
	const [screen, setScreen] = useState<Screen>({ name: "home" });
	// Native Back callbacks outlive individual React renders; always read the
	// latest screen from this ref, not a stale subscription-time closure.
	const screenRef = useRef<Screen["name"]>(screen.name);
	screenRef.current = screen.name;

	// Leaving the editor ends an editing session. Save first, then release the
	// OS-level audio resources the session accumulated (D-029): the editor is a
	// process singleton, so without this the AudioContext, Media3 input handles
	// and up to 256 MiB of prepared PCM buffers stayed alive in the project list
	// for the rest of the process. `releasePlaybackResources()` keeps the
	// manager subscribed, and the next project rebuilds its sinks lazily.
	const leaveEditor = () => {
		leaveEditorSession({ onLeft: () => setScreen({ name: "home" }) });
	};

	useEffect(() => {
		let active = true;
		let registration: { remove: () => Promise<void> } | null = null;
		void installSystemBackNavigation({
			getScreen: () => screenRef.current,
			onLeaveEditor: () => {
				leaveEditorSession({ onLeft: () => setScreen({ name: "home" }) });
			},
			onGoHome: () => setScreen({ name: "home" }),
		}).then((handle) => {
			if (active) registration = handle;
			else void handle.remove();
		}).catch((error: unknown) => {
			console.error("Cutlyra Android Back handler installation failed:", error);
		});
		return () => {
			active = false;
			if (registration) void registration.remove();
		};
	}, []);

	// Autosave is an 800 ms debounce, so the last edit before the user leaves
	// the app is still unwritten when Android hides the WebView - and on a
	// low-memory device that WebView may never resume, taking the edit with it.
	// Flush the pending write as the page is hidden.
	useEffect(() => {
		const flushPendingSave = () => {
			const editor = EditorCore.getInstance();
			// Only when there is something to write. An unconditional flush also
			// ran from the project list (closeProject is never called on mobile,
			// so `active` outlives leaving the editor), re-stamping updatedAt and
			// reshuffling the recently-updated order on every hide.
			if (!editor.project.getActiveOrNull() || !editor.save.getIsDirty()) {
				return;
			}
			void editor.save.flush().catch((error: unknown) => {
				console.error("Background save flush failed:", error);
			});
		};
		const onVisibilityChange = () => {
			if (document.visibilityState === "hidden") flushPendingSave();
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		window.addEventListener("pagehide", flushPendingSave);
		return () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("pagehide", flushPendingSave);
		};
	}, []);


	// Pro: apply the cached entitlement before anything renders, then ask Play in
	// the background. This is also the acknowledgement retry - a purchase that
	// completed while the process was dying is acknowledged on this query.
	// The native listener keeps the store in step while the app is alive: the
	// plugin pushes `purchaseUpdated` when a resume query sees a change (pending
	// approved, purchase made on another device, refund or revocation) and the
	// visibility handler is the backup when the WebView returns to the front.
	useEffect(() => {
		const store = getProStore();
		store.hydrate();
		void store.refresh().catch(() => undefined);
		return listenForProBillingUpdates();
	}, []);
	if (screen.name === "editor") {
		return <EditorShell bootstrap={NOOP_BOOTSTRAP} onBack={leaveEditor} />;
	}
	if (screen.name === "privacy") {
		return <PrivacyScreen onBack={() => setScreen({ name: "home" })} />;
	}
	if (screen.name === "legal") {
		return <LegalNoticesScreen onBack={() => setScreen({ name: "home" })} />;
	}
	if (screen.name === "backup") {
		return <BackupRestoreScreen onBack={() => setScreen({ name: "home" })} />;
	}
	if (screen.name === "pro") {
		return <ProScreen onBack={() => setScreen({ name: "home" })} />;
	}
	return (
		<HomeScreen
			onOpenEditor={() => setScreen({ name: "editor" })}
			onOpenPrivacy={() => setScreen({ name: "privacy" })}
			onOpenLegal={() => setScreen({ name: "legal" })}
			onOpenBackup={() => setScreen({ name: "backup" })}
			onOpenPro={() => setScreen({ name: "pro" })}
		/>
	);
}

/**
 * Cutlyra Pro: the only surface that reads the entitlement. It is deliberately
 * separate from the editor so a lapsed or refunded purchase can never gate
 * editing, export or recovery.
 */
function ProScreen({ onBack }: { onBack: () => void }) {
	const [state, setState] = useState<ProState>(() => getProStore().getState());
	const [kits, setKits] = useState<BrandKit[]>(() => getKitStore().list());
	const [hasTextSelection, setHasTextSelection] = useState(
		() => selectedTextElementRefs().length > 0,
	);
	// Gate on a real self-test + storage round-trip each time this screen opens:
	// Pro must never be offered when brand kits cannot work on this device.
	const [featuresReady] = useState(
		() => checkProFeatureReadiness({ storageProbe: probeKitStorage }).ready,
	);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		const store = getProStore();
		setState(store.getState());
		void store.refresh().then(setState).catch(() => undefined);
		const unsubscribe = store.subscribe(setState);
		// Deliberately NOT reload()ing the kit store here. It is the only writer
		// in this WebView, so storage cannot hold anything newer than memory -
		// but a re-read DOES drop kits that were created while the write failed,
		// which the notice above promises to keep for this session.
		return unsubscribe;
	}, []);

	// The panel's Apply button must track the real editor selection: this screen
	// is separate from the editor, so the selection it styles is whatever the
	// user left selected before navigating here.
	useEffect(() => {
		const editor = EditorCore.getInstance();
		const sync = () => {
			setHasTextSelection(selectedTextElementRefs({ editor }).length > 0);
		};
		sync();
		return editor.selection.subscribe(sync);
	}, []);

	const applyKit = (kit: BrandKit) => {
		const editor = EditorCore.getInstance();
		const result = applyKitToSelection({ kit, editor });
		setNotice(describeApply(result, kit));
	};

	const createKit = (draft: BrandKitDraft): boolean => {
		const store = getKitStore();
		const now = Date.now();
		let kit: BrandKit;
		try {
			kit = createBrandKit({ id: newKitId(now), ...draft, now });
		} catch {
			// The panel validates first; this is the defence if a draft slips past.
			setNotice("That kit couldn’t be created. Check the name, font and colours.");
			return false;
		}
		const before = store.list().length;
		const next = store.save(kit);
		setKits(next);
		if (next.length === before) {
			// Store refused: the 50-kit cap. Existing kits are never evicted.
			setNotice(
				`You already have ${MAX_BRAND_KITS} brand kits — delete one before adding another.`,
			);
			return false;
		}
		setNotice(
			store.lastWriteFailed()
				? `“${kit.name}” was added for this session, but it couldn’t be saved to this device.`
				: `“${kit.name}” created. Select a text clip and tap Apply to use it.`,
		);
		return true;
	};

	const updateKit = ({ id, draft }: { id: string; draft: BrandKitDraft }): boolean => {
		const store = getKitStore();
		const before = store.list().find((kit) => kit.id === id);
		const next = store.update({ id, ...draft, now: Date.now() });
		setKits(next);
		const after = next.find((kit) => kit.id === id);
		if (!before || !after || after === before) {
			setNotice("That kit couldn’t be updated. Check the name, font and colours.");
			return false;
		}
		setNotice(
			store.lastWriteFailed()
				? `“${after.name}” was updated for this session, but the change couldn’t be saved to this device.`
				: `“${after.name}” updated.`,
		);
		return true;
	};

	const deleteKit = (id: string) => {
		const store = getKitStore();
		const target = store.list().find((kit) => kit.id === id);
		if (!target) return;
		const next = store.remove(id);
		setKits(next);
		setNotice(
			store.lastWriteFailed()
				? `“${target.name}” was removed for this session, but the change couldn’t be saved to this device.`
				: `“${target.name}” deleted.`,
		);
	};

	return (
		<main className="kc-privacy" data-cutlyra-theme="cutlyra-dark">
			<header className="kc-privacy__header">
				<button type="button" className="kc-privacy__back" onClick={onBack} aria-label="Back to projects">
					←
				</button>
				<h1>Cutlyra Pro</h1>
			</header>
			<div className="kc-privacy__body">
				<ProPanel
					state={state}
					kits={kits}
					hasTextSelection={hasTextSelection}
					featuresReady={featuresReady}
					onBuy={() => void getProStore().buy().then(setState).catch(() => undefined)}
					onRestore={() =>
						void getProStore().restore().then(setState).catch(() => undefined)
					}
					onApplyKit={applyKit}
					onCreateKit={createKit}
					onUpdateKit={updateKit}
					onDeleteKit={deleteKit}
				/>
				{notice && (
					<p className="kc-pro__notice" role="status">
						{notice}
					</p>
				)}
			</div>
		</main>
	);
}

/** Unique, readable kit id; randomUUID is present on every WebView Capacitor 8 supports, with a fallback. */
function newKitId(now: number): string {
	const random =
		typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
			? crypto.randomUUID()
			: Math.random().toString(36).slice(2, 10);
	return `kit-${now.toString(36)}-${random}`;
}

function describeApply(result: ApplyKitResult, kit: BrandKit): string {
	if (result.status === "applied") {
		const noun = result.applied === 1 ? "clip" : "clips";
		return `${kit.name} applied to ${result.applied} text ${noun} — Undo to revert.`;
	}
	if (result.status === "no-text-selection") return "Select a text clip to apply a kit.";
	return "Nothing is selected.";
}

function HomeScreen({
	onOpenEditor,
	onOpenPro,
	onOpenPrivacy,
	onOpenLegal,
	onOpenBackup,
}: {
	onOpenEditor: () => void;
	onOpenPrivacy: () => void;
	onOpenLegal: () => void;
	onOpenBackup: () => void;
	onOpenPro: () => void;
}) {
	const editor = useEditor();
	// CRITICAL finding #2 of the 2026-08-18 test sweep ("saved projects never
	// appear"): this originally read `editor.project.getSavedProjects()`
	// during render off the BARE `useEditor()` above — whose snapshot is the
	// singleton itself, identical forever, so React never re-rendered when
	// `loadAllProjects` resolved and the list stayed on its mount-time empty
	// value while the engine genuinely held the projects (verified live:
	// engine 1 / DOM 0). A SELECTOR subscription re-renders on the manager's
	// array-replace notify.
	const projects = useEditor((e) => e.project.getSavedProjects());
	// D-046: a failed read used to render the first-run empty state, which is
	// indistinguishable from losing every project. Track it separately.
	const loadFailure = useEditor((e) => e.project.getLoadFailure());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		// Run once per mount; `editor` is the process-wide singleton and never
		// changes identity, so omitting it from the deps array is safe (this
		// app's eslint scope doesn't load the react-hooks plugin, hence a plain
		// comment instead of a rule disable).
		void editor.project.loadAllProjects();
	}, []);

	/** Runs an engine task with the busy/error plumbing. `open` decides
	 *  whether the editor is entered afterwards: creating/loading a project
	 *  does, deleting one must NOT (the row-era code routed Delete through
	 *  the same helper and landed in the editor with no active project). */
	const run = async (task: () => Promise<unknown>, { open }: { open: boolean }) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await task();
			if (open) onOpenEditor();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Something went wrong");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="kc-home" data-cutlyra-theme="cutlyra-dark">
			<header className="kc-home__header">
				<h1>Cutlyra</h1>
				<div className="kc-home__header-actions">
					<button
						type="button"
						className="kc-home__new"
						disabled={busy}
						onClick={() =>
							void run(
								() => editor.project.createNewProject({ name: nextProjectName(projects.map((p) => p.name)) }),
								{ open: true },
							)
						}
					>
						+ New project
					</button>
				</div>
			</header>
			{error && <p className="kc-home__error">{error}</p>}
			{projects.length === 0 && loadFailure ? (
				<div className="kc-home__empty kc-home__empty--failed" role="alert">
					<p>{loadFailure}</p>
					<button
						type="button"
						className="kc-home__new"
						disabled={busy}
						onClick={() =>
							void run(() => editor.project.retryLoadProjects(), { open: false })
						}
					>
						Try again
					</button>
					<p className="kc-home__empty-hint">
						Your projects have not been deleted — Cutlyra could not read them
						from this device’s storage.
					</p>
				</div>
			) : projects.length === 0 ? (
				<p className="kc-home__empty">No projects yet — tap “New project” to start editing.</p>
			) : (
				<ul className="kc-home__grid">
					{projects.map((p) => (
						<ProjectCard
							key={p.id}
							name={p.name}
							thumbnail={p.thumbnail}
							duration={p.duration}
							updatedAt={p.updatedAt}
							disabled={busy}
							onOpen={() => void run(() => editor.project.loadProject({ id: p.id }), { open: true })}
							onDelete={() => {
								if (!window.confirm(`Delete “${p.name}”? This can’t be undone.`)) return;
								void run(() => editor.project.deleteProjects({ ids: [p.id] }), { open: false });
							}}
						/>
					))}
				</ul>
			)}
			{projects.length > 0 && loadFailure && (
				<div className="kc-home__notice" role="alert">
					<p>{loadFailure}</p>
					<button
						type="button"
						className="kc-home__new"
						disabled={busy}
						onClick={() =>
							void run(() => editor.project.retryLoadProjects(), { open: false })
						}
					>
						Try again
					</button>
				</div>
			)}
			<footer className="kc-home__footer">
				<button type="button" className="kc-home__legal-link" onClick={onOpenBackup}>
					Backup &amp; restore
				</button>
				<span aria-hidden="true">•</span>
				<button type="button" className="kc-home__legal-link" onClick={onOpenPrivacy}>
					Privacy
				</button>
				<span aria-hidden="true">•</span>
				<button type="button" className="kc-home__legal-link" onClick={onOpenPro}>
					Cutlyra Pro
				</button>
				<span aria-hidden="true">•</span>
				<button type="button" className="kc-home__legal-link" onClick={onOpenLegal}>
					Open-source notices
				</button>
				<span aria-hidden="true">•</span>
				<span>Offline · no account · no ads</span>
			</footer>
		</div>
	);
}

function LegalNoticesScreen({ onBack }: { onBack: () => void }) {
	const [text, setText] = useState("Loading bundled notices…");

	useEffect(() => {
		let cancelled = false;
		const files = [
			"CUTLYRA-LICENSE.txt",
			"CUTLYRA-NOTICE.txt",
			"THIRD_PARTY_NOTICES.md",
			"SOUNDTOUCHJS-LICENSE.txt",
			"WHISPERCPP-LICENSE.txt",
		];

		void (async () => {
			const sections: string[] = [];
			for (const file of files) {
				try {
					const response = await fetch(`./legal/${file}`, { cache: "no-store" });
					if (!response.ok) {
						// WHISPERCPP-LICENSE is Android-release-only because the
						// source is fetched at build time. Other files must exist.
						if (file === "WHISPERCPP-LICENSE.txt" && response.status === 404) continue;
						throw new Error(`${file}: HTTP ${response.status}`);
					}
					sections.push(`===== ${file} =====\n\n${await response.text()}`);
				} catch (error) {
					if (file === "WHISPERCPP-LICENSE.txt") continue;
					throw error;
				}
			}
			if (!cancelled) setText(sections.join("\n\n"));
		})().catch((error: unknown) => {
			if (!cancelled) {
				setText(
					`Bundled legal notices could not be opened: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		});

		return () => {
			cancelled = true;
		};
	}, []);

	return (
		<main className="kc-privacy" data-cutlyra-theme="cutlyra-dark">
			<header className="kc-privacy__header">
				<button type="button" className="kc-privacy__back" onClick={onBack} aria-label="Back to projects">←</button>
				<h1>Open-source notices</h1>
			</header>
			<div className="kc-privacy__body">
				<p>
					Cutlyra is open-source software and includes third-party open-source
					components. The license and notice texts below are bundled inside this
					copy of the app so they remain available offline. Source code for
					Cutlyra is published at github.com/Pavithran-R-A/Cutlyra.
				</p>
				<pre
					style={{
						whiteSpace: "pre-wrap",
						overflowWrap: "anywhere",
						fontSize: "11px",
						lineHeight: 1.45,
					}}
				>
					{text}
				</pre>
			</div>
		</main>
	);
}

function PrivacyScreen({ onBack }: { onBack: () => void }) {
	return (
		<main className="kc-privacy" data-cutlyra-theme="cutlyra-dark">
			<header className="kc-privacy__header">
				<button type="button" className="kc-privacy__back" onClick={onBack} aria-label="Back to projects">←</button>
				<h1>Privacy policy</h1>
			</header>
			<div className="kc-privacy__body">
				<p><strong>Cutlyra is an offline-first video editor.</strong> Your editing media and project data are processed on your device and are not sent to the Cutlyra developer or to advertising, analytics, or cloud services.</p>
				<h2>Data Cutlyra accesses</h2>
				<p>When you choose media, Cutlyra accesses only the photos, videos, or audio files you select through Android's system pickers. Selected media is copied into Cutlyra's app-private storage so editing, previews, captions, and export can work locally.</p>
				<p>The v0.1.0 app offers no camera capture, so no screen lets you record with a camera. Cutlyra's manifest declares the Android CAMERA permission for a code path the interface does not expose; because it is never used, Cutlyra never requests CAMERA at runtime, Android never shows a camera prompt, and no camera data is collected. Media import uses Android's system photo picker and file chooser only.</p>
				<p>
					Cutlyra does not request broad photo-library access. The microphone is used only
					while you record a voiceover, with permission asked at that moment; recordings
					stay on your device and are never uploaded.
				</p>
				<h2>Collection and sharing</h2>
				<p>Cutlyra does not transmit your projects, media, captions, usage activity, identifiers, contacts, location, or other personal data off your device. It contains no advertising SDK, analytics SDK, telemetry service, account system, or cloud sync. No user data is sold or shared.</p>
				<h2>Purchases (Cutlyra Pro)</h2>
				<p>Cutlyra Pro is an optional one-time purchase processed entirely by Google Play. Cutlyra does not run a payment server and never sees or stores your card or payment details; the purchase screen, payment, receipts and refunds are provided by Google Play under your Google account. To unlock Pro, Cutlyra asks Google Play what that account owns and keeps the resulting purchase status and purchase token on your device so Pro keeps working offline. Cutlyra does not use this information for advertising, analytics or tracking. Brand kits you create are stored only on your device.</p>
				<h2>Storage, retention, and deletion</h2>
				<p>Projects and imported working media remain in local app storage until you delete the project or remove the app/data from Android settings. Android cloud backup is disabled for Cutlyra. Exported videos remain wherever you choose to save them and are under your control.</p>
				<h2>Accounts</h2>
				<p>Cutlyra does not provide user accounts or sign-in, so it does not hold server-side account data and there is no cloud account to delete. A Google Play purchase is tied to the Google account that bought it and is managed through Google Play, not a Cutlyra account.</p>
				<h2>On-device captions</h2>
				<p>Automatic captions use Cutlyra's bundled whisper.cpp runtime and English model locally on supported Android devices. Audio/video is not uploaded to a speech-recognition service.</p>
				<h2>Third-party components</h2>
				<p>Cutlyra uses open-source libraries for its app shell, editing, media processing, and on-device captions. They are used locally by the app; Cutlyra does not integrate advertising, analytics, or tracking services.</p>
				<h2>Privacy inquiries</h2>
				<p>Use the verified developer/support email on Cutlyra's official Google Play listing for privacy inquiries.</p>
				<p className="kc-privacy__updated">Last updated: 30 December 2026</p>
			</div>
		</main>
	);
}

/**
 * Backup / Restore (GitHub #35 / PAV-51).
 *
 * Two jobs, one honest surface:
 *  - Back up a project to a `.cutlyra-backup` file the user chooses via the
 *    system document picker (SAF) — i.e. OUTSIDE app-private storage.
 *  - Restore one back, verifying integrity first, remapping a duplicate
 *    project ID instead of overwriting.
 *
 * The copy makes the non-negotiable point explicit: an archive living
 * INSIDE the app's own storage is not a backup, because uninstalling or
 * clearing app data takes it too (the exact failure this feature exists to
 * prevent — nine projects were already lost that way).
 */
function BackupRestoreScreen({ onBack }: { onBack: () => void }) {
	const editor = useEditor();
	const projects = useEditor((e) => e.project.getSavedProjects());
	const [busy, setBusy] = useState<"backup" | "restore" | null>(null);
	const [stage, setStage] = useState<string | null>(null);
	const [result, setResult] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

	useEffect(() => {
		// Same singleton-stable pattern as HomeScreen's mount load.
		void editor.project.loadAllProjects();
	}, []);

	const backup = async (projectId: string, projectName: string) => {
		if (busy) return;
		setBusy("backup");
		setResult(null);
		try {
			await runBackupProject({
				projectId,
				projectName,
				handlers: {
					onStage: setStage,
					onProgress: (p) =>
						setStage(
							p.stage === "hashing"
								? `Hashing media… ${Math.round(p.fraction * 100)}%`
								: p.stage === "writing"
									? "Writing archive…"
									: null,
					),
			},
		});
		const name = archiveFileName({ projectName });
		setResult({
			kind: "ok",
			text:
				`“${name}” saved. Move or keep a copy somewhere outside Cutlyra — ` +
				"a computer, SD card, or cloud drive you control. An archive kept only " +
				"inside the app is lost if the app or its data is removed.",
		});
	} catch (error) {
		const backupError = toBackupError(error);
		setResult({
			kind: backupError.code === "USER_CANCELLED" ? "ok" : "error",
			text: describeBackupError(backupError),
		});
	} finally {
		setBusy(null);
		setStage(null);
	}
	};

	const restore = async () => {
		if (busy) return;
		setBusy("restore");
		setResult(null);
		try {
			const restored = await runRestoreProject({ handlers: { onStage: setStage } });
			// Refresh the home list so the restored project is immediately visible.
			await editor.project.loadAllProjects();
			setResult({
				kind: "ok",
				text: restored.remapped
					? "Restored as a NEW project with a fresh ID — your existing projects were left untouched."
					: "Project restored successfully.",
			});
		} catch (error) {
			const backupError = toBackupError(error);
			setResult({
				kind: backupError.code === "USER_CANCELLED" ? "ok" : "error",
				text: describeBackupError(backupError),
			});
		} finally {
			setBusy(null);
			setStage(null);
		}
	};

	return (
		<main className="kc-privacy kc-backup" data-cutlyra-theme="cutlyra-dark">
			<header className="kc-privacy__header">
				<button type="button" className="kc-privacy__back" onClick={onBack} aria-label="Back to projects">←</button>
				<h1>Backup &amp; restore</h1>
			</header>
			<div className="kc-privacy__body">
				<div className="kc-backup__notice">
					<strong>Keep every archive outside Cutlyra.</strong>
					<p>
						A backup is only real if it survives losing the app. Save the
						<code>.cutlyra-backup</code> file to your computer, an SD card,
						USB drive, or cloud storage you control — <em>not</em> only inside
						Cutlyra&apos;s own storage, which is deleted if the app is
						uninstalled or its data is cleared. Keep at least one copy the
						app cannot touch.
					</p>
				</div>

				<section className="kc-backup__section">
					<h2>Back up a project</h2>
					<p>
						Saves one project — edits, settings, and its media — into a single
						archive file, and asks you where to put it.
					</p>
					{projects.length === 0 ? (
						<p className="kc-backup__hint">No projects yet.</p>
					) : (
						<ul className="kc-backup__projects">
							{projects.map((p) => (
								<li key={p.id}>
									<span className="kc-backup__project-name">{p.name}</span>
									<button
										type="button"
										className="kc-backup__action"
										disabled={busy !== null}
										onClick={() => void backup(p.id, p.name)}
									>
										Back up
									</button>
								</li>
							))}
						</ul>
					)}
				</section>

				<section className="kc-backup__section">
					<h2>Restore from an archive</h2>
					<p>
						Picks a <code>.cutlyra-backup</code> file and checks it for damage
						before restoring. If a project with the same ID already exists, the
						restore is added alongside it under a new ID — existing projects are
						never overwritten.
					</p>
					<button
						type="button"
						className="kc-backup__action kc-backup__action--restore"
						disabled={busy !== null}
						onClick={() => void restore()}
					>
						Restore archive…
					</button>
				</section>

				{stage && (
					<p className="kc-backup__stage" role="status" aria-live="polite">
						{stage}
					</p>
				)}
				{result && (
					<p
						className={result.kind === "ok" ? "kc-backup__ok" : "kc-home__error"}
						role="status"
						aria-live="polite"
					>
						{result.text}
					</p>
				)}
			</div>
		</main>
	);
}

/**
 * Thumbnail-first project card for the two-column home grid (2026-09-07,
 * founder: "make it thumbnail based not row based… 2 videos next to each
 * other"). The whole card is the open tap; the "⋯" chip in the thumbnail's
 * corner is a SIBLING of that button (a button inside a button is invalid
 * HTML and WebKit un-nests it) and is the delete affordance that replaced
 * round 21's swipe-to-delete — a swipe gesture has no natural home on a
 * grid cell, and swipe-left on a two-up grid fights horizontal wobble
 * while scrolling. Delete still confirms before calling the engine's
 * permanent `deleteProjects` (it removes the project AND its media custody).
 */
function ProjectCard({
	name,
	thumbnail,
	duration,
	updatedAt,
	disabled,
	onOpen,
	onDelete,
}: {
	name: string;
	thumbnail?: string;
	duration: MediaTime;
	updatedAt: Date | string;
	disabled: boolean;
	onOpen: () => void;
	onDelete: () => void;
}) {
	return (
		<li className="kc-home__card">
			<button type="button" className="kc-home__card-open" disabled={disabled} onClick={onOpen}>
				<span className="kc-home__thumb-frame">
					{thumbnail ? (
						<img src={thumbnail} alt="" className="kc-home__thumb" draggable={false} />
					) : (
						<span className="kc-home__thumb kc-home__thumb--empty" aria-hidden="true">
							<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.6">
								<rect x="3" y="5" width="18" height="14" rx="2.5" />
								<path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none" />
							</svg>
						</span>
					)}
					<span className="kc-home__duration">{formatDuration(duration)}</span>
				</span>
				<span className="kc-home__meta">
					<span className="kc-home__name">{name}</span>
					<span className="kc-home__date">{new Date(updatedAt).toLocaleDateString()}</span>
				</span>
			</button>
			<button
				type="button"
				className="kc-home__more"
				aria-label={`Delete ${name}`}
				disabled={disabled}
				onClick={onDelete}
			>
				<span className="kc-home__more-glyph" aria-hidden="true">
					⋯
				</span>
			</button>
		</li>
	);
}

/** Project length as CapCut's project cards show it: `m:ss` under an
 *  hour, `h:mm:ss` past it. Metadata duration is in ticks. */
function formatDuration(duration: MediaTime): string {
	const total = Math.max(0, Math.floor(mediaTimeToSeconds({ time: duration })));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const ss = String(s).padStart(2, "0");
	return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "Project 1", "Project 2", ... skipping names already taken. */
function nextProjectName(existing: string[]): string {
	const taken = new Set(existing);
	let n = 1;
	while (taken.has(`Project ${n}`)) n += 1;
	return `Project ${n}`;
}

export function mountApp() {
	const container = document.getElementById("app");
	if (!container) throw new Error("app-root: #app container missing from index.html");
	// Debug handle for remote/Web-Inspector diagnosis (finding C2 of the
	// 2026-08-18 test sweep was undiagnosable without engine access from the
	// console). Read-only convenience; nothing in the app depends on it.
	(window as unknown as Record<string, unknown>).__cutlyra = {
		editor: EditorCore.getInstance(),
	};
	// Boot-time runtime prep, mirroring apps/web's editor-provider ordering:
	// GPU first (the project-thumbnail snapshot path throws "GPU context not
	// initialized" if anything renders before this), font atlas alongside
	// (text renders with a fallback face without it). Both are cached
	// one-shot promises; PreviewRenderer awaits the same GPU promise.
	void ensurePreviewGpu().then(() => loadFontAtlas());
	// The DEFAULT face (Albert Sans, round 31) must be decoded before the
	// first text/caption render or canvas fillText falls back to the system
	// font for that frame — @font-face alone only loads on first CSS use,
	// which never happens for canvas-drawn text.
	void loadFonts({ families: ["Albert Sans"] });
	// Anchor persisted container-RELATIVE media paths to THIS install's
	// custody root before any project load needs them (iOS rotates the
	// container UUID every update/reinstall — media/native-paths.ts). Fire
	// and forget: a human can't reach a saved project before this settles,
	// and a failure just leaves the absolute-url fallback in effect.
	void getNativeBridge().then(async (bridge) => {
		const root = await bridge.getMediaRoot();
		if (root) {
			registerNativeMediaPathResolver({
				root,
				toPlaybackUri: bridge.toPlaybackUri,
			});
		}
		// Native preview-audio routing (2026-08-20): the device bisect proved
		// this webview's WebAudio output is silent while native audio works —
		// see editor-core media/native-audio-router.ts. The Capacitor file
		// marker reversal is the inverse of convertFileSrc's rewrite.
		registerNativeAudioRouter({
			start: (params) => bridge.audioStart(params),
			stop: () => bridge.audioStop(),
			level: () => bridge.audioLevel(),
			toNativePath: (url) => {
				const marker = "/_capacitor_file_";
				const index = url.indexOf(marker);
				return index === -1 ? null : url.slice(index + marker.length);
			},
		});
	});
	container.innerHTML = "";
	createRoot(container).render(
		<StrictMode>
			<CrashBoundary>
				<App />
			</CrashBoundary>
		</StrictMode>,
	);
}
