# dtls: `Config.retransmission_interval` has no effect

Seen at commit `3b036b3`, with Blood 0.0.28.

`dtls/config.blood` says that `retransmission_interval` is the initial handshake retransmission interval. Nothing reads it, so
OpenSSL's own timer decides: 1 second first, then twice as long each time.

**What it does to people:** on a network that loses 20% of its packets, some of our calls took 7 to 10 seconds to connect. When we
sent the last flight again ourselves after 50, 150, 350, 750, 1150 and 1550 ms, the longest of 60 tries took 0.58 seconds.

**To see it**, add this to `dtls/transport_tests.blood`. It fails:

```blood
test "the first retransmission comes after the interval that was asked for" {
    provide { blood_crypto.Native } {
        let cert = blood_crypto.ecdsa_self_signed(1)?
        let cfg = config(cert, [.AeadAes128Gcm])?
        defer blood_crypto.DtlsConfig.free(move cfg)
        let options = Config { cipher_suites: prefer_chacha20_cipher_suites(), retransmission_interval: 100_000_000, flight_interval: 50_000_000, insecure_skip_verify: false, replay_protection_window: 128 }
        let client = Transport.new_with_config(cfg, options, .Client, [Fingerprint.of_certificate(cert.certificate_pem)?], MTU)?
        defer Transport.free(move client)
        client.start()
        let due = client.next_deadline(0) ?? 0
        assert due <= 100_000_000
    }
}
```

**A way to fix it:** OpenSSL has `DTLS_set_timer_cb`, which blood-crypto would have to wrap. If that isn't wanted, saying in the comment
that the field does nothing would already help.
