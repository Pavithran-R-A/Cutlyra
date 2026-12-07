import { describe, expect, test } from "bun:test";
import {
	CONSERVATIVE_CHANNEL_COUNT,
	CONSERVATIVE_SAMPLE_RATE,
	MAX_PREPARED_SPAN_SECONDS,
	decidePreparedBufferAdmission,
	describePreparedBufferRefusal,
	estimatePreparedBufferBytesAfterDecode,
	estimatePreparedBufferBytesBeforeDecode,
} from "./prepared-buffer-admission";

const MB = 1024 * 1024;

describe("pre-decode estimate", () => {
	test("grows with the source span and reports that span", () => {
		const short = estimatePreparedBufferBytesBeforeDecode({
			trimStartSeconds: 0,
			spanSeconds: 10,
			clipDurationSeconds: 10,
		});
		const long = estimatePreparedBufferBytesBeforeDecode({
			trimStartSeconds: 0,
			spanSeconds: 600,
			clipDurationSeconds: 600,
		});
		expect(short.spanSeconds).toBe(10);
		expect(long.bytes).toBeGreaterThan(short.bytes * 50);
	});

	test("assumes the conservative rate and channel count, so it can refuse early", () => {
		const { bytes } = estimatePreparedBufferBytesBeforeDecode({
			trimStartSeconds: 0,
			spanSeconds: 60,
			clipDurationSeconds: 60,
		});
		// 60 s stereo @48k, decoded three times over plus one rendered copy.
		const expectedFrames = 60 * CONSERVATIVE_SAMPLE_RATE * 4;
		expect(bytes).toBe(expectedFrames * CONSERVATIVE_CHANNEL_COUNT * 4);
	});

	test("a trim offset counts against the decoded source", () => {
		const atStart = estimatePreparedBufferBytesBeforeDecode({
			trimStartSeconds: 0,
			spanSeconds: 30,
			clipDurationSeconds: 30,
		});
		const offset = estimatePreparedBufferBytesBeforeDecode({
			trimStartSeconds: 300,
			spanSeconds: 30,
			clipDurationSeconds: 30,
		});
		expect(offset.bytes).toBeGreaterThan(atStart.bytes);
	});
});

describe("post-decode estimate", () => {
	test("uses the real channel count and sample rate", () => {
		// 48 000 frames mono @48k, 1 s clip.
		expect(
			estimatePreparedBufferBytesAfterDecode({
				decodedFrames: 48000,
				channelCount: 1,
				clipDurationSeconds: 1,
				sampleRate: 48000,
			}),
		).toBe((48000 * 3 + 48000) * 1 * 4);

		expect(
			estimatePreparedBufferBytesAfterDecode({
				decodedFrames: 48000,
				channelCount: 2,
				clipDurationSeconds: 1,
				sampleRate: 48000,
			}),
		).toBe((48000 * 3 + 48000) * 2 * 4);
	});
});

describe("aggregate admission", () => {
	const budgetBytes = 256 * MB;

	test("admits work that fits and refuses work that does not", () => {
		expect(
			decidePreparedBufferAdmission({
				bytes: 64 * MB,
				budgetBytes,
				heldBytes: 0,
				reservedBytes: 0,
			}),
		).toMatchObject({ ok: true, totalBytes: 64 * MB });

		expect(
			decidePreparedBufferAdmission({
				bytes: 64 * MB,
				budgetBytes,
				heldBytes: 200 * MB,
				reservedBytes: 0,
			}).ok,
		).toBe(false);
	});

	test("in-flight reservations are counted, so concurrent clips cannot all pass", () => {
		// Three clips that each fit alone, but not together.
		const first = decidePreparedBufferAdmission({
			bytes: 100 * MB,
			budgetBytes,
			heldBytes: 0,
			reservedBytes: 0,
		});
		expect(first.ok).toBe(true);

		const second = decidePreparedBufferAdmission({
			bytes: 100 * MB,
			budgetBytes,
			heldBytes: 0,
			reservedBytes: first.bytes,
		});
		expect(second.ok).toBe(true);

		const third = decidePreparedBufferAdmission({
			bytes: 100 * MB,
			budgetBytes,
			heldBytes: 0,
			reservedBytes: first.bytes + second.bytes,
		});
		expect(third.ok).toBe(false);
		expect(third.totalBytes).toBe(300 * MB);
	});

	test("a re-render of the same clip replaces its own reservation", () => {
		const admission = decidePreparedBufferAdmission({
			bytes: 120 * MB,
			budgetBytes,
			heldBytes: 60 * MB,
			reservedBytes: 60 * MB,
			replacingBytes: 60 * MB,
		});
		expect(admission.ok).toBe(true);
		expect(admission.totalBytes).toBe(180 * MB);
	});

	test("the budget boundary itself is admitted", () => {
		expect(
			decidePreparedBufferAdmission({
				bytes: 100 * MB,
				budgetBytes: 100 * MB,
				heldBytes: 0,
				reservedBytes: 0,
			}).ok,
		).toBe(true);
	});
});

describe("refusal text", () => {
	test("names the length limit in minutes", () => {
		expect(describePreparedBufferRefusal({ kind: "length" })).toContain(
			`${MAX_PREPARED_SPAN_SECONDS / 60}-minute`,
		);
	});

	test("names the memory budget and a way forward", () => {
		const text = describePreparedBufferRefusal({ kind: "memory", budgetBytes: 256 * MB });
		expect(text).toContain("256 MB");
		expect(text).toContain("shorter clip");
	});
});
