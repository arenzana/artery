# peer: `set_remote_description` takes an offer with fewer sections than before

Seen at commit `3b036b3`, with Blood 0.0.28.

Once a session is agreed, a later offer has to keep every `m=` section, in the same order (RFC 8829, section 5.2.2, and RFC
3264, section 8). `Connection.set_remote_description` takes one that leaves sections out, and even one with none. The two sides then
count sections differently. We don't know of a way to misuse it, but it comes from the
other side, so it shouldn't get this far.

**To see it**, put this in `peer/negotiate_tests.blood`. It fails at the last line:

```blood
test "an offer can't have fewer sections than before" {
    provide { blood_crypto.Native } {
        with_sides<rtcerr.Error>(Config {}, Config {}) { mut a, mut b, mut now =>
            let _ = a.c.create_data_channel(datachannel.Options { label: "chat" }, .None, now)?
            let _ = a.c.add_track(voice(), random(mut a, TRACK_RANDOM_BYTES))?
            negotiate(mut a, mut b, OfferOptions {}, now)?
            run(mut a, mut b, mut now, now + SECOND)
            let whole = a.c.create_offer(OfferOptions {}, random(mut a, ice.RANDOM_BYTES))?
            let kept: Vec<str> = []
            let sections: u64 = 0
            for line in whole.sdp.lines() {
                if line.starts_with("m=") { sections += 1 }
                if sections < 2 { kept.push(line.trim_end().clone()) }
            }
            assert sections == 2
            kept.push("".clone())
            assert (try b.c.set_remote_description(jsep.SessionDescription { kind: .Offer, sdp: std.text.join(kept, "\r\n") }, now)).is_err()
        }?
    }
}
```

**A way to fix it:** in `check_offer`, compare the number of sections with the present remote description's, and check that each
has the same `mid` as before unless it was rejected.
