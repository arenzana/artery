# media_engine: answers hold header extensions that their section of the offer hasn't

Seen at commit `3b036b3`, with Blood 0.0.28.

`MediaEngine.apply_remote` gathers the extensions of every section by kind, and `parameters` gives them all to each section of
that kind. So with two video sections, of which only the first offers `urn:ietf:params:rtp-hdrext:sdes:rtp-stream-id`, the answer
has it in both. An answer may only have the extensions of its own section of the offer (RFC 8829, section 5.3.1).

**What it does to people:** Firefox offers that extension only where it sends several sizes, and refuses the whole answer:
"Answer has extmap urn:ietf:params:rtp-hdrext:sdes:rtp-stream-id at level 5 that was not present in offer." So a call with
several cameras fails there. Chromium and WebKit let it pass.

**To see it**, put this in `media_engine/media_engine_tests.blood`. It fails:

```blood
test "an answer holds only the extensions of its own section of the offer" {
    let text = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n"
    let section = "m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000\r\na=extmap:4 ${sdp.URI_SDES_MID}\r\n"
    let offer = "$text${section}a=extmap:5 ${sdp.URI_SDES_RTP_STREAM_ID}\r\n$section"
    let engine = MediaEngine.with_defaults()
    engine.apply_remote(sdp.Session.unmarshal(offer)?)?
    // What the second section would be answered with: the engine knows a kind, and no section.
    assert id_in(engine.parameters(.Video, .SendRecv).extensions, sdp.URI_SDES_RTP_STREAM_ID) == 0
}
```

**A way to fix it:** filter by the section's own list when an answer is written. We do that to the finished text for now.
