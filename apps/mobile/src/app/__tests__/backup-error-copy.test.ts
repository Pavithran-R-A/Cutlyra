/**
 * D-025's user-facing half: a restore that the native side refuses for lack of
 * storage must reach the screen as one clear instruction.
 *
 * The Kotlin side throws `ArchiveException(INSUFFICIENT_STORAGE, "<n> MB
 * available, <m> MB needed. Free some space and try again.")` before extracting
 * anything. The bridge wraps that in `NativeBridgeError` with code
 * `INSUFFICIENT_STORAGE`, and `describeBackupError` turns it into the sentence
 * the user actually reads. Before this cycle none of that copy was pinned: the
 * Kotlin cases ended at the exception, so a reworded case label or a dropped
 * code would have shipped silently and the user would have seen the raw detail
 * with no explanation of what to do.
 *
 * Pure function, no bridge mock: this file must never register a module double,
 * because `backup-cleanup.test.ts` owns the only `@cutlyra/native-bridge` fake.
 */
import { describe, expect, test } from "bun:test";
import { BackupError } from "@cutlyra/editor-core/services/backup/types";
import { describeBackupError } from "../backup";

describe("describeBackupError - restore storage refusal (D-025)", () => {
	test("a native insufficient-storage refusal says what to do", () => {
		const message = describeBackupError(
			new BackupError({
				code: "INSUFFICIENT_STORAGE",
				message: "12 MB available, 340 MB needed. Free some space and try again.",
			}),
		);

		expect(message).toStartWith("There is not enough free storage to restore this archive.");
		// The native numbers and the action survive verbatim: they are the only
		// part that tells the user how much to free.
		expect(message).toContain("12 MB available, 340 MB needed.");
		expect(message).toContain("Free some space and try again.");
	});

	test("the same code stays truthful when the detail is a streaming abort", () => {
		const message = describeBackupError(
			new BackupError({
				code: "INSUFFICIENT_STORAGE",
				message:
					"Free storage dropped below the 16 MB safety margin while extracting (4 MB available). Free some space and try again.",
			}),
		);

		expect(message).toStartWith("There is not enough free storage to restore this archive.");
		expect(message).toContain("4 MB available");
		expect(message).toContain("safety margin");
	});

	test("the refusal is never mistaken for damage or a permission problem", () => {
		const storage = describeBackupError(
			new BackupError({ code: "INSUFFICIENT_STORAGE", message: "detail" }),
		);
		const corrupt = describeBackupError(
			new BackupError({ code: "CORRUPT_ARCHIVE", message: "detail" }),
		);
		const denied = describeBackupError(
			new BackupError({ code: "PERMISSION_DENIED", message: "detail" }),
		);

		expect(storage).not.toBe(corrupt);
		expect(storage).not.toBe(denied);
		expect(storage).not.toContain("damaged");
		expect(storage).not.toContain("Permission");
		// Storage is the one failure the user can actually fix, so it must not
		// borrow the "nothing was changed" wording reserved for a cancel either.
		expect(storage).not.toContain("Cancelled");
	});
});
