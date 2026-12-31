package dev.tailagent.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ArtifactLinkTest {
    private val session = "a".repeat(43)
    private val artifact = "b".repeat(43)
    private val uuid = "6fe6c3df-3ec3-4e53-a1d4-d5595d60d8d0"
    private val prefix = "tailagent-artifact://download?session=$session&artifact=$artifact" +
        "&epoch=$uuid&generation=$uuid"

    @Test
    fun parsesEncodedNamesForInstallAndSave() {
        val install = ArtifactLink.parse("$prefix&mode=install&name=%E5%BA%94%E7%94%A8%20%2B%20build.apk")!!
        assertTrue(install.install)
        assertEquals("应用 + build.apk", install.name)
        assertEquals("file name.txt", ArtifactLink.parse("$prefix&mode=save&name=file+name.txt")?.name)
    }

    @Test
    fun rejectsUnexpectedCommandsAndUnsafeFileNames() {
        assertNull(ArtifactLink.parse("$prefix&mode=install&name=file.txt"))
        assertNull(ArtifactLink.parse("$prefix&mode=save&name=folder%2Ffile.apk"))
        assertNull(ArtifactLink.parse("$prefix&mode=save&name=folder%5Cfile.apk"))
        assertNull(ArtifactLink.parse("$prefix&mode=save&name=file%00.apk"))
        assertNull(ArtifactLink.parse("$prefix&mode=save&name=file.apk&name=other.apk"))
        assertNull(ArtifactLink.parse("$prefix&mode=save&name=file.apk#extra"))
        assertNull(ArtifactLink.parse("${prefix.replace("://download?", "://relay@download?")}&mode=save&name=file.apk"))
        assertNull(ArtifactLink.parse("${prefix.replace(session, "short")}&mode=save&name=file.apk"))
    }
}
