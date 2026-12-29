import { isStoreUnavailable, type ProState } from "@/pro/entitlements";
import type { BrandKit } from "@/pro/brand-kit";

/**
 * The Pro surface. Deliberately dependent on nothing but its props, so it can
 * be tested without an editor, a store or a device.
 *
 * Gating rule: this panel is the only place that decides whether a Pro action is
 * offered. Editing, export and recovery never consult `state.pro` - a lapsed or
 * refunded entitlement must never cost a user their work.
 */
export type ProPanelProps = {
	state: ProState;
	kits: BrandKit[];
	hasTextSelection: boolean;
	onBuy: () => void;
	onRestore: () => void;
	onApplyKit: (kit: BrandKit) => void;
};

export function ProPanel({
	state,
	kits,
	hasTextSelection,
	onBuy,
	onRestore,
	onApplyKit,
}: ProPanelProps) {
	const status = describeStatus(state);
	const storeMissing = isStoreUnavailable(state);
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
						disabled={state.pending || storeMissing}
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
					<h3 className="kc-pro__kits-title">Brand kits</h3>
					{kits.length === 0 ? (
						<p className="kc-pro__empty">No brand kits yet.</p>
					) : (
						<ul className="kc-pro__kit-list">
							{kits.map((kit) => (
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
									<button
										type="button"
										className="kc-pro__apply"
										disabled={!hasTextSelection}
										onClick={() => onApplyKit(kit)}
									>
										Apply
									</button>
								</li>
							))}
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

function describeStatus(state: ProState): string {
	if (state.pro) {
		return state.source === "cache"
			? "Pro is active from your saved entitlement. Offline? Everything keeps working."
			: "Pro is active on this account.";
	}
	if (state.pending) {
		return "Play is still processing your purchase. You keep current access meanwhile.";
	}
	if (isStoreUnavailable(state)) {
		return "Google Play isn’t available on this device, so Pro can’t be bought here. Editing, export and your projects stay free and unaffected.";
	}
	if (state.lastError) return state.lastError;
	return "Pro unlocks brand kits, reusable templates and batch export.";
}
