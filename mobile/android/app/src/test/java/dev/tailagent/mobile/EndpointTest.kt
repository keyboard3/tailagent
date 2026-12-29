package dev.tailagent.mobile

import org.junit.Assert.*
import org.junit.Test

class EndpointTest {
    private val host = "my-mac.tail123.ts.net"
    private val origin = "https://$host:10443"

    @Test fun acceptsHomeOnly() {
        assertEquals("$origin/", Endpoint.parse("  " + origin.uppercase() + "/\n")?.url)
        assertEquals("$origin/", Endpoint.parse(origin)?.url)
        for (value in listOf("http://$host:10443/", "https://user@$host:10443/",
            "https://$host:10444", "https://$host.evil.org:10443/", "https://$host",
            "$origin/#inbox", "$origin/?redirect=1", "$origin/api/shared/status",
            "file:///etc", "https://-wrong.tail.ts.net:10443/", "https://my%2emac.tail123.ts.net:10443/",
            "https://127.0.0.1:10443/")) assertNull(value, Endpoint.parse(value))
    }

    @Test fun navigationIsBoundToOneOrigin() {
        val server = Endpoint.parse(origin)!!
        assertTrue(server.owns("$origin/#inbox"))
        assertTrue(server.owns("$origin/?reload=1"))
        for (value in listOf("https://other.tail123.ts.net:10443/", "https://$host:10444/",
            "$origin/api/push", "https://a@$host:10443/", "javascript:alert(1)")) {
            assertFalse(value, server.owns(value))
        }
    }
}
