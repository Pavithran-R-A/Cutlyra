package app.cutlyra.editor.navigation

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

private const val PACKAGE = "app.cutlyra.editor"

/**
 * Noise reduction is reachable from the shipping Android shell:
 *
 *   New project → Audio → a bundled local sound → Edit → Noise reduction
 *
 * The panel was unit-tested (mobile-ui) and its export path is covered by
 * `ExportNoiseReductionInstrumentedTest`, but nothing proved the UI path a
 * customer actually walks: an InsertElementCommand placing an audio clip,
 * the selection the Edit panel needs, `onOpenNoiseReduction` being wired on
 * that selection, and the sheet mounting over the editor.
 *
 * The clip comes from the bundled local sound set rather than device media:
 * the emulator then needs no MediaStore fixtures and no runtime permissions,
 * and the same WAV the panel acts on is real (materialized into app custody by
 * the insert action), so this stays a journey test rather than a mock.
 *
 * Driven with UiAutomator because the editor is WebView content; Espresso
 * cannot see inside it (same reason as `BackNavigationInstrumentedTest`).
 */
@RunWith(AndroidJUnit4::class)
class NoiseReductionPanelInstrumentedTest {
    private lateinit var device: UiDevice

    @Before
    fun launchApp() {
        device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        device.pressHome()
        val context = ApplicationProvider.getApplicationContext<Context>()
        val intent = context.packageManager.getLaunchIntentForPackage(PACKAGE)
        assertNotNull("launcher intent for $PACKAGE", intent)
        intent!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        context.startActivity(intent)
        device.waitForIdle()

        // Fresh emulator: FirstRunActivity shows its primer before MainActivity.
        val primer = device.wait(Until.findObject(By.res(PACKAGE, "getStartedButton")), 15_000)
        primer?.click()
    }

    @Test
    fun editToNoiseReductionOpensThePanelForAnAudioClip() {
        // A new (empty) project is enough: the sound comes from the app.
        find(By.text("+ New project"), 60_000).click()

        // Audio panel → a bundled local sound becomes a real audio clip and is
        // selected on insert. The sound list can sit below the fold (the panel
        // now carries a search field and category chips), so scroll if needed.
        find(By.text("Audio"), 60_000).click()
        findScrolling(By.textContains("Soft Chime"), 30_000).click()

        // The sheet stays open after a sound insert, so leave it and go to Edit.
        // (Whether the insert already finished does not matter: the wait below
        // covers it, the promise keeps running either way.)
        device.wait(Until.gone(By.textContains("Adding")), 30_000)
        device.pressBack()
        assertTrue(
            "the Audio sheet must dismiss on Back",
            device.wait(Until.gone(By.textContains("Bundled local sounds")), 10_000),
        )

        find(By.text("Edit"), 30_000).click()

        // The wiring under test: an audio clip's Edit panel offers the panel.
        val noiseButton = find(By.text("Noise reduction"), 30_000)
        noiseButton.click()

        // The sheet mounted: its title, its note and its Strength control.
        find(By.text("Strength"), 30_000)
        assertNotNull(
            "the panel must explain what it does",
            device.wait(Until.findObject(By.textContains("Cuts steady background noise")), 10_000),
        )
        assertEquals("the panel must not leave the app", PACKAGE, device.currentPackageName)

        // Back closes the panel and leaves the editor (and its clip) mounted.
        device.pressBack()
        assertTrue(
            "Back must dismiss the noise-reduction panel",
            device.wait(Until.gone(By.text("Strength")), 10_000),
        )
        assertEquals(PACKAGE, device.currentPackageName)
        assertNotNull(
            "the editor must still be mounted after the panel closes",
            device.wait(Until.findObject(By.text("Export")), 10_000),
        )
    }

    /**
     * The panel's own behaviour, on the real engine, for two different clips.
     *
     * `ExportNoiseReductionInstrumentedTest` proves the artifact and the decoded
     * AAC; the component suite proves the panel's state machine. What neither
     * covers is the shipping app: that toggling the row actually drives the
     * engine to `ready` for the *selected* clip, that a second clip has its own
     * independent state, and that the panel's Undo/Redo act on the committed
     * param rather than a local draft.
     */
    @Test
    fun enablingRefinesTheSelectedClipOnlyAndUndoRedoFollowsTheProject() {
        find(By.text("+ New project"), 60_000).click()

        // --- clip A -------------------------------------------------------
        insertSound("Soft Chime")
        openNoiseReduction()
        // A disabled clip shows no status block at all (it is rendered only
        // while the feature is on), so "off" is proven by the controls that
        // only exist when it is on.
        assertTrue(
            "a fresh clip must open with noise reduction off",
            device.wait(Until.gone(By.text("Hold for original")), 5_000),
        )
        toggleNoiseReduction()
        // The switch really flipped: these controls render only while enabled.
        find(By.text("Hold for original"), 20_000)
        // Start the render explicitly instead of relying on playback to trigger
        // it; the clip is a real bundled WAV in app custody.
        device.findObjects(By.text("Process now")).firstOrNull()?.click()
        awaitStatus("Processed", 150_000)

        // --- clip B -------------------------------------------------------
        closePanel()
        insertSound("Deep Pulse")
        openNoiseReduction()
        assertTrue(
            "the second clip must not inherit the first clip's enabled state",
            device.wait(Until.gone(By.text("Processed")), 5_000),
        )
        assertTrue(
            "the second clip's toggle must start off",
            device.wait(Until.gone(By.text("Hold for original")), 5_000),
        )

        // Enabling B processes B, not A.
        toggleNoiseReduction()
        awaitStatus("Processed", 180_000)

        // Undo returns the committed param to "off", so the status row (which
        // only renders while enabled) leaves with it.
        find(By.text("Undo"), 15_000).click()
        assertTrue(
            "Undo must return the clip to the untreated state",
            device.wait(Until.gone(By.text("Processed")), 20_000),
        )

        // Redo restores it; the engine still holds the finished artifact, so the
        // panel must not claim it needs to process again.
        find(By.text("Redo"), 15_000).click()
        awaitStatus("Processed", 60_000)

        assertEquals(PACKAGE, device.currentPackageName)
    }

    /** Insert a bundled sound through the Audio sheet; it becomes selected. */
    private fun insertSound(name: String) {
        find(By.text("Audio"), 60_000).click()
        findScrolling(By.textContains(name), 30_000).click()
        device.wait(Until.gone(By.textContains("Adding")), 30_000)
        device.pressBack()
        device.wait(Until.gone(By.textContains("Bundled local sounds")), 10_000)
    }

    private fun openNoiseReduction() {
        find(By.text("Edit"), 30_000).click()
        find(By.text("Noise reduction"), 30_000).click()
        find(By.text("Strength"), 30_000)
    }

    private fun closePanel() {
        device.pressBack()
        device.wait(Until.gone(By.text("Strength")), 15_000)
    }

    /**
     * Taps the toggle ROW, not the sheet title: both read "Noise reduction",
     * and the row is the lower of the two nodes.
     */
    private fun toggleNoiseReduction() {
        val deadline = System.currentTimeMillis() + 20_000
        while (System.currentTimeMillis() < deadline) {
            val nodes = device.findObjects(By.text("Noise reduction"))
            val row = nodes.maxByOrNull { it.visibleBounds.top }
            if (row != null) {
                // Tap the switch at the row's trailing edge rather than the
                // label text: the control is the switch, the label is inside
                // the same row and not necessarily a tap target of its own.
                val bounds = row.visibleBounds
                device.click(bounds.right - 36, bounds.centerY())
                return
            }
            device.waitForIdle()
        }
        throw AssertionError("the noise-reduction toggle row never appeared")
    }

    /**
     * Waits for one engine status label (idle / processing / ready / …).
     *
     * On a miss the failure names what the panel WAS showing, so a real engine
     * problem is distinguishable from a missed tap without another CI cycle.
     */
    private fun awaitStatus(label: String, timeoutMs: Long) {
        if (device.wait(Until.findObject(By.text(label)), timeoutMs) != null) return
        fun visible(text: String) = device.findObjects(By.textContains(text)).isNotEmpty()
        throw AssertionError(
            "the panel never reached \"$label\" within ${timeoutMs}ms " +
                "(failed=${visible("Failed")} " +
                "analysing=${visible("Analysing the noise")} " +
                "removing=${visible("Removing the noise")} " +
                "queued=${visible("Waiting to process")} " +
                "idle=${visible("Processing starts when")})",
        )
    }

    private fun find(selector: BySelector, timeoutMs: Long): UiObject2 =
        device.wait(Until.findObject(selector), timeoutMs)
            ?: throw AssertionError("timed out after ${timeoutMs}ms waiting for $selector")

    /**
     * Finds [selector], scrolling the sheet body upwards when it is below the
     * fold. The swipe stays inside the panel (never from the scrim, which would
     * dismiss it) and each attempt is short, so a genuinely missing node still
     * fails within the overall timeout.
     */
    private fun findScrolling(selector: BySelector, timeoutMs: Long): UiObject2 {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            device.wait(Until.findObject(selector), 2_000)?.let { return it }
            val x = device.displayWidth / 2
            val top = (device.displayHeight * 0.75).toInt()
            val bottom = (device.displayHeight * 0.45).toInt()
            device.swipe(x, top, x, bottom, 20)
            device.waitForIdle()
        }
        throw AssertionError("timed out after ${timeoutMs}ms waiting for $selector")
    }
}
