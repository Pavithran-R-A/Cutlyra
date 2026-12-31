import { useId, useState } from "react";
import { getLocallyAvailableFonts } from "@/fonts/local-fonts";
import {
	type BrandKit,
	type BrandKitDraft,
	MAX_BRAND_KIT_NAME_LENGTH,
	brandKitValidationError,
	isHexColor,
} from "@/pro/brand-kit";
import { MAX_BRAND_KITS } from "@/pro/brand-kits-store";
import { isStoreUnavailable, type ProState } from "@/pro/entitlements";

/**
 * The Pro surface. Deliberately dependent on nothing but its props, so it can
 * be tested without an editor, a store or a device.
 *
 * Gating rule: this panel is the only place that decides whether a Pro action is
 * offered. Editing, export and recovery never consult `state.pro` - a lapsed or
 * refunded entitlement must never cost a user their work.
 *
 * Purchase rule: "Unlock Pro" is offered only when the premium feature works
 * (`featuresReady`) and Google Play is reachable. Restore is always available so
 * an existing owner is never locked out.
 */
export type ProPanelProps = {
	state: ProState;
	kits: BrandKit[];
	hasTextSelection: boolean;
	/** False when Pro's features failed their self-test or storage probe. */
	featuresReady: boolean;
	onBuy: () => void;
	onRestore: () => void;
	onApplyKit: (kit: BrandKit) => void;
	/** Returns false when the store refused (cap, invalid, storage error). */
	onCreateKit: (draft: BrandKitDraft) => boolean;
	onUpdateKit: (update: { id: string; draft: BrandKitDraft }) => boolean;
	onDeleteKit: (id: string) => void;
};

type EditorMode = { kind: "closed" } | { kind: "create" } | { kind: "edit"; id: string };

const DEFAULT_PLATE_COLOR = "#1b1b1b";

function normalizeDraft(draft: BrandKitDraft): BrandKitDraft {
	return {
		name: draft.name.trim(),
		fontFamily: draft.fontFamily,
		color: draft.color.trim(),
		backgroundColor: draft.backgroundColor === null ? null : draft.backgroundColor.trim(),
	};
}

function draftFromKit(kit: BrandKit): BrandKitDraft {
	return {
		name: kit.name,
		fontFamily: kit.fontFamily,
		color: kit.color,
		backgroundColor: kit.backgroundColor,
	};
}

export function ProPanel({
	state,
	kits,
	hasTextSelection,
	featuresReady,
	onBuy,
	onRestore,
	onApplyKit,
	onCreateKit,
	onUpdateKit,
	onDeleteKit,
}: ProPanelProps) {
	const status = describeStatus({ state, featuresReady });
	const storeMissing = isStoreUnavailable(state);
	const buyDisabled = state.pending || storeMissing || !featuresReady;
	const fonts = getLocallyAvailableFonts();
	const formId = useId();
	const [mode, setMode] = useState<EditorMode>({ kind: "closed" });
	const [draft, setDraft] = useState<BrandKitDraft>({
		name: "",
		fontFamily: fonts[0] ?? "Inter",
		color: "#ffffff",
		backgroundColor: null,
	});
	const [error, setError] = useState<string | null>(null);
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
	const atCap = kits.length >= MAX_BRAND_KITS;
	const editingKit =
		mode.kind === "edit" ? (kits.find((kit) => kit.id === mode.id) ?? null) : null;
	const formOpen = mode.kind === "create" || (mode.kind === "edit" && editingKit !== null);

	const openCreate = () => {
		setMode({ kind: "create" });
		setDraft({
			name: "",
			fontFamily: fonts[0] ?? "Inter",
			color: "#ffffff",
			backgroundColor: null,
		});
		setError(null);
		setConfirmDeleteId(null);
	};

	const openEdit = (kit: BrandKit) => {
		setMode({ kind: "edit", id: kit.id });
		setDraft(draftFromKit(kit));
		setError(null);
		setConfirmDeleteId(null);
	};

	const closeForm = () => {
		setMode({ kind: "closed" });
		setError(null);
	};

	const save = () => {
		if (mode.kind === "closed" || !formOpen) return;
		const next = normalizeDraft(draft);
		const validation = brandKitValidationError(next);
		if (validation !== null) {
			setError(validation);
			return;
		}
		// Keep the form (and the typed draft) open when the store refuses: closing
		// it would throw away work the user just typed for an error they cannot
		// see inside the form they were using.
		const accepted =
			mode.kind === "create" ? onCreateKit(next) : onUpdateKit({ id: mode.id, draft: next });
		if (!accepted) {
			setError("That kit couldn’t be saved. Check the details and try again.");
			return;
		}
		closeForm();
	};

	const confirmDelete = (id: string) => {
		onDeleteKit(id);
		if (mode.kind === "edit" && mode.id === id) closeForm();
		setConfirmDeleteId(null);
	};

	// Editing any field makes the previous validation message stale.
	const updateDraft = (patch: Partial<BrandKitDraft>) => {
		setDraft((current) => ({ ...current, ...patch }));
		setError(null);
	};

	return (
		<section className="kc-pro" aria-label="Cutlyra Pro">
			<header className="kc-pro__head">
				<h2 className="kc-pro__title">Cutlyra Pro</h2>
				<span
					className={`kc-pro__badge kc-pro__badge--${state.pro ? "on" : "off"}`}
					data-testid="pro-status"
				>
					{state.pro ? "Active" : state.pending ? "Pending" : "Not active"}
				</span>
			</header>

			<p className="kc-pro__status" role="status">
				{status}
			</p>

			{!state.pro ? (
				<div className="kc-pro__actions">
					<button
						type="button"
						className="kc-pro__buy"
						onClick={onBuy}
						disabled={buyDisabled}
					>
						{state.pending ? "Waiting for Play…" : "Unlock Pro"}
					</button>
					<button type="button" className="kc-pro__restore" onClick={onRestore}>
						Restore purchase
					</button>
					<p className="kc-pro__note">
						One-time purchase. Your projects, imports and exports stay free and
						keep working offline either way.
					</p>
				</div>
			) : (
				<div className="kc-pro__kits">
					{!featuresReady && (
						<p className="kc-pro__warning" role="alert" data-testid="pro-features-warning">
							Brand kits didn’t pass their readiness check on this device, so changes
							may not be saved.
						</p>
					)}
					<div className="kc-pro__kits-head">
						<h3 className="kc-pro__kits-title">
							Brand kits{" "}
							<span className="kc-pro__count">
								{kits.length}/{MAX_BRAND_KITS}
							</span>
						</h3>
						<button
							type="button"
							className="kc-pro__new"
							onClick={openCreate}
							disabled={atCap || mode.kind === "create"}
						>
							+ New kit
						</button>
					</div>
					{atCap && (
						<p className="kc-pro__hint">
							You’ve reached the {MAX_BRAND_KITS}-kit limit. Delete a kit before adding
							another.
						</p>
					)}

					{formOpen && (
						<form
							className="kc-pro__form"
							aria-label={mode.kind === "edit" ? "Edit brand kit" : "Create a brand kit"}
							onSubmit={(event) => {
								event.preventDefault();
								save();
							}}
						>
							<h4 className="kc-pro__form-title">
								{mode.kind === "edit" ? `Edit “${editingKit?.name ?? ""}”` : "New brand kit"}
							</h4>

							<label className="kc-pro__field" htmlFor={`${formId}-name`}>
								<span className="kc-pro__label">Name</span>
								<input
									id={`${formId}-name`}
									className="kc-pro__input"
									type="text"
									value={draft.name}
									maxLength={MAX_BRAND_KIT_NAME_LENGTH}
									autoComplete="off"
									placeholder="e.g. Studio titles"
									onChange={(event) => updateDraft({ name: event.target.value })}
								/>
							</label>

							<label className="kc-pro__field" htmlFor={`${formId}-font`}>
								<span className="kc-pro__label">Font</span>
								<select
									id={`${formId}-font`}
									className="kc-pro__input"
									value={draft.fontFamily}
									onChange={(event) => updateDraft({ fontFamily: event.target.value })}
								>
									{fonts.map((font) => (
										<option key={font} value={font}>
											{font}
										</option>
									))}
								</select>
							</label>

							<ColorField
								id={`${formId}-text`}
								label="Text colour"
								value={draft.color}
								onChange={(color) => updateDraft({ color })}
							/>

							<fieldset className="kc-pro__fieldset">
								<legend className="kc-pro__label">Background plate</legend>
								<label className="kc-pro__check" htmlFor={`${formId}-plate`}>
									<input
										id={`${formId}-plate`}
										type="checkbox"
										checked={draft.backgroundColor !== null}
										onChange={(event) =>
											updateDraft({
												backgroundColor: event.target.checked
													? (draft.backgroundColor ?? DEFAULT_PLATE_COLOR)
													: null,
											})
										}
									/>
									<span>Show a coloured plate behind the text</span>
								</label>
								{draft.backgroundColor !== null && (
									<ColorField
										id={`${formId}-plate-color`}
										label="Background colour"
										value={draft.backgroundColor}
										onChange={(color) => updateDraft({ backgroundColor: color })}
									/>
								)}
							</fieldset>

							{error && (
								<p className="kc-pro__form-error" role="alert">
									{error}
								</p>
							)}

							<div className="kc-pro__form-actions">
								<button type="submit" className="kc-pro__save">
									Save kit
								</button>
								<button type="button" className="kc-pro__cancel" onClick={closeForm}>
									Cancel
								</button>
							</div>
						</form>
					)}

					{kits.length === 0 ? (
						<p className="kc-pro__empty">
							No brand kits yet. Create one to keep your title font and colours one
							tap away.
						</p>
					) : (
						<ul className="kc-pro__kit-list">
							{kits.map((kit) => {
								const confirming = confirmDeleteId === kit.id;
								return (
									<li key={kit.id} className="kc-pro__kit">
										<span
											className="kc-pro__swatch"
											aria-hidden="true"
											style={{ background: kit.color }}
										/>
										<span className="kc-pro__kit-name">
											{kit.name}
											<span className="kc-pro__kit-font">{kit.fontFamily}</span>
										</span>
										{confirming ? (
											<span
												className="kc-pro__confirm"
												role="group"
												aria-label={`Delete ${kit.name}?`}
											>
												<span className="kc-pro__confirm-text">Delete?</span>
												<button
													type="button"
													className="kc-pro__danger"
													onClick={() => confirmDelete(kit.id)}
												>
													Delete kit
												</button>
												<button
													type="button"
													className="kc-pro__apply"
													onClick={() => setConfirmDeleteId(null)}
												>
													Keep
												</button>
											</span>
										) : (
											<span className="kc-pro__kit-actions">
												<button
													type="button"
													className="kc-pro__apply"
													aria-label={`Apply ${kit.name}`}
													disabled={!hasTextSelection}
													onClick={() => onApplyKit(kit)}
												>
													Apply
												</button>
												<button
													type="button"
													className="kc-pro__edit"
													aria-label={`Edit ${kit.name}`}
													onClick={() => openEdit(kit)}
												>
													Edit
												</button>
												<button
													type="button"
													className="kc-pro__delete"
													aria-label={`Delete ${kit.name}`}
													onClick={() => setConfirmDeleteId(kit.id)}
												>
													Delete
												</button>
											</span>
										)}
									</li>
								);
							})}
						</ul>
					)}
					{!hasTextSelection && kits.length > 0 && (
						<p className="kc-pro__hint">Select a text clip to apply a kit.</p>
					)}
				</div>
			)}
		</section>
	);
}

function ColorField({
	id,
	label,
	value,
	onChange,
}: {
	id: string;
	label: string;
	value: string;
	onChange: (value: string) => void;
}) {
	// A native colour input only accepts #rrggbb. While the user is mid-way
	// through typing a hex value the picker shows a safe fallback instead of
	// resetting the text field.
	const pickerValue = isHexColor(value) ? value.toLowerCase() : "#000000";
	return (
		<div className="kc-pro__field">
			<label className="kc-pro__label" htmlFor={`${id}-hex`}>
				{label}
			</label>
			<div className="kc-pro__color-row">
				<input
					id={`${id}-picker`}
					className="kc-pro__color"
					type="color"
					aria-label={`${label} picker`}
					value={pickerValue}
					onChange={(event) => onChange(event.target.value.toUpperCase())}
				/>
				<input
					id={`${id}-hex`}
					className="kc-pro__input kc-pro__hex"
					type="text"
					value={value}
					maxLength={7}
					spellCheck={false}
					autoComplete="off"
					placeholder="#RRGGBB"
					onChange={(event) => onChange(event.target.value)}
				/>
			</div>
		</div>
	);
}

function describeStatus({
	state,
	featuresReady,
}: {
	state: ProState;
	featuresReady: boolean;
}): string {
	if (state.pro) {
		return state.source === "cache"
			? "Pro is active from your saved entitlement. Offline? Everything keeps working."
			: "Pro is active on this account.";
	}
	if (state.pending) {
		return "Play is still processing your purchase. You keep current access meanwhile.";
	}
	if (!featuresReady) {
		return "Brand kits aren’t available on this device right now, so Pro can’t be unlocked here. You can still restore an existing purchase.";
	}
	if (isStoreUnavailable(state)) {
		return "Google Play isn’t available on this device, so Pro can’t be bought here. Editing, export and your projects stay free and unaffected.";
	}
	if (state.lastError) return state.lastError;
	return "Pro unlocks brand kits: save your title font and colours once, then apply them to any text clip.";
}
