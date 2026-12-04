import {
	EqParams,
	highShelfCoefficients,
	isEqDefault,
	lowShelfCoefficients,
	peakingCoefficients,
} from "./eq";

/**
 * Build a Web Audio filter chain (three IIR filters in series) that mirrors
 * the native Android three-band EQ. Uses the SAME biquad coefficients as
 * `eq.ts`, fed to `IIRFilterNode`, so the preview and the exported PCM apply
 * an identical difference equation.
 *
 * Returns `null` when the params are flat or bypassed, so the caller can skip
 * filtering entirely (byte-identical to the unprocessed path).
 */
export function createEqFilterChain({
	context,
	params,
}: {
	context: BaseAudioContext;
	params: EqParams;
}): AudioNode[] | null {
	if (params.bypass || isEqDefault(params)) return null;
	const sr = context.sampleRate;
	const low = lowShelfCoefficients({ gainDb: params.bass, sampleRate: sr });
	const mid = peakingCoefficients({ gainDb: params.mid, sampleRate: sr });
	const high = highShelfCoefficients({ gainDb: params.treble, sampleRate: sr });

	const make = (c: { b0: number; b1: number; b2: number; a1: number; a2: number }) =>
		new IIRFilterNode(context, {
			feedforward: [c.b0, c.b1, c.b2],
			feedback: [1, c.a1, c.a2],
		});

	return [make(low), make(mid), make(high)];
}

/**
 * Connect `source` through the EQ chain (if any) to `destination`.
 * Returns the node that `source` should connect to (the first filter, or
 * `destination` itself when bypassed/flat).
 */
export function connectWithEq({
	source,
	destination,
	context,
	params,
}: {
	source: AudioNode;
	destination: AudioNode;
	context: BaseAudioContext;
	params: EqParams;
}): AudioNode {
	const chain = createEqFilterChain({ context, params });
	if (!chain) {
		source.connect(destination);
		return destination;
	}
	source.connect(chain[0]);
	for (let i = 0; i < chain.length - 1; i++) {
		chain[i].connect(chain[i + 1]);
	}
	chain[chain.length - 1].connect(destination);
	return chain[0];
}
