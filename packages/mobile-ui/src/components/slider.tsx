import { useId } from "react";
import { Slider as SliderPrimitive } from "radix-ui";
import { cn } from "../lib/cn";

interface CcSliderProps {
	value: number;
	min?: number;
	max?: number;
	step?: number;
	onChange: (value: number) => void;
	onValueCommit?: (value: number) => void;
	"aria-label": string;
	className?: string;
	disabled?: boolean;
}

/**
 * A thin cyan-filled track + circular thumb, matching every slider-shaped
 * control implied across the corpus (Filters intensity, §3.7; Volume, Fade,
 * Speed, §3.2/4.1/4.3; Overlay opacity, §3.5) — none of which were
 * screenshotted directly, so exact track thickness/thumb size are the same
 * DESIGN DECISION tier as the rest of this kit's un-measurable metrics, not
 * a pixel read. Built on radix-ui's Slider primitive, same import as
 * apps/web/src/components/ui/slider.tsx, restyled with plain CSS classes
 * instead of Tailwind (see components.css header for why).
 */
export function CcSlider({
	value,
	min = 0,
	max = 100,
	step = 1,
	onChange,
	onValueCommit,
	className,
	disabled,
	"aria-label": ariaLabel,
	...rest
}: CcSliderProps) {
	// D-033: Radix puts aria-label only on the Root wrapper, not on the
	// role="slider" thumb, so every panel slider used to reach Android's
	// accessibility tree unnamed. The thumb is named through
	// aria-labelledby (Chromium maps a related-element name to the node name;
	// an attribute name on a slider lands in the supplemental description
	// instead), pointing at a real text node in the same component.
	const labelId = useId();
	return (
		<SliderPrimitive.Root
			className={cn("cc-slider", className)}
			value={[value]}
			min={min}
			max={max}
			step={step}
			disabled={disabled}
			aria-label={ariaLabel}
			onValueChange={([v]) => onChange(v)}
			onValueCommit={onValueCommit ? ([v]) => onValueCommit(v) : undefined}
			{...rest}
		>
			<SliderPrimitive.Track className="cc-slider__track">
				<SliderPrimitive.Range className="cc-slider__range" />
			</SliderPrimitive.Track>
			<SliderPrimitive.Thumb className="cc-slider__thumb" aria-labelledby={labelId} />
			<span id={labelId} className="cc-sr-only">
				{ariaLabel}
			</span>
		</SliderPrimitive.Root>
	);
}
