"use client";

import { useEditor } from "@/editor/use-editor";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import {
	Section,
	SectionContent,
	SectionField,
	SectionFields,
	SectionHeader,
	SectionTitle,
} from "@/components/section";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AudioElement, VideoElement } from "@/timeline";
const NOISE_REDUCTION_STRENGTH_MIN_DB = 0;
const NOISE_REDUCTION_STRENGTH_MAX_DB = 24;
const DEFAULT_NOISE_REDUCTION_STRENGTH_DB = 12;

type NoiseReductionValue = { enabled: boolean; strengthDb: number };

function readNr(element: AudioElement | VideoElement): NoiseReductionValue {
	const raw = (element.params as { noiseReduction?: unknown } | undefined)
		?.noiseReduction;
	if (raw && typeof raw === "object") {
		const r = raw as { enabled?: unknown; strengthDb?: unknown };
		return {
			enabled: r.enabled === true,
			strengthDb:
				typeof r.strengthDb === "number"
					? r.strengthDb
					: DEFAULT_NOISE_REDUCTION_STRENGTH_DB,
		};
	}
	return { enabled: false, strengthDb: DEFAULT_NOISE_REDUCTION_STRENGTH_DB };
}

export function NoiseReductionTab({
	element,
	trackId,
}: {
	element: AudioElement | VideoElement;
	trackId: string;
}) {
	const editor = useEditor();
	const value = readNr(element);
	const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [comparing, setComparing] = useState(false);

	const schedulePreview = (next: NoiseReductionValue) => {
		if (previewTimer.current) clearTimeout(previewTimer.current);
		previewTimer.current = setTimeout(() => {
			preview(next);
		}, 120);
	};

	const startComparing = () => {
		if (!value.enabled) return;
		setComparing(true);
		preview({ ...value, enabled: false });
	};

	const stopComparing = () => {
		if (!comparing) return;
		setComparing(false);
		preview(value);
	};

	const commit = (next: NoiseReductionValue) => {
		editor.timeline.updateElements({
			updates: [
				{
					trackId,
					elementId: element.id,
					patch: {
						params: {
							...element.params,
							// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
							noiseReduction: next as unknown as (typeof element.params)[string],
						},
					},
				},
			],
		});
	};

	const preview = (next: NoiseReductionValue) => {
		editor.timeline.previewElements({
			updates: [
				{
					trackId,
					elementId: element.id,
					updates: {
						params: {
							...element.params,
							// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
							noiseReduction: next as unknown as (typeof element.params)[string],
						},
					},
				},
			],
		});
	};

	return (
		<Section collapsible sectionKey={`${element.id}:noise-reduction`}>
			<SectionHeader>
				<SectionTitle>Noise reduction</SectionTitle>
			</SectionHeader>
			<SectionContent>
				<SectionFields>
					<SectionField label="Enable">
						<Switch
							checked={value.enabled}
							onCheckedChange={(checked) =>
								commit({ ...value, enabled: checked })
							}
						/>
					</SectionField>
					<SectionField label={`Strength (${value.strengthDb} dB)`}>
						<Slider
							min={NOISE_REDUCTION_STRENGTH_MIN_DB}
							max={NOISE_REDUCTION_STRENGTH_MAX_DB}
							step={1}
							value={[value.strengthDb]}
							onValueChange={(v) =>
								schedulePreview({ ...value, strengthDb: v[0] ?? value.strengthDb })
							}
							onValueCommit={(v) => {
								if (previewTimer.current) clearTimeout(previewTimer.current);
								commit({ ...value, strengthDb: v[0] ?? value.strengthDb });
							}}
							disabled={!value.enabled}
						/>
					</SectionField>
					{value.enabled ? (
						<SectionField label="Compare">
							<Button
								variant="outline"
								size="sm"
								aria-pressed={comparing}
								onPointerDown={startComparing}
								onPointerUp={stopComparing}
								onPointerLeave={stopComparing}
								onPointerCancel={stopComparing}
							>
								{comparing ? "Original" : "Hold for original"}
							</Button>
						</SectionField>
					) : null}
				</SectionFields>
			</SectionContent>
		</Section>
	);
}