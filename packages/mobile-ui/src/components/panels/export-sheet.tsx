import { useRef, useState } from "react";
import { PanelSheet } from "../panel-sheet";
import { SheetHeader } from "../sheet-header";
import { SegmentedControl } from "../segmented-control";
import { ProgressOverlay } from "../progress-overlay";
import type { EditorCore } from "@cutlyra/editor-core";
import {
	assertMediaReferencesResolved,
	assertSpeedRampsExportable,
	buildEdl,
	type Edl,
} from "@cutlyra/editor-core/edl";
import type { ExportFormat, ExportQuality } from "@cutlyra/editor-core/export";
import { getVideoExportBounds } from "@cutlyra/editor-core/timeline";
import { mediaTimeToSeconds } from "@cutlyra/editor-core/wasm";
import { getNativeBridge, type ExportProgress } from "@cutlyra/native-bridge";
import {
	renderOverlayFrames,
	type OverlayFrame,
} from "@cutlyra/editor-core/export/overlay-frames";
import {
	assertGifFramesExportable,
	buildNativeEdlAssetResolver,
	materializeLibraryAudioSounds,
	probeMissingMediaFiles,
	setProjectFps,
	toEdlMediaAssets,
} from "../../editor/actions";
import { exportErrorMessage } from "../../editor/export-errors";
import {
	describeFrameRateCapability,
	FPS_OPTIONS,
	nearestFpsOptionId,
	type VideoSourceRate,
} from "./export-frame-rate";
import {
	nearestResolutionOptionId,
	outputSizeForResolutionId,
	RESOLUTION_OPTIONS,
} from "./export-resolution";

interface ExportSheetProps {
	editor: EditorCore;
	onClose: () => void;
}

// Resolution presets live in ./export-resolution.ts (same pattern as the
// frame-rate contract in ./export-frame-rate.ts): the sheet and its
// regression tests share ONE definition of what a preset means. A preset
// is the output SHORT side; the long side follows the canvas aspect.

// FPS options + the frame-rate capability contract moved to
// ./export-frame-rate.ts (GitHub #21 / PAV-71) so the sheet and its
// regression tests share ONE definition of what the control offers and what
// media3 can actually deliver.

const QUALITY_OPTIONS: Array<{ id: ExportQuality; label: string }> = [
	{ id: "low", label: "Low" },
	{ id: "medium", label: "Medium" },
	{ id: "high", label: "High" },
	{ id: "very_high", label: "Very High" },
];

const QUALITY_BITRATE: Record<ExportQuality, number> = {
	low: 2_000_000,
	medium: 5_000_000,
	high: 10_000_000,
	very_high: 20_000_000,
};

/** GitHub #63: bundled library sounds used to be preview-only — the sheet
 *  used to SAY so ('Note: bundled sounds ... are not yet included in the
 *  exported video file') because the stage-11 native exporter cannot read
 *  data: URIs and `EdlToComposition.audibleClips` skipped assetless clips.
 *  That disclosure is now retired: before the EDL is built, leftover
 *  preview-only elements are materialized into durable media assets
 *  (`materializeLibraryAudioSounds` below), so the exported MP4 carries the
 *  same sounds the preview mixes. */

function isExportQuality(value: string): value is ExportQuality {
	return QUALITY_OPTIONS.some((option) => option.id === value);
}

type ExportRunState = "idle" | "exporting" | "done" | "error";

// The consumer-facing failure copy now lives in ../../editor/export-errors
// (GitHub #40 / PAV-104): codec/encoder diagnostics from native are
// translated into an accurate, actionable sentence — with the user's chosen
// resolution as context — instead of leaking raw MediaCodec strings into
// the dialog. Imported, not re-declared.

/**
 * M8 Export sheet — task scope: "resolution/fps/quality." Frame rate writes
 * to REAL `TProjectSettings` via `UpdateProjectSettingsCommand` (the same
 * command the rest of the editor uses). Resolution is a sheet-local export
 * choice: it is passed to `buildEdl` as `output.resolution` and the native
 * exporter renders at that size, so picking 720p changes ONLY this export —
 * it never rewrites the project canvas (the preview size). An earlier
 * version wrote the canvas and only on tap, so an untouched sheet showed
 * the nearest chip ("720p") while exporting at the canvas size (864p).
 * Quality/format are draft `ExportOptions` (real types from `@/export`)
 * held as local sheet state, since `ExportOptions` is passed at
 * `editor.project.export()` call time, not persisted project state.
 *
 * The "Preview EDL output" button is a REAL verification step, not
 * decoration: it calls the actual `buildEdl()` (same function the real
 * export below calls) with the CURRENT sheet selections and displays
 * `output.resolution`/`output.fps` back — proving the sheet's controls
 * really do reach the EDL bridge contract, not just the UI. No file is
 * produced by preview; it exists purely to inspect the EDL shape.
 *
 * Structural-gap fixer pass ("Export video"): the actual export handoff.
 * Builds the same real `Edl` via `buildEdl()`, then drives it through
 * `getNativeBridge().exportProject({ edl })` — the ONE way an editor UI
 * file may reach a native shell (never `@capacitor/*` directly; see the
 * bridge-import gate in scripts/invariants.sh and this package's own
 * captions-actions.ts, which established the same `getNativeBridge()`
 * pattern for M10). `exportProject`'s wire contract (capacitor-bridge.ts's
 * merge note) already keys every export by a fresh `exportId` and streams
 * `exportProgress` events back as an `AsyncGenerator<ExportProgress>` —
 * this component just consumes that generator: each yielded stage/fraction
 * drives `ProgressOverlay`, and stopping iteration (the Cancel button
 * calling `.return()`) is the documented cancel contract, not a second
 * bridge method.
 *
 * On the web-fallback bridge (`bunx cap sync` not run / plain browser dev),
 * `exportProject` throws a typed `NativeBridgeError` with code
 * `"UNSUPPORTED"` the moment the generator is first iterated — caught below
 * and shown as an honest in-sheet message, not a crash. That IS "the
 * web-fallback path still working in dev": the sheet stays usable, nothing
 * throws past this component, and every OTHER control (resolution/fps/
 * quality/EDL preview) keeps working exactly as before.
 */
export function ExportSheet({ editor, onClose }: ExportSheetProps) {
	const project = editor.project.getActive();
	// The chip starts on the preset nearest the canvas short side, and the
	// export below uses that same preset's exact output size — shown chip
	// and produced file can no longer disagree. Resolution presets mean the
	// canvas's SHORT side (the "p" convention — a portrait 1080×1920 canvas
	// is 1080p).
	const [resolutionId, setResolutionId] = useState(() =>
		nearestResolutionOptionId({ canvasSize: project.settings.canvasSize }),
	);
	// PAV-71: start on the PROJECT's own fps (nearest selectable option), not
	// a hardcoded 30. `applyFps` persists the selection into project settings,
	// so a sheet that reopened at "30" over a 60-fps project would silently
	// export at 30 — the untouched-sheet path of "FPS selection is ignored".
	const [fpsId, setFpsId] = useState(() => nearestFpsOptionId({ fps: project.settings.fps }));
	const [quality, setQuality] = useState<ExportQuality>("high");
	const [format] = useState<ExportFormat>("mp4");
	const [previewResult, setPreviewResult] = useState<{ fps: string; resolution: string } | null>(null);
	const [previewError, setPreviewError] = useState<string | null>(null);

	const [runState, setRunState] = useState<ExportRunState>("idle");
	const [progress, setProgress] = useState<{ stage: ExportProgress["stage"]; fraction: number } | null>(null);
	const [exportError, setExportError] = useState<string | null>(null);
	const [truncationWarning, setTruncationWarning] = useState<{
		count: number;
		videoEndSeconds: number;
		lastTextEndSeconds: number;
	} | null>(null);
	const [outputUri, setOutputUri] = useState<string | null>(null);
	// Holds the in-flight generator ONLY so Cancel can `.return()` it — never
	// read for anything else. A ref, not state: swapping it must not trigger
	// a re-render.
	const activeExportRef = useRef<AsyncGenerator<ExportProgress> | null>(null);

	// Round 17's video/image-overlay export warning is GONE on purpose:
	// round 19 made the native exporter composite PiP overlay clips for real
	// (video via composition lanes, images as build-time stills — see
	// CompositionBuilder/VideoCompositionBuilder), so there is nothing left
	// to warn about in the media class.

	// Sheet-local by design (see the header note): changing the preset must
	// not reshape the project. `buildCurrentEdl` reads this same state, so
	// tap, preview and export all agree.
	const applyResolution = (id: string) => {
		setResolutionId(id);
	};

	const applyFps = (id: string) => {
		setFpsId(id);
		const preset = FPS_OPTIONS.find((f) => f.id === id);
		if (preset) setProjectFps({ editor, fps: preset.fps });
	};

	/** PAV-71 honest-capability disclosure: media3 CAPS footage at the
	 *  selection but cannot synthesize frames above the source rate, so a
	 *  selection higher than some used clip's effective rate is warned about
	 *  BEFORE the export runs — the issue's "warn accurately before export
	 *  and use an explicit supported fallback (not silent 30 FPS)". Effective
	 *  rate = the asset's probed fps × the clip's retime rate (2x speed emits
	 *  frames twice as fast). Stills/text/captions are synthesized at the
	 *  selected rate and never constrain it. */
	const frameRateNote = (() => {
		const scene = editor.scenes.getActiveSceneOrNull();
		if (!scene) return null;
		const assetsById = new Map(editor.media.getAssets().map((asset) => [asset.id, asset]));
		const sources: VideoSourceRate[] = [];
		for (const track of [scene.tracks.main, ...scene.tracks.overlay]) {
			if (track.type !== "video") continue;
			for (const element of track.elements) {
				if (element.type !== "video") continue;
				sources.push({
					fps: assetsById.get(element.mediaId)?.fps,
					retimeRate: element.retime?.rate,
				});
			}
		}
		const selected = FPS_OPTIONS.find((f) => f.id === fpsId);
		if (!selected) return null;
		return describeFrameRateCapability({
			requested: selected.fps,
			label: selected.label,
			sources,
		});
	})();

	/** Shared by both "Preview EDL output" and "Export video" — the real
	 *  export must build the EDL the exact same way the preview claims to,
	 *  or the preview would be lying about what gets exported. */
	const buildCurrentEdl = async (): Promise<Edl> => {
		// #63: projects saved before the fix may still contain preview-only
		// library elements. Materialize them into durable media assets
		// BEFORE building the EDL, so what preview shows is what export
		// mixes. Idempotent — projects without leftovers return at once.
		await materializeLibraryAudioSounds({ editor });

		// A lost custody file keeps its asset metadata row. Probe the backing
		// files so the resolver below refuses a dead sourceUri and
		// assertMediaReferencesResolved names the clip instead of the export
		// dying in native with "Asset loader error".
		await probeMissingMediaFiles({ assets: editor.media.getAssets() });

		const scene = editor.scenes.getActiveScene();
		const fpsPreset = FPS_OPTIONS.find((f) => f.id === fpsId)?.fps;
		const edl = buildEdl({
			project,
			scene,
			mediaAssets: toEdlMediaAssets({ assets: editor.media.getAssets() }),
			// Native custody paths for the exporter — without this every
			// asset built with sourceUri:null and the on-device export died
			// with "could not be resolved to a readable URL" (2026-08-20).
			resolveAsset: buildNativeEdlAssetResolver(),
			output: {
				container: format,
				videoCodec: "h264",
				audioCodec: "aac",
				bitrate: QUALITY_BITRATE[quality],
				includeAudio: true,
				fps: fpsPreset,
				// The sheet's chosen preset, computed from the CURRENT canvas
				// aspect. Without this, buildEdl falls back to the canvas size
				// and the shown chip lies (the 720p-shown / 864p-produced bug).
				resolution: outputSizeForResolutionId({
					canvasSize: project.settings.canvasSize,
					resolutionId,
				}),
			},
		});

		// Cutlyra v0.1 exports VIDEO files. An audio-only timeline used to
		// fall through to native and produce a vague/empty Media3 failure on
		// the POCO release qualification. Refuse it at the sheet boundary
		// with the action the user can take instead of pretending it is a
		// supported video export shape.
		const mainTrack = edl.tracks.find((track) => track.kind === "main");
		const hasVisualClip =
			mainTrack?.clips.some((clip) => clip.kind === "video" || clip.kind === "image") ??
			false;
		if (!hasVisualClip) {
			throw new Error("Add at least one video or image clip before exporting a video.");
		}

		// GitHub #55 / PAV-148: refuse HERE, with the clips named, when a media
		// reference was lost. Without this the sheet handed the EDL straight to
		// the native exporter, which can only report `clip <uuid> has no
		// assetId` — the exact unactionable text that reached a real user.
		assertMediaReferencesResolved({ edl });

		// Speed ramps are fully modelled, persisted and previewed, but the native
		// exporter does not integrate the curve yet. Refuse rather than export a
		// constant-mean approximation that disagrees with the preview.
		assertSpeedRampsExportable({ edl });

		return edl;
	};

	const previewEdl = () => {
		setPreviewError(null);
		void (async () => {
			try {
				const edl = await buildCurrentEdl();
				setPreviewResult({
					fps: `${edl.output.fps.numerator}/${edl.output.fps.denominator}`,
					resolution: `${edl.output.resolution.width}x${edl.output.resolution.height}`,
				});
			} catch (error) {
				setPreviewError(error instanceof Error ? error.message : String(error));
			}
		})();
	};

	const startExport = async ({ acceptTruncation = false }: { acceptTruncation?: boolean } = {}) => {
		// The native video ends at the compressed visual boundary, not at audio
		// or text tails. Disclose any authored text omission before export.
		const scene = editor.scenes.getActiveScene();
		const bounds = getVideoExportBounds({ tracks: scene.tracks, transitions: scene.transitions });
		if (!acceptTruncation && bounds.visualEnd > 0 && bounds.truncatedTextCount > 0) {
			setTruncationWarning({
				count: bounds.truncatedTextCount,
				videoEndSeconds: mediaTimeToSeconds({ time: bounds.visualEnd }),
				lastTextEndSeconds: mediaTimeToSeconds({ time: bounds.lastTruncatedTextEnd }),
			});
			setRunState("idle");
			return;
		}
		setTruncationWarning(null);
		setExportError(null);
		setOutputUri(null);
		setProgress({ stage: "preparing", fraction: 0 });
		setRunState("exporting");

		let edl: Edl;
		try {
			edl = await buildCurrentEdl();
		} catch (error) {
			setRunState("error");
			setExportError(exportErrorMessage({ value: error }));
			return;
		}

		// Animated GIF: decode every frame the EDL just referenced BEFORE the
		// encoder starts. A missing/corrupt frame would otherwise fail halfway
		// through with a generic Media3 asset-loader error; here the refusal
		// arrives with the native code and the offending path, shown verbatim.
		try {
			await assertGifFramesExportable({ editor });
		} catch (error) {
			setRunState("error");
			setExportError(error instanceof Error ? error.message : String(error));
			return;
		}

		try {
			const bridge = await getNativeBridge();
			// Render text/captions with the PREVIEW's own code (round 37) and
			// hand the exporter the resulting images — one implementation of
			// the visual contract, so what you saw is what you get. A failure
			// here degrades to the native text path rather than blocking the
			// export.
			let overlayFrames: OverlayFrame[] = [];
			try {
				setProgress({ stage: "preparing", fraction: 0 });
				overlayFrames = await renderOverlayFrames({
					tracks: editor.scenes.getActiveScene().tracks,
					mediaAssets: editor.media.getAssets(),
					canvasSize: {
						width: edl.output.resolution.width,
						height: edl.output.resolution.height,
					},
					fps: edl.output.fps,
					durationTicks: edl.meta.durationTicks,
					ticksPerSecond: edl.meta.ticksPerSecond,
					onProgress: (fraction: number) =>
						setProgress({ stage: "preparing", fraction: fraction * 0.2 }),
				});
			} catch (error) {
				console.warn("overlay prerender failed — native text path:", error);
			}
			const generator = bridge.exportProject({ edl, overlayFrames });
			activeExportRef.current = generator;
			for await (const event of generator) {
				setProgress({ stage: event.stage, fraction: event.fraction });
				if (event.stage === "error") {
					setRunState("error");
					setExportError(
						exportErrorMessage({
							value: event.error,
							resolution: {
								width: edl.output.resolution.width,
								height: edl.output.resolution.height,
							},
						}),
					);
					break;
				}
				if (event.stage === "done") {
					setRunState("done");
					setOutputUri(event.outputUri ?? null);
					break;
				}
			}
		} catch (error) {
			// Includes the honest `NativeBridgeError({code:"UNSUPPORTED",...})`
			// the web-fallback bridge throws the moment this generator is first
			// iterated (no native shell present) — same typed-error contract
			// every other `getNativeBridge()` caller in this package relies on
			// (see captions-actions.ts), surfaced here as plain sheet text
			// rather than an uncaught rejection.
			setRunState("error");
			setExportError(
				exportErrorMessage({
					value: error,
					resolution: {
						width: edl.output.resolution.width,
						height: edl.output.resolution.height,
					},
				}),
			);
		} finally {
			activeExportRef.current = null;
		}
	};

	const cancelExport = () => {
		// Stopping iteration is the documented cancel contract
		// (capacitor-bridge.ts's `exportProject()` doc comment: the caller
		// "simply stopping iteration of the AsyncGenerator" is what its
		// `finally` block treats as a cancel request) — `.return()` here makes
		// the `for await` above exit exactly like a `break` would, which is
		// what runs that `finally` and tells native to actually stop encoding.
		void activeExportRef.current?.return(undefined);
		activeExportRef.current = null;
		setRunState("idle");
		setProgress(null);
	};

	return (
		<>
			<PanelSheet label="Export" onScrimClick={runState === "exporting" ? undefined : onClose} blocksBack={runState === "exporting"} header={<SheetHeader onClose={runState === "exporting" ? () => {} : onClose} />}>
				<div className="cc-param-row">
					<div className="cc-param-row__head">
						<span className="cc-param-row__label">Resolution</span>
					</div>
					<SegmentedControl aria-label="Resolution" segments={RESOLUTION_OPTIONS} activeId={resolutionId} onSelect={applyResolution} />
				</div>
				{resolutionId === "4k" && (
					<p className="cc-panel-note">
						4K export is not yet verified on this device. It may fail or take a long time.
						720p and 1080p are verified.
					</p>
				)}
				<div className="cc-param-row">
					<div className="cc-param-row__head">
						<span className="cc-param-row__label">Frame rate</span>
					</div>
					<SegmentedControl aria-label="Frame rate" segments={FPS_OPTIONS} activeId={fpsId} onSelect={applyFps} />
				</div>
				{frameRateNote && <p className="cc-panel-note">{frameRateNote}</p>}
				<div className="cc-param-row">
					<div className="cc-param-row__head">
						<span className="cc-param-row__label">Quality</span>
					</div>
					<SegmentedControl
						aria-label="Quality"
						segments={QUALITY_OPTIONS}
						activeId={quality}
						onSelect={(id) => {
							if (isExportQuality(id)) setQuality(id);
						}}
					/>
				</div>
				<button type="button" className="cc-export-sheet__action" onClick={previewEdl}>
					Preview EDL output
				</button>
				{previewResult && (
					<p className="cc-panel-note">
						EDL output reflects the sheet: resolution {previewResult.resolution}, fps {previewResult.fps}.
					</p>
				)}
				{previewError && <p className="cc-panel-note">EDL preview failed: {previewError}</p>}
				{truncationWarning && (
					<div role="alert" className="cc-panel-note">
						<p>
							{truncationWarning.count} text/caption clip(s) extend past the actual video
							end at {truncationWarning.videoEndSeconds.toFixed(2)}s
							(last text ends at {truncationWarning.lastTextEndSeconds.toFixed(2)}s).
							Content past the video end will NOT appear in the MP4.
							Extend the video or move/trim text to include it.
						</p>
						<button type="button" className="cc-export-sheet__action" onClick={onClose}>Return to editor</button>
						<button type="button" className="cc-export-sheet__action" onClick={() => void startExport({ acceptTruncation: true })}>Export anyway with truncated text</button>
					</div>
				)}
				<button
					type="button"
					className="cc-export-sheet__action cc-export-sheet__action--primary"
					onClick={() => void startExport()}
					disabled={runState === "exporting"}
				>
					Export video
				</button>
				{runState === "error" && exportError && <p className="cc-panel-note">Export failed: {exportError}</p>}
				{runState === "done" && (
					<p className="cc-panel-note" role="status">
						{outputUri?.startsWith("content://")
							? "Saved to Gallery — Movies/Cutlyra. Open Photos or Gallery to play or share your video."
							: `Export complete${outputUri ? ` — ${outputUri}` : "."}`}
					</p>
				)}
			</PanelSheet>
			{runState === "exporting" && progress && (
				<ProgressOverlay
					percent={progress.fraction * 100}
					label={progress.stage === "muxing" ? "Saving to Gallery…" : `Exporting — ${progress.stage}`}
					onCancel={progress.stage === "muxing" ? undefined : cancelExport}
				/>
			)}
		</>
	);
}
