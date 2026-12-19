/**
 * Long-audio timeline waveform guard.
 *
 * A WebView canvas whose backing width exceeds 65535 px renders nothing (the
 * context returns an empty image), so an 8-minute audio clip at the timeline's
 * 60 px/s zoom on a 3x-DPR phone produced a blank waveform strip on device.
 * The backing store must stay bounded while the CSS width still spans the clip.
 */
import { installDom } from "../../test-support/install-dom";

installDom();

import { afterEach, describe, expect, test } from "bun:test";

const { render, cleanup } = await import("@testing-library/react");
const { AudioWaveformMini } = await import("./audio-waveform-mini");

type Drawn = { setTransform: number[][]; fillRects: number };
let drawn: Drawn;
let originalGetContext: PropertyDescriptor | undefined;
let originalDpr: PropertyDescriptor | undefined;

function installFakeCanvas() {
	drawn = { setTransform: [], fillRects: 0 };
	const canvasProto = window.HTMLCanvasElement.prototype;
	originalGetContext = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
	originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
	Object.defineProperty(window, "devicePixelRatio", {
		value: 3,
		configurable: true,
	});
	const fakeContext = {
		fillStyle: "",
		setTransform: (...args: number[]) => {
			drawn.setTransform.push(args);
		},
		clearRect: () => {},
		fillRect: () => {
			drawn.fillRects += 1;
		},
	};
	Object.defineProperty(canvasProto, "getContext", {
		value: (kind: string) => (kind === "2d" ? fakeContext : null),
		configurable: true,
		writable: true,
	});
}

afterEach(() => {
	cleanup();
	const canvasProto = window.HTMLCanvasElement.prototype;
	if (originalGetContext) {
		Object.defineProperty(canvasProto, "getContext", originalGetContext);
	}
	if (originalDpr) Object.defineProperty(window, "devicePixelRatio", originalDpr);
});

describe("AudioWaveformMini long-audio backing store", () => {
	test("keeps the canvas backing width under the WebView 65535 px limit for an 8-minute clip", () => {
		installFakeCanvas();
		const { container } = render(
			<AudioWaveformMini peaks={[0.2, 0.9, 0.4]} widthPx={28802} heightPx={44} />,
		);
		const canvas = container.querySelector<HTMLCanvasElement>("canvas");
		expect(canvas).not.toBeNull();
		expect(canvas?.width).toBeGreaterThan(0);
		expect(canvas?.width).toBeLessThanOrEqual(65535);
		expect(canvas?.width).toBeLessThanOrEqual(16384);
		expect(drawn.fillRects).toBeGreaterThan(0);
		expect(drawn.setTransform.length).toBeGreaterThan(0);
	});

	test("keeps the normal short-clip canvas at full device-pixel sharpness", () => {
		installFakeCanvas();
		const { container } = render(
			<AudioWaveformMini peaks={[0.5]} widthPx={300} heightPx={44} />,
		);
		const canvas = container.querySelector<HTMLCanvasElement>("canvas");
		expect(canvas?.width).toBe(900);
		expect(canvas?.height).toBe(132);
	});
});
