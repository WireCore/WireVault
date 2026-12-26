package net.wirecore.wirevault.device

import org.junit.Assert.assertEquals
import org.junit.Test

class ClipboardTest {
  private fun steps(token: String?) = mutableListOf<String>().also { log ->
    Clipboard.start(token, { log += "foreground" }, { log += "stop" }, { log += "clear $it" })
  }

  @Test
  fun aStartWithoutTokenGoesToTheForegroundBeforeItStops() {
    assertEquals(listOf("foreground", "stop"), steps(null))
  }

  @Test
  fun aStartWithTokenSchedulesItsClear() {
    assertEquals(listOf("foreground", "clear t1"), steps("t1"))
  }
}
