/**
 * The single engine write the noise-reduction panel performs.
 *
 * It lives in its own module so the panel's component tests can replace this
 * one binding. Bun mocks modules process-wide, and the shared
 * `../../editor/actions` module is already mocked by another panel's tests;
 * mocking it here would replace that mock for every file running in the same
 * process.
 */
export { setElementNoiseReduction as commitNoiseReduction } from "../../editor/actions";
