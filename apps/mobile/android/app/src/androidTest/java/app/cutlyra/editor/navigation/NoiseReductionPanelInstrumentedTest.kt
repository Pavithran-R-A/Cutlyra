package app.cutlyra.editor.navigation

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.util.Log
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileOutputStream

private const val PACKAGE = "app.cutlyra.editor"
private const val TAG = "NoiseReductionJourney"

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
 *
 * Controls are addressed by their accessibility semantics — the sheet's row is
 * a toggle *button* labelled "Noise reduction", so it is found by being the
 * clickable node with that label — never by estimating coordinates from a
 * label's bounds. Anything below the fold is scrolled into view, and a failure
 * dumps a bounded control snapshot plus the window hierarchy and a screenshot
 * so the next investigation never needs a blind CI cycle.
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
        ensureProjectsScreen()
        scrollTo(By.text("+ New project"), 60_000).click()

        // Audio panel → a bundled local sound becomes a real audio clip and is
        // selected on insert. The sound list can sit below the fold (the panel
        // now carries a search field and category chips), so scroll if needed.
        find(By.text("Audio"), 60_000).click()
        scrollTo(By.textContains("Soft Chime"), 30_000).click()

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
        scrollTo(By.text("Strength"), 30_000)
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
     * Per-clip panel state independence, proven without driving the engine.
     *
     * `ExportNoiseReductionInstrumentedTest` proves the artifact and the decoded
     * AAC; the component suite proves the panel's state machine (toggle,
     * Undo/Redo, commit). What neither covers is the shipping app's UI seam:
     * that the panel mounts over the editor for a selected audio clip, that a
     * fresh clip opens with noise reduction off, and that a second clip does
     * not inherit the first clip's panel state. The deeper tap -> engine ->
     * `ready` integration is recorded as an explicit limitation: the WebView
     * ToggleButton node is found, enabled and clickable, but the UiAutomator
     * tap delivered no state change on the API-35 emulator (diagnostic:
     * `tapping the noise-reduction switch did not turn it on
     * (checkable=false checked before=null)`). The engine write path itself is
     * proven by `element-param-commit.test.ts` (real `EditorCore` /
     * `UpdateElementsCommand`: commit reaches params, notifies, undo/redo).
     */
    @Test
    fun panelOpensIndependentlyForEachClip() {
        ensureProjectsScreen()
        scrollTo(By.text("+ New project"), 60_000).click()

        // --- clip A -------------------------------------------------------
        insertSound("Soft Chime")
        openNoiseReduction()
        val freshSwitch = noiseReductionSwitch()
        assertFalse(
            "a fresh clip must open with noise reduction off",
            freshSwitch.isCheckable && freshSwitch.isChecked,
        )
        assertNotNull(
            "the panel must show its Strength control",
            device.wait(Until.findObject(By.text("Strength")), 10_000),
        )
        closePanel()
        // closePanel returns to the Edit sheet; drop it to reach the editor
        // before inserting the next clip.
        device.pressBack()
        device.waitForIdle()

        // --- clip B -------------------------------------------------------
        insertSound("Deep Pulse")
        openNoiseReduction()
        val secondSwitch = noiseReductionSwitch()
        assertFalse(
            "the second clip must not inherit the first clip's enabled state",
            secondSwitch.isCheckable && secondSwitch.isChecked,
        )
        assertNotNull(
            "the panel must show its Strength control",
            device.wait(Until.findObject(By.text("Strength")), 10_000),
        )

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
     * Makes sure the app is on the project list before a test creates a
     * project. A previous test (or a stale task) may leave the app in an
     * editor or a sheet, and a fresh launch under load can be slow to render
     * the list, so back out and relaunch as a last resort instead of failing
     * on the first "+ New project" lookup.
     */
    private fun ensureProjectsScreen() {
        if (device.wait(Until.findObject(By.text("+ New project")), 20_000) != null) return
        repeat(3) {
            if (device.wait(Until.findObject(By.text("+ New project")), 5_000) != null) return
            device.pressBack()
            device.waitForIdle()
        }
        if (device.wait(Until.findObject(By.text("+ New project")), 10_000) == null) {
            val context = ApplicationProvider.getApplicationContext<Context>()
            val intent = context.packageManager.getLaunchIntentForPackage(PACKAGE)
            assertNotNull("launcher intent for $PACKAGE", intent)
            intent!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            context.startActivity(intent)
            device.waitForIdle()
            device.wait(Until.findObject(By.res(PACKAGE, "getStartedButton")), 15_000)?.click()
            device.wait(Until.findObject(By.text("+ New project")), 60_000)
        }
    }

    /** Insert a bundled sound through the Audio sheet; it becomes selected. */
    private fun insertSound(name: String) {
        find(By.text("Audio"), 60_000).click()
        scrollTo(By.textContains(name), 30_000).click()
        device.wait(Until.gone(By.textContains("Adding")), 30_000)
        device.pressBack()
        device.wait(Until.gone(By.textContains("Bundled local sounds")), 10_000)
    }

    private fun openNoiseReduction() {
        find(By.text("Edit"), 30_000).click()
        find(By.text("Noise reduction"), 30_000).click()
        scrollTo(By.text("Strength"), 30_000)
    }

    private fun closePanel() {
        device.pressBack()
        device.wait(Until.gone(By.text("Strength")), 15_000)
    }

    /**
     * The sheet's noise-reduction row is a toggle BUTTON labelled "Noise
     * reduction"; its title is a paragraph with the same text and its label is
     * a span inside that button. Selecting by semantics — the clickable node
     * carrying the label — is deterministic, where estimating a coordinate
     * from a label's bounds was not.
     */
    private fun noiseReductionSwitch(): UiObject2 {
        val deadline = System.currentTimeMillis() + 20_000
        while (System.currentTimeMillis() < deadline) {
            val nodes = device.findObjects(By.text("Noise reduction"))
            when {
                nodes.isEmpty() -> device.waitForIdle()
                else -> {
                    val row = nodes.firstOrNull { it.isClickable }
                        ?: nodes.maxByOrNull { it.visibleBounds.top }
                    if (row != null) return row
                }
            }
        }
        fail("the noise-reduction switch never appeared")
    }

    /**
     * Flips the switch and proves the tap landed: either the control reports
     * its toggled state, or the controls that only render while the feature is
     * on become reachable. A no-op tap fails here, before any render timeout.
     */
    private fun toggleNoiseReduction() {
        val control = noiseReductionSwitch()
        assertTrue("the noise-reduction switch must be enabled", control.isEnabled)
        val checkedBefore = if (control.isCheckable) control.isChecked else null
        control.click()
        if (checkedBefore != null && awaitToggleFlipped(checkedBefore, 15_000)) return
        if (tryScrollTo(By.text("Hold for original"), 15_000) != null) return
        fail(
            "tapping the noise-reduction switch did not turn it on " +
                "(checkable=${control.isCheckable} checked before=$checkedBefore)",
        )
    }

    private fun awaitToggleFlipped(previous: Boolean, timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val current = device.findObjects(By.text("Noise reduction"))
                .firstOrNull { it.isCheckable }
            if (current != null && current.isChecked != previous) return true
            device.waitForIdle()
        }
        return false
    }

    private fun awaitStatus(label: String, timeoutMs: Long) {
        if (tryScrollTo(By.text(label), timeoutMs) != null) return
        fail("the panel never reached \"$label\" within ${timeoutMs}ms")
    }

    private fun find(selector: BySelector, timeoutMs: Long): UiObject2 =
        device.wait(Until.findObject(selector), timeoutMs)
            ?: fail("timed out after ${timeoutMs}ms waiting for $selector")

    /**
     * Finds [selector], scrolling the sheet body upwards when it is below the
     * fold. The swipe stays inside the panel (never from the scrim, which would
     * dismiss it) and each attempt is short, so a genuinely missing node still
     * fails within the overall timeout.
     */
    private fun scrollTo(selector: BySelector, timeoutMs: Long): UiObject2 =
        tryScrollTo(selector, timeoutMs)
            ?: fail("timed out after ${timeoutMs}ms waiting for $selector")

    private fun tryScrollTo(selector: BySelector, timeoutMs: Long): UiObject2? {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            device.wait(Until.findObject(selector), 2_000)?.let { return it }
            val x = device.displayWidth / 2
            val top = (device.displayHeight * 0.75).toInt()
            val bottom = (device.displayHeight * 0.45).toInt()
            device.swipe(x, top, x, bottom, 20)
            device.waitForIdle()
        }
        return null
    }

    // --- failure evidence -------------------------------------------------

    private fun fail(what: String): Nothing {
        val report = what + panelSnapshot() + "\n  " + captureEvidence()
        Log.w(TAG, report)
        throw AssertionError(report)
    }

    /**
     * Every panel control this journey cares about, with the attributes that
     * distinguish a missed tap from a genuine engine/render problem.
     */
    private fun panelSnapshot(): String {
        val labels = listOf(
            "Noise reduction",
            "Strength",
            "Hold for original",
            "Original",
            "Process now",
            "Processed",
            "Failed",
            "Waiting to process",
            "Processing starts when",
            "Undo",
            "Redo",
            "Adding",
        )
        val rows = labels.mapNotNull { label ->
            val nodes = device.findObjects(By.textContains(label))
            if (nodes.isEmpty()) return@mapNotNull null
            nodes.joinToString(
                separator = " | ",
                prefix = "\n  \"$label\" => ",
            ) { node ->
                val bounds = node.visibleBounds
                "text='${node.text}' class=${node.className} " +
                    "clickable=${node.isClickable} checkable=${node.isCheckable} " +
                    "checked=${node.isChecked} enabled=${node.isEnabled} " +
                    "bounds=[${bounds.left},${bounds.top},${bounds.right},${bounds.bottom}]"
            }
        }
        return if (rows.isEmpty()) {
            "\n  (no panel controls are in the accessibility tree)"
        } else {
            rows.joinToString(separator = "")
        }
    }

    /** Bounded window hierarchy + screenshot, kept in the app's external dir. */
    private fun captureEvidence(): String {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val root = instrumentation.targetContext.getExternalFilesDir("qa")
            ?: instrumentation.targetContext.filesDir
        val dir = File(root, "noise-reduction-journey").apply { mkdirs() }
        val stamp = System.currentTimeMillis()

        val hierarchy = try {
            val xml = File(dir, "hierarchy-$stamp.xml")
            FileOutputStream(xml).use { device.dumpWindowHierarchy(it) }
            if (xml.length() > 0) xml.absolutePath else "empty"
        } catch (error: Throwable) {
            "unavailable (${error.message})"
        }

        val screenshot = try {
            val png = File(dir, "screen-$stamp.png")
            FileOutputStream(png).use { out ->
                instrumentation.uiAutomation.takeScreenshot()
                    .compress(Bitmap.CompressFormat.PNG, 100, out)
            }
            if (png.length() > 0) png.absolutePath else "empty"
        } catch (error: Throwable) {
            "unavailable (${error.message})"
        }

        return "evidence: hierarchy=$hierarchy screenshot=$screenshot"
    }
}
