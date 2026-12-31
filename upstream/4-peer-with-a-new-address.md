# ice: a controlled agent stays with an address that its peer has left

Seen at commit `3b036b3`, with Blood 0.0.28.

When a NAT gives a browser another port in the middle of a call, the browser goes on from there, and nominates the pair again in
its checks (libwebrtc does, in Chromium and WebKit). The agent answers those checks and marks the new pair as nominated, but
`receive_request` selects it only if `is_better`, which wants a higher priority. It's the same as the old one's. So the browser
thinks that all's well, while everything we send goes to the old address until its consent ends.

**What it does to people:** in our test, all three browsers heard nothing for 37 seconds. It should be common on mobile networks. The
same happens when a TCP connection (RFC 6544) breaks and is made again.

**To see it**, add this to `ice/agent_tests.blood`. It fails:

```blood
test "a controlled agent follows its peer to a new address" {
    provide { blood_crypto.Native } {
        let n = connected()?
        // The NAT in front of the controlling agent gives it another port.
        let fresh = ip4(1, 1, 1001)
        n.sockets[0].outside = fresh
        // The peer nominates again from there, as libwebrtc does with every check of its selected pair.
        for i in 0..20u64 {
            let check = stun.Message.new(stun.MessageType { method: stun.METHOD_BINDING, class: .Request }, [i.to_u8() + 1; 12])
            check.add_text(stun.ATTR_USERNAME, "user10:user00")?
            check.add(stun.ATTR_PRIORITY, be32(1_853_824_767))?
            check.add(stun.ATTR_ICE_CONTROLLING, be64(1))?
            check.add(stun.ATTR_USE_CANDIDATE, [])?
            check.add_integrity(std.bytes.of_str(login(1, 0).password))?
            n.transmit(0, 1, ip4(1, 2, 2000), check.into_vec())
            n.run(SECOND * (i + 2))?
        }
        assert n.agents[1].route() is .Some(route) && route.to == fresh
    }
}
```

**A way to fix it:** let a controlled agent follow a nominated pair that has succeeded when it has the same priority or the
selected one has been quiet, whichever came last. We do it from outside for now, by adding a local candidate of higher priority for
the new address once the old one has been quiet for 400 ms. That brings it down to 3 seconds. Firefox nominates only once, so there
we ask for an ICE restart.
