package dev.horizonlauncher.app.auth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class AuthErrorMappingTest {
    @Test
    fun knownXstsErrorsMapToContractCodes() {
        assertEquals("E_NO_ACCOUNT", AuthErrorMapping.forXstsError(2148916233L).code)
        assertEquals("E_AUTH", AuthErrorMapping.forXstsError(2148916238L).code)
        assertEquals("E_AUTH", AuthErrorMapping.forXstsError(2148916235L).code)
        assertEquals("E_AUTH", AuthErrorMapping.forXstsError(2148916236L).code)
        assertEquals("E_AUTH", AuthErrorMapping.forXstsError(2148916237L).code)
        assertEquals("E_AUTH", AuthErrorMapping.forXstsError(2148916227L).code)
        assertEquals("E_AUTH", AuthErrorMapping.forXstsError(-1L).code)
    }

    @Test
    fun xstsBodyParsingHandlesNumericAndStringXErr() {
        assertEquals(2148916233L, AuthErrorMapping.xErrFrom("""{"XErr":2148916233}"""))
        assertEquals(2148916238L, AuthErrorMapping.xErrFrom("""{"XErr":"2148916238"}"""))
        assertEquals(null, AuthErrorMapping.xErrFrom("not json"))
        assertEquals(null, AuthErrorMapping.xErrFrom("""{"Message":"nope"}"""))
    }

    @Test
    fun httpStatusMappingUsesPathAndStatus() {
        val profile404 = AuthErrorMapping.forHttpFailure("/minecraft/profile", 404, "")
        assertEquals("E_NO_ACCOUNT", profile404.code)
        val profile401 = AuthErrorMapping.forHttpFailure("/minecraft/profile", 401, "")
        assertEquals("E_AUTH", profile401.code)
        val entitlements404 = AuthErrorMapping.forHttpFailure("/entitlements/mcstore", 404, "")
        assertEquals("E_NO_ACCOUNT", entitlements404.code)
        val throttled = AuthErrorMapping.forHttpFailure("/authentication/login_with_xbox", 429, "")
        assertEquals("E_NETWORK", throttled.code)
        val serverError = AuthErrorMapping.forHttpFailure("/xsts/authorize", 503, "")
        assertEquals("E_NETWORK", serverError.code)
        val xstsNoBody = AuthErrorMapping.forHttpFailure("/xsts/authorize", 401, "")
        assertEquals("E_AUTH", xstsNoBody.code)
        val xstsXerr = AuthErrorMapping.forHttpFailure(
            "/xsts/authorize",
            401,
            """{"XErr":2148916233}""",
        )
        assertEquals("E_NO_ACCOUNT", xstsXerr.code)
    }

    @Test
    fun messagesNeverContainRawTokens() {
        val messages = listOf(
            AuthErrorMapping.forHttpFailure("/user/authenticate", 401, "token=abc").safeMessage,
            AuthErrorMapping.forHttpFailure("/minecraft/profile", 500, "Bearer xyz").safeMessage,
        )
        messages.forEach {
            assertFalse(it.contains("abc"))
            assertFalse(it.contains("xyz"))
            assertFalse(it.contains("Bearer"))
        }
    }
}
