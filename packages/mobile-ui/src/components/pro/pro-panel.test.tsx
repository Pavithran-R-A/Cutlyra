import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { installDom } from "../../test-support/install-dom";

installDom();

// Imported after the DOM exists: @testing-library/render binds to
// `document.body` when it first evaluates, and a later document makes every
// query fail (see install-dom.ts).
const { cleanup, fireEvent, render } = await import("@testing-library/react");
const { createBrandKit } = await import("@/pro/brand-kit");
const { MAX_BRAND_KITS } = await import("@/pro/brand-kits-store");
const { INITIAL_PRO_STATE, markPending, markPurchased } = await import("@/pro/entitlements");
const { ProPanel } = await import("@/components/pro/pro-panel");

type BrandKitDraft = import("@/pro/brand-kit").BrandKitDraft;
type BrandKit = import("@/pro/brand-kit").BrandKit;

const NOW = 1_800_000_000_000;

function inputValue({
	ui,
	label,
}: {
	ui: ReturnType<typeof render>;
	label: string;
}): string {
	const element = ui.getByLabelText(label);
	if (!("value" in element) || typeof element.value !== "string") {
		throw new Error(`${label} is not an input`);
	}
	return element.value;
}

const kit = createBrandKit({
	id: "kit-1",
	name: "Aria Studio",
	fontFamily: "Inter",
	color: "#f2c14e",
	now: NOW,
});

const activeState = markPurchased({ state: INITIAL_PRO_STATE, now: NOW });

const baseProps = {
	kits: [kit],
	hasTextSelection: true,
	featuresReady: true,
	onBuy: () => undefined,
	onRestore: () => undefined,
	onApplyKit: () => undefined,
	onCreateKit: () => true,
	onUpdateKit: () => true,
	onDeleteKit: () => undefined,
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
		const buy = ui.getByRole("button", { name: "Unlock Pro" });
		expect(buy.hasAttribute("disabled")).toBe(false);
		expect(ui.getByRole("button", { name: "Restore purchase" })).toBeTruthy();
		expect(ui.queryByText("Brand kits")).toBeNull();
	});

	it("describes Pro by the brand-kit feature that actually ships", () => {
		const ui = render(<ProPanel {...baseProps} state={INITIAL_PRO_STATE} />);
		// No copy for templates/batch export until those features exist.
		expect(ui.getByText(/Pro unlocks brand kits/)).toBeTruthy();
		expect(ui.queryByText(/templates/)).toBeNull();
		expect(ui.queryByText(/batch export/)).toBeNull();
	});

	it("disables Unlock Pro when the premium feature is not ready, and keeps Restore reachable", () => {
		const ui = render(
			<ProPanel {...baseProps} featuresReady={false} state={INITIAL_PRO_STATE} />,
		);
		const buy = ui.getByRole("button", { name: "Unlock Pro" });
		expect(buy.hasAttribute("disabled")).toBe(true);
		expect(ui.getByText(/Pro can’t be unlocked here/)).toBeTruthy();
		const restore = ui.getByRole("button", { name: "Restore purchase" });
		expect(restore.hasAttribute("disabled")).toBe(false);
	});

	it("warns an existing owner when the feature self-test failed but still shows their kits", () => {
		const ui = render(
			<ProPanel {...baseProps} featuresReady={false} state={activeState} />,
		);
		expect(ui.getByTestId("pro-features-warning")).toBeTruthy();
		expect(ui.getByText("Aria Studio")).toBeTruthy();
	});

	it("shows kits and applies one when Pro is active", () => {
		const applied: string[] = [];
		const ui = render(
			<ProPanel
				{...baseProps}
				state={activeState}
				onApplyKit={(next) => applied.push(next.id)}
			/>,
		);
		expect(ui.getByTestId("pro-status").textContent).toBe("Active");
		expect(ui.getByText("Aria Studio")).toBeTruthy();
		fireEvent.click(ui.getByRole("button", { name: "Apply Aria Studio" }));
		expect(applied).toEqual(["kit-1"]);
	});

	it("disables Apply when nothing is selected, and says why", () => {
		const ui = render(
			<ProPanel
				{...baseProps}
				hasTextSelection={false}
				state={activeState}
			/>,
		);
		const apply = ui.getByRole("button", { name: "Apply Aria Studio" });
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

	it("creates a kit: name, bundled font, text colour and optional background plate", () => {
		const created: BrandKitDraft[] = [];
		const ui = render(
			<ProPanel
				{...baseProps}
				kits={[]}
				state={activeState}
				onCreateKit={(draft) => {
					created.push(draft);
					return true;
				}}
			/>,
		);
		expect(ui.getByText(/No brand kits yet/)).toBeTruthy();
		fireEvent.click(ui.getByRole("button", { name: "+ New kit" }));
		expect(ui.getByRole("form", { name: "Create a brand kit" })).toBeTruthy();

		fireEvent.change(ui.getByLabelText("Name"), { target: { value: "  Launch Titles  " } });
		fireEvent.change(ui.getByLabelText("Font"), { target: { value: "Albert Sans" } });
		fireEvent.change(ui.getByLabelText("Text colour"), { target: { value: "#f2c14e" } });
		// No background field until the plate is switched on.
		expect(ui.queryByLabelText("Background colour")).toBeNull();
		fireEvent.click(ui.getByRole("checkbox", { name: /coloured plate/ }));
		fireEvent.change(ui.getByLabelText("Background colour"), {
			target: { value: "#101010" },
		});
		// The colour picker stays in sync with valid hex text.
		expect(inputValue({ ui, label: "Text colour picker" }).toLowerCase()).toBe("#f2c14e");

		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));
		expect(created).toEqual([
			{
				name: "Launch Titles",
				fontFamily: "Albert Sans",
				color: "#f2c14e",
				backgroundColor: "#101010",
			},
		]);
		// The form closes after a successful save (the parent re-renders kits).
		expect(ui.queryByRole("form", { name: "Create a brand kit" })).toBeNull();
	});

	it("keeps the form and the typed draft open when the store refuses the save", () => {
		// Found by adversarial review: save() closed the form unconditionally, so a
		// refusal (50-kit cap, storage error) threw away everything the user typed
		// while the only feedback appeared behind the form.
		const ui = render(
			<ProPanel
				{...baseProps}
				kits={[]}
				state={activeState}
				onCreateKit={() => false}
			/>,
		);
		fireEvent.click(ui.getByRole("button", { name: "+ New kit" }));
		fireEvent.change(ui.getByLabelText("Name"), { target: { value: "Half-typed kit" } });
		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));

		expect(ui.getByRole("form", { name: "Create a brand kit" })).toBeTruthy();
		expect(inputValue({ ui, label: "Name" })).toBe("Half-typed kit");
		expect(ui.getByText(/couldn’t be saved/)).toBeTruthy();
	});

	it("refuses to save invalid drafts and explains what to fix", () => {
		const created: BrandKitDraft[] = [];
		const ui = render(
			<ProPanel
				{...baseProps}
				kits={[]}
				state={activeState}
				onCreateKit={(draft) => {
					created.push(draft);
					return true;
				}}
			/>,
		);
		fireEvent.click(ui.getByRole("button", { name: "+ New kit" }));
		fireEvent.change(ui.getByLabelText("Name"), { target: { value: "   " } });
		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));
		expect(created).toEqual([]);
		expect(ui.getByRole("alert").textContent).toContain("Enter a kit name");

		// Editing the field clears the stale error so the next attempt is clean.
		fireEvent.change(ui.getByLabelText("Name"), { target: { value: "Launch Titles" } });
		expect(ui.queryByRole("alert")).toBeNull();
		fireEvent.change(ui.getByLabelText("Text colour"), { target: { value: "red" } });
		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));
		expect(created).toEqual([]);
		expect(ui.getByRole("alert").textContent).toContain("hex");

		// A bad background colour is rejected too.
		fireEvent.change(ui.getByLabelText("Text colour"), { target: { value: "#aabbcc" } });
		fireEvent.click(ui.getByRole("checkbox", { name: /coloured plate/ }));
		fireEvent.change(ui.getByLabelText("Background colour"), { target: { value: "#fff" } });
		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));
		expect(created).toEqual([]);
		expect(ui.getByRole("alert").textContent).toContain("background");

		fireEvent.change(ui.getByLabelText("Background colour"), { target: { value: "#101010" } });
		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));
		expect(created).toEqual([
			{
				name: "Launch Titles",
				fontFamily: "Inter",
				color: "#aabbcc",
				backgroundColor: "#101010",
			},
		]);
	});

	it("edits an existing kit in place, preserving id and background handling", () => {
		const withPlate = createBrandKit({
			id: "kit-2",
			name: "Studio Plate",
			fontFamily: "Albert Sans",
			color: "#ffffff",
			backgroundColor: "#101010",
			now: NOW,
		});
		const updated: Array<{ id: string; draft: BrandKitDraft }> = [];
		const ui = render(
			<ProPanel
				{...baseProps}
				kits={[kit, withPlate]}
				state={activeState}
				onUpdateKit={(update) => {
					updated.push(update);
					return true;
				}}
			/>,
		);
		fireEvent.click(ui.getByRole("button", { name: "Edit Aria Studio" }));
		expect(ui.getByRole("form", { name: "Edit brand kit" })).toBeTruthy();
		expect(inputValue({ ui, label: "Name" })).toBe("Aria Studio");
		fireEvent.change(ui.getByLabelText("Name"), { target: { value: "Aria Studio v2" } });
		fireEvent.change(ui.getByLabelText("Font"), { target: { value: "Albert Sans" } });
		fireEvent.change(ui.getByLabelText("Text colour"), { target: { value: "#112233" } });
		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));
		expect(updated).toEqual([
			{
				id: "kit-1",
				draft: {
					name: "Aria Studio v2",
					fontFamily: "Albert Sans",
					color: "#112233",
					backgroundColor: null,
				},
			},
		]);

		// Editing a kit that has a plate: its colour is pre-filled and can be removed.
		fireEvent.click(ui.getByRole("button", { name: "Edit Studio Plate" }));
		expect(inputValue({ ui, label: "Background colour" })).toBe("#101010");
		fireEvent.change(ui.getByLabelText("Background colour"), { target: { value: "#202020" } });
		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));
		expect(updated[1]).toEqual({
			id: "kit-2",
			draft: {
				name: "Studio Plate",
				fontFamily: "Albert Sans",
				color: "#ffffff",
				backgroundColor: "#202020",
			},
		});
		fireEvent.click(ui.getByRole("button", { name: "Edit Studio Plate" }));
		fireEvent.click(ui.getByRole("checkbox", { name: /coloured plate/ }));
		expect(ui.queryByLabelText("Background colour")).toBeNull();
		fireEvent.click(ui.getByRole("button", { name: "Save kit" }));
		expect(updated[2]).toEqual({
			id: "kit-2",
			draft: {
				name: "Studio Plate",
				fontFamily: "Albert Sans",
				color: "#ffffff",
				backgroundColor: null,
			},
		});
	});

	it("cancels an edit without changing the kit", () => {
		const updated: string[] = [];
		const ui = render(
			<ProPanel
				{...baseProps}
				state={activeState}
				onUpdateKit={({ id }) => {
					updated.push(id);
					return true;
				}}
			/>,
		);
		fireEvent.click(ui.getByRole("button", { name: "Edit Aria Studio" }));
		fireEvent.change(ui.getByLabelText("Name"), { target: { value: "Nope" } });
		fireEvent.click(ui.getByRole("button", { name: "Cancel" }));
		expect(updated).toEqual([]);
		expect(ui.queryByRole("form")).toBeNull();
		expect(ui.getByText("Aria Studio")).toBeTruthy();
	});

	it("deletes only after an inline confirmation, and Keep backs out", () => {
		const deleted: string[] = [];
		const ui = render(
			<ProPanel
				{...baseProps}
				state={activeState}
				onDeleteKit={(id) => deleted.push(id)}
			/>,
		);
		fireEvent.click(ui.getByRole("button", { name: "Delete Aria Studio" }));
		// The row swaps its actions for a confirm step; nothing is deleted yet.
		expect(ui.queryByRole("button", { name: "Apply Aria Studio" })).toBeNull();
		expect(deleted).toEqual([]);
		fireEvent.click(ui.getByRole("button", { name: "Keep" }));
		expect(deleted).toEqual([]);
		expect(ui.getByRole("button", { name: "Apply Aria Studio" })).toBeTruthy();

		fireEvent.click(ui.getByRole("button", { name: "Delete Aria Studio" }));
		fireEvent.click(ui.getByRole("button", { name: "Delete kit" }));
		expect(deleted).toEqual(["kit-1"]);
	});

	it("closes the edit form if the kit being edited is deleted", () => {
		const ui = render(
			<ProPanel
				{...baseProps}
				state={activeState}
				onDeleteKit={() => undefined}
			/>,
		);
		fireEvent.click(ui.getByRole("button", { name: "Edit Aria Studio" }));
		expect(ui.getByRole("form", { name: "Edit brand kit" })).toBeTruthy();
		// While editing, the row still offers Delete; confirming closes the form.
		fireEvent.click(ui.getByRole("button", { name: "Delete Aria Studio" }));
		fireEvent.click(ui.getByRole("button", { name: "Delete kit" }));
		expect(ui.queryByRole("form")).toBeNull();
	});

	it("stops new kits at the 50-kit cap instead of evicting an existing one", () => {
		const kits: BrandKit[] = Array.from({ length: MAX_BRAND_KITS }, (_, index) =>
			createBrandKit({
				id: `kit-${index}`,
				name: `Kit ${index}`,
				fontFamily: "Inter",
				color: "#ffffff",
				now: NOW + index,
			}),
		);
		const ui = render(<ProPanel {...baseProps} kits={kits} state={activeState} />);
		expect(ui.getByText(`${MAX_BRAND_KITS}/${MAX_BRAND_KITS}`)).toBeTruthy();
		const add = ui.getByRole("button", { name: "+ New kit" });
		expect(add.hasAttribute("disabled")).toBe(true);
		expect(ui.getByText(/50-kit limit/)).toBeTruthy();
		expect(ui.getByText("Kit 0")).toBeTruthy();
		expect(ui.getByText(`Kit ${MAX_BRAND_KITS - 1}`)).toBeTruthy();
	});
});
