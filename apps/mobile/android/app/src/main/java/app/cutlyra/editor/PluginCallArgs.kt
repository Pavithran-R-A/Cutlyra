package app.cutlyra.editor

import com.getcapacitor.PluginCall

/**
 * Reads numeric arguments from a Capacitor PluginCall.
 *
 * Capacitor 8's `PluginCall.getLong(name)` accepts only a `java.lang.Long`
 * and `getInt` only an `Integer`, but JS numbers arrive from JSON.parse as
 * `Integer` (whole numbers) or `Double` (fractions / large values). Those
 * getters therefore return null for ordinary JS calls such as
 * `{ startMs: 0, endMs: 10000 }`; these helpers convert any finite Number.
 */
object PluginCallArgs {
    fun long(call: PluginCall, name: String): Long? = numberAsLong(call.data.opt(name))

    fun int(call: PluginCall, name: String): Int? = numberAsInt(call.data.opt(name))

    fun numberAsLong(value: Any?): Long? = when (value) {
        is Long -> value
        is Int -> value.toLong()
        is Short -> value.toLong()
        is Byte -> value.toLong()
        is Double ->
            if (value.isFinite() &&
                value >= Long.MIN_VALUE.toDouble() &&
                value <= Long.MAX_VALUE.toDouble()
            ) {
                value.toLong()
            } else {
                null
            }
        is Float -> if (value.isFinite()) value.toLong() else null
        else -> null
    }

    fun numberAsInt(value: Any?): Int? = when (value) {
        is Int -> value
        is Short -> value.toInt()
        is Byte -> value.toInt()
        is Long -> if (value in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong()) value.toInt() else null
        is Double ->
            if (value.isFinite() &&
                value >= Int.MIN_VALUE.toDouble() &&
                value <= Int.MAX_VALUE.toDouble()
            ) {
                value.toInt()
            } else {
                null
            }
        is Float -> if (value.isFinite()) value.toInt() else null
        else -> null
    }
}
