/**
 * Speed curves are only offered once native export can honour them.
 *
 * PR A shipped the shared ramp engine and PR B the Media3 `SpeedProvider`
 * export path; this flag stays false until that export path's API-35 decoded
 * tests are green on CI, so the UI can never build a ramp the Android
 * exporter would refuse.
 */
export const SPEED_RAMP_UI_ENABLED = false;
