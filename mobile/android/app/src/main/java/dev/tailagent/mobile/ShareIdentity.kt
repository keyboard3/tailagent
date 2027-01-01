package dev.tailagent.mobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.spec.ECGenParameterSpec
import java.util.Date
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.security.auth.x500.X500Principal

internal class ShareIdentity {
    val fingerprint: String
    val tls: SSLContext = SSLContext.getInstance("TLS")

    init {
        val alias = "tailagent-hotspot"
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!keys.containsAlias(alias)) {
            val config = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                // Conscrypt hashes the TLS transcript before handing it to AndroidKeyStore.
                .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256)
                .setCertificateSubject(X500Principal("CN=TailAgent Mobile"))
                .setCertificateNotAfter(Date(System.currentTimeMillis() + 3650L * 86400000))
                .build()
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
                initialize(config)
                generateKeyPair()
            }
        }
        fingerprint = MessageDigest.getInstance("SHA-256").digest(keys.getCertificate(alias).encoded)
            .joinToString(":") { "%02X".format(it) }
        val factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        factory.init(keys, null)
        tls.init(factory.keyManagers, null, null)
    }
}
