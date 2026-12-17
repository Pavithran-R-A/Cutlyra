package app.cutlyra.editor

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Regression tests for reading numeric JS arguments through Capacitor's
 * PluginCall.
 *
 * Capacitor 8's `PluginCall.getLong(name)` returns a value only when the
 * stored object is already a `java.lang.Long`, and `getInt` only for
 * `Integer`. A JS object `{ startMs: 0, endMs: 10000 }` arrives with
 * `Integer` values (JSON.parse), so those getters return null and Reverse
 * rejected every request with "startMs and endMs are required".
 */
class PluginCallArgsTest {

    @Test
    fun jsIntegerNumberIsReadAsLong() {
        // What JSON.parse / the WebView bridge actually delivers for 0..10000.
        assertEquals(0L, PluginCallArgs.numberAsLong(Integer.valueOf(0)))
        assertEquals(10_000L, PluginCallArgs.numberAsLong(Integer.valueOf(10_000)))
        assertEquals(9_000_000L, PluginCallArgs.numberAsLong(Integer.valueOf(9_000_000)))
    }

    @Test
    fun longDoubleFloatAndShortNumbersAreRead() {
        assertEquals(1_700_000_000_000L, PluginCallArgs.numberAsLong(java.lang.Long.valueOf(1_700_000_000_000L)))
        assertEquals(42L, PluginCallArgs.numberAsLong(java.lang.Double.valueOf(42.0)))
        assertEquals(42L, PluginCallArgs.numberAsLong(java.lang.Float.valueOf(42.0f)))
        assertEquals(7L, PluginCallArgs.numberAsLong(java.lang.Short.valueOf(7.toShort())))
    }

    @Test
    fun intArgumentAcceptsJsIntegerAndWholeDouble() {
        assertEquals(30, PluginCallArgs.numberAsInt(Integer.valueOf(30)))
        assertEquals(24, PluginCallArgs.numberAsInt(java.lang.Double.valueOf(24.0)))
        assertEquals(60, PluginCallArgs.numberAsInt(java.lang.Long.valueOf(60L)))
    }

    @Test
    fun missingOrNonNumericValuesStayNull() {
        assertNull(PluginCallArgs.numberAsLong(null))
        assertNull(PluginCallArgs.numberAsLong("1000"))
        assertNull(PluginCallArgs.numberAsLong(true))
        assertNull(PluginCallArgs.numberAsLong(java.lang.Double.valueOf(Double.NaN)))
        assertNull(PluginCallArgs.numberAsLong(java.lang.Double.valueOf(Double.POSITIVE_INFINITY)))
        assertNull(PluginCallArgs.numberAsInt(null))
        assertNull(PluginCallArgs.numberAsInt("30"))
        // A long that cannot fit an Int is refused, not truncated.
        assertNull(PluginCallArgs.numberAsInt(java.lang.Long.valueOf(5_000_000_000L)))
    }
}
