import { describe, expect, test } from "bun:test";
import { TEMPLATES } from "@cutlyra/editor-core/templates";
import type { Template } from "@cutlyra/editor-core/templates";
import type { TemplateMediaAssignments } from "@cutlyra/editor-core/templates";
import {
	templateAssignmentForAsset,
	unfilledTemplateSlots,
} from "./actions";

/**
 * Template import slot assignment. The native picker itself is covered by the
 * Android instrumentation test; these pin the pure rules the mobile flow uses
 * so a template can never ask for an already-filled slot, reorder slots, or
 * retype one from a probe mismatch.
 */

function multiSlotTemplate(): Template {
	const template = TEMPLATES.find((candidate) => candidate.mediaSlots.length >= 3);
	if (!template) throw new Error("no template with three media slots in the library");
	return template;
}

describe("unfilledTemplateSlots", () => {
	test("returns every slot in template order when nothing is assigned", () => {
		const template = multiSlotTemplate();
		expect(unfilledTemplateSlots({ template, media: {} }).map((slot) => slot.id)).toEqual(
			template.mediaSlots.map((slot) => slot.id),
		);
	});

	test("skips slots that already hold media instead of picking them again", () => {
		const template = multiSlotTemplate();
		const filled = template.mediaSlots[0];
		if (!filled) throw new Error("template has no first slot");
		const media: TemplateMediaAssignments = {
			[filled.id]: {
				mediaId: "existing",
				name: "Existing clip",
				type: filled.kind,
			},
		};
		expect(unfilledTemplateSlots({ template, media }).map((slot) => slot.id)).toEqual(
			template.mediaSlots.slice(1).map((slot) => slot.id),
		);
	});
});

describe("templateAssignmentForAsset", () => {
	test("uses the slot's kind and keeps the source duration", () => {
		const template = multiSlotTemplate();
		const slot = template.mediaSlots[0];
		if (!slot) throw new Error("template has no first slot");
		const assignment = templateAssignmentForAsset({
			asset: {
				id: "asset-1",
				name: "clip.mp4",
				type: "video",
				duration: 8.5,
			},
			slot,
		});
		if (!assignment) throw new Error("a video in a video slot must be accepted");
		expect(assignment.mediaId).toBe("asset-1");
		expect(assignment.name).toBe("clip.mp4");
		expect(assignment.type).toBe(slot.kind);
		expect(assignment.sourceDuration).toBe(8.5);
	});

	test("a probe mismatch cannot retype the slot, and a still duration of 0 is omitted", () => {
		const template = multiSlotTemplate();
		// A still in an IMAGE slot is the normal case. (A still in a VIDEO
		// slot is refused — see the Product Ad test below.) A template with
		// no image slot falls back to the benign video-in-image direction:
		// a video asset keeps the slot's kind.
		const imageSlot = template.mediaSlots.find((s) => s.kind === "image");
		const stillAssignment = templateAssignmentForAsset({
			asset: { id: "asset-2", name: "photo.jpg", type: "image", duration: 0 },
			slot: imageSlot ?? template.mediaSlots[0],
		});
		const videoAssignment = templateAssignmentForAsset({
			asset: { id: "asset-3", name: "clip.mp4", type: "video", duration: 0 },
			slot: template.mediaSlots[0],
		});
		const accepted = imageSlot ? stillAssignment : videoAssignment;
		if (!accepted) throw new Error("expected a non-null assignment");
		expect(accepted.type).toBe((imageSlot ?? template.mediaSlots[0]).kind);
		expect(accepted.sourceDuration).toBeUndefined();
	});

	test("a still filled into a video slot is refused, never stored as video (Product Ad custody defect)", () => {
		// The 2026-12-14 POCO shape: a still assigned to the Product Ad
		// `detail` VIDEO slot was stored as type:"video" with kind-VIDEO
		// custody, and its one-frame proxy truncated the export at the
		// fade window. The assignment must be refused at the source.
		const template = TEMPLATES.find((candidate) => candidate.id === "product-ad");
		if (!template) throw new Error("Product Ad template not found");
		const videoSlot = template.mediaSlots.find((slot) => slot.kind === "video");
		if (!videoSlot) throw new Error("Product Ad has no video slot");
		const refused = templateAssignmentForAsset({
			asset: { id: "still-1", name: "1000219261.png", type: "image", duration: 0 },
			slot: videoSlot,
		});
		expect(refused).toBeNull();
		// The benign direction stays allowed: a video in an image slot
		// keeps the slot's image type (it plays one frame as a still).
		const imageSlot = template.mediaSlots.find((slot) => slot.kind === "image");
		if (!imageSlot) throw new Error("Product Ad has no image slot");
		const accepted = templateAssignmentForAsset({
			asset: { id: "video-1", name: "clip.mp4", type: "video", duration: 6 },
			slot: imageSlot,
		});
		expect(accepted).not.toBeNull();
		if (!accepted) throw new Error("a video in an image slot must be accepted");
		expect(accepted.type).toBe(imageSlot.kind);
	});
});
