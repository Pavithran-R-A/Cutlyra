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
 * Issue #13 end-to-end regression — Android system Back ordering:
 *
 *   1. Back with an open modal sheet (PanelSheet) dismisses ONLY the sheet;
 *      the app must stay in the foreground. (Pre-fix this backgrounded the
 *      app or dropped the editor while the sheet was still mounted.)
 *   2. The next Back leaves the editor for the project list (same
 *      fire-and-forget save + navigate as the top bar's X).
 *   3. Back on the project list follows normal Android behaviour and exits
 *      the app (Capacitor App plugin's documented default, performed by the
 *      bridge because the root handler reports the press unhandled).
 *
 * Driven with UiAutomator because the app's screens are WebView content:
 * Espresso cannot see or click nodes inside the WebView's accessibility
 * subtree, while UiAutomator reads exactly the node tree the system
 * exposes (the same tree `adb shell uiautomator dump` reported during the
 * POCO acceptance sessions).
 *
 * The Export sheet is used as the modal under test because it is reachable
 * from a brand-new EMPTY project (no media import needed), keeping this
 * test deterministic on a fresh CI emulator.
 *
 * Provenance: this file was untracked on 2026-11-03 (commit `2d0132f1`)
 * because the UiAutomator dependency was not yet declared in
 * `app/build.gradle`. That dependency now ships (`:app` declares
 * `androidx.test.uiautomator:uiautomator`), and the sibling
 * `NoiseReductionPanelInstrumentedTest` in this package already passed the
 * same Back-dismisses-sheet steps on the API-35 and R8 CI emulators — so the
 * journey is restored to the suite with the same semantics: recovery to the
 * project list before creating a project, and a bounded hierarchy/screenshot
 * dump on failure, instead of a blind CI cycle.
 *
 * Known limit: step 3 asserts the app package leaves the foreground. On a
 * multi-window or launcher-showing emulator the exact destination differs,
 * so the assertion is "no longer the current package", not "launcher shown".
 */
@RunWith(AndroidJUnit4::class)
class BackNavigationInstrumentedTest {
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

        // Fresh emulator: FirstRunActivity (the launcher activity) shows its
        // one-time primer before MainActivity. A rerun on the same data set
        // skips it — the wait just times out and we continue.
        val primer = device.wait(Until.findObject(By.res(PACKAGE, "getStartedButton")), 15_000)
        primer?.click()
    }

    @Test
    fun systemBack_dismissesSheet_thenLeavesEditor_thenExitsApp() {
        // Boot to the project list (WebView; wasm + fonts load on first run).
        ensureProjectsScreen()

        // Open a project -> editor shell. The top bar's Export button mounts
        // with the shell chrome, so an empty project is enough.
        find(By.text("+ New project"), 60_000).click()
        val exportButton = find(By.text("Export"), 60_000)

        // Open a modal PanelSheet (the Export sheet: Resolution / Frame rate /
        // Quality controls).
        exportButton.click()
        find(By.text("Resolution"), 30_000)

        // (1) Back dismisses ONLY the sheet — this is the issue's core
        // assertion: pre-fix, Back backgrounded the app or closed the editor
        // while the sheet stayed open.
        device.pressBack()
        assertTrue(
            "Back must dismiss the open sheet",
            device.wait(Until.gone(By.text("Resolution")), 10_000),
        )
        assertEquals(
            "Back with a sheet open must not background or leave the app",
            PACKAGE,
            device.currentPackageName,
        )
        assertNotNull(
            "the editor must still be mounted after the sheet closes",
            device.wait(Until.findObject(By.text("Export")), 5_000),
        )

        // (2) Next Back leaves the editor for the project list.
        device.pressBack()
        assertNotNull(
            "the next Back must return to the project list",
            device.wait(Until.findObject(By.text("+ New project")), 15_000),
        )
        assertEquals(PACKAGE, device.currentPackageName)

        // (3) Back on the project list exits the app (normal Android
        // behaviour — no sheet, no editor, nothing left to navigate).
        device.pressBack()
        assertTrue(
            "Back on the project list must exit the app",
            device.wait({
                device.currentPackageName != PACKAGE
            }, 15_000),
        )
    }

    /**
     * Makes sure the app is on the project list before the test creates a
     * project. Mirrors `NoiseReductionPanelInstrumentedTest.ensureProjectsScreen`:
     * a previous test (or a stale task) may leave the app in an editor or a
     * sheet, so back out and relaunch as a last resort instead of failing on
     * the first "+ New project" lookup.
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

    private fun find(selector: BySelector, timeoutMs: Long): UiObject2 =
        device.wait(Until.findObject(selector), timeoutMs)
            ?: failWithEvidence("timed out after ${timeoutMs}ms waiting for $selector", selector)

    private fun failWithEvidence(what: String, selector: BySelector): Nothing {
        val report = buildString {
            append(what)
            append("\n  current package: ${device.currentPackageName}")
            append("\n  hierarchy dump written to the test output below")
        }
        try {
            val instrumentation = InstrumentationRegistry.getInstrumentation()
            val root = instrumentation.targetContext.getExternalFilesDir("qa")
                ?: instrumentation.targetContext.filesDir
            val dir = java.io.File(root, "back-navigation").apply { mkdirs() }
            val stamp = System.currentTimeMillis()
            val xml = java.io.File(dir, "hierarchy-$stamp.xml")
            java.io.FileOutputStream(xml).use { device.dumpWindowHierarchy(it) }
            throw AssertionError("$report\n  evidence: ${xml.absolutePath}")
        } catch (error: AssertionError) {
            throw error
        } catch (error: Throwable) {
            throw AssertionError("$report (evidence unavailable: ${error.message})")
        }
    }
}
