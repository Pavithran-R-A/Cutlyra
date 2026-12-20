#!/usr/bin/env node
// Stamp the generated mobile web bundle (apps/mobile/www) with the source
// revision it was built from.
//
// Why: a stale WebView bundle inside an installed APK once caused an
// instrumented test to fail against a months-old `assets/public` copy
// (NoiseReductionPanelInstrumentedTest, 2026-12-20). The stamp lets the
// verification gate (scripts/ci/verify_web_bundle.py) compare the source
// revision, the Capacitor sync copy, the packaged APK/AAB assets and the
// assets inside an installed package before tests or release use them.
//
// Output: apps/mobile/www/build-info.json (gitignored with www/).
// Fields:
//   schema          1
//   source_commit   git HEAD SHA (or CUTLYRA_EXPECT_SHA / GITHUB_SHA)
//   source_dirty    true when tracked product sources differ from HEAD
//   built_at_utc    ISO-8601 build time (informational only)
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileDir = join(scriptDir, "..");
const repoRoot = join(mobileDir, "..", "..");
const outPath = join(mobileDir, "www", "build-info.json");

// Product source paths whose changes must invalidate a previously built
// bundle. Keep in sync with the paths the web bundle is generated from.
const SOURCE_PATHS = [
	"apps/mobile/src",
	"apps/mobile/index.html",
	"apps/mobile/spike.html",
	"apps/mobile/vite.config.ts",
	"apps/mobile/package.json",
	"packages/mobile-ui/src",
	"packages/mobile-ui/package.json",
	"packages/editor-core/src",
	"packages/editor-core/package.json",
	"packages/native-bridge/src",
	"packages/native-bridge/package.json",
];

function git(args, fallback = "") {
	try {
		return execFileSync("git", args, {
			cwd: repoRoot,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return fallback;
	}
}

const sourceCommit =
	process.env.CUTLYRA_EXPECT_SHA?.trim() ||
	process.env.GITHUB_SHA?.trim() ||
	git(["rev-parse", "HEAD"], "unknown");

const dirtyOutput = git(["status", "--porcelain", "--", ...SOURCE_PATHS]);
const sourceDirty = dirtyOutput.length > 0;

const info = {
	schema: 1,
	source_commit: sourceCommit,
	source_dirty: sourceDirty,
	built_at_utc: new Date().toISOString(),
};

writeFileSync(outPath, `${JSON.stringify(info, null, 2)}\n`, "utf8");
console.log(
	`write-build-info: ${outPath} commit=${sourceCommit} dirty=${sourceDirty}`,
);
