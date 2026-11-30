/**
 * Speed curves are only offered once native export can honour them.
 *
 * PR A shipped the shared ramp engine, PR B the Media3 `SpeedProvider` export
 * path, and that path's API-35 decoded-MP4 tests are green on CI, so the
 * Normal/Curve editor is enabled by default. `EdlToComposition` still rejects
 * any ramp it cannot render.
 */
export const SPEED_RAMP_UI_ENABLED = true;
