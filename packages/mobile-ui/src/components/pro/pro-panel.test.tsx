import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { installDom } from "../../test-support/install-dom";

installDom();

// Imported after the DOM exists: @testing-library/render binds to
// `document.body` when it first evaluates, and a later document makes every
// query fail (see install-dom.ts).
const { cleanup, fireEvent, render } = await import("@testing-library/react");
const { createBrandKit } = await import("@/pro/brand-kit");
const { INITIAL_PRO_STATE, markPending, markPurchased } = await import("@/pro/entitlements");
const { ProPanel } = await import("@/components/pro/pro-panel");

const NOW = 1_800_000_000_000;

const kit = createBrandKit({
	id: "kit-1",
	name: "Aria Studio",
	fontFamily: "Inter",
	color: "#f2c14e",
	now: NOW,
});

const baseProps = {
	kits: [kit],
	hasTextSelection: true,
	onBuy: () => undefined,
	onRestore: () => undefined,
	onApplyKit: () => undefined,
};

describe("ProPanel", () => {
	// Bun runs every test file in one process and testing-library's automatic
	// cleanup needs a global afterEach, so leftover renders from an earlier file
	// (or an earlier test here) would otherwise be found by getByText.
	beforeEach(() => cleanup());
	afterEach(() => cleanup());

	it("offers the purchase and a restore when Pro is not active", () => {
		const ui = render(<ProPanel {...baseProps} state={INITIAL_PRO_STATE} />);
		expect(ui.getByTestId("pro-status").textContent).toBe("Not active");
		expect(ui.getByRole("button", { name: "Unlock Pro" })).toBeTruthy();
		expect(ui.getByRole("button", { name: "Restore purchase" })).toBeTruthy();
		expect(ui.queryByText("Brand kits")).toBeNull();
	});

	it("shows kits and applies one when Pro is active", () => {
		const applied: string[] = [];
		const ui = render(
			<ProPanel
				{...baseProps}
				state={markPurchased({ state: INITIAL_PRO_STATE, now: NOW })}
				onApplyKit={(next) => applied.push(next.id)}
			/>,
		);
		expect(ui.getByTestId("pro-status").textContent).toBe("Active");
		expect(ui.getByText("Aria Studio")).toBeTruthy();
		fireEvent.click(ui.getByRole("button", { name: "Apply" }));
		expect(applied).toEqual(["kit-1"]);
	});

	it("disables Apply when nothing is selected, and says why", () => {
		const ui = render(
			<ProPanel
				{...baseProps}
				hasTextSelection={false}
				state={markPurchased({ state: INITIAL_PRO_STATE, now: NOW })}
			/>,
		);
		const apply = ui.getByRole("button", { name: "Apply" });
		expect(apply.hasAttribute("disabled")).toBe(true);
		expect(ui.getByText(/Select a text clip/)).toBeTruthy();
	});

	it("keeps the buy button inert while a purchase is pending", () => {
		const ui = render(
			<ProPanel {...baseProps} state={markPending({ state: INITIAL_PRO_STATE, now: NOW })} />,
		);
		const buy = ui.getByRole("button", { name: /Waiting for Play/ });
		expect(buy.hasAttribute("disabled")).toBe(true);
		expect(ui.getByTestId("pro-status").textContent).toBe("Pending");
	});

	it("shows an offline-active entitlement without offering to revoke it", () => {
		const ui = render(
			<ProPanel
				{...baseProps}
				state={{
					pro: true,
					source: "cache",
					pending: false,
					verifiedAt: NOW,
					lastError: null,
				}}
			/>,
		);
		expect(ui.getByText(/Offline\? Everything keeps working/)).toBeTruthy();
		expect(ui.queryByRole("button", { name: "Unlock Pro" })).toBeNull();
	});
	it("hides Play's raw code 3 and stops offering a purchase when the store is missing", () => {
		// Found on a device with no Play Store: the panel rendered the raw
		// "3:Billing service unavailable on device." and left an Unlock button
		// whose only possible outcome was failure.
		const ui = render(
			<ProPanel
				{...baseProps}
				state={{
					...INITIAL_PRO_STATE,
					lastError: "3:Billing service unavailable on device.",
				}}
			/>,
		);
		expect(ui.queryByText(/Billing service unavailable/)).toBeNull();
		expect(ui.getByText(/Google Play isn’t available on this device/)).toBeTruthy();
		const buy = ui.getByRole("button", { name: "Unlock Pro" });
		expect(buy.hasAttribute("disabled")).toBe(true);
		// Restore stays reachable: it is the path back once Play is available.
		expect(ui.getByRole("button", { name: "Restore purchase" })).toBeTruthy();
	});

	it("still shows an ordinary store error verbatim", () => {
		const ui = render(
			<ProPanel
				{...baseProps}
				state={{ ...INITIAL_PRO_STATE, lastError: "Network error. Please retry." }}
			/>,
		);
		expect(ui.getByText("Network error. Please retry.")).toBeTruthy();
		expect(ui.getByRole("button", { name: "Unlock Pro" }).hasAttribute("disabled")).toBe(false);
	});
});
