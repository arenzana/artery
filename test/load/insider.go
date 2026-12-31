package main

import (
	"context"
	"fmt"
	"math/rand/v2"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// open is a track that lets any packet at all through to the connection, which encrypts it as it should be.
type open struct {
	webrtc.TrackLocal
	stream  webrtc.TrackLocalWriter
	ssrc    webrtc.SSRC
	payload webrtc.PayloadType
}

func (o *open) Bind(c webrtc.TrackLocalContext) (webrtc.RTPCodecParameters, error) {
	o.stream, o.ssrc = c.WriteStream(), c.SSRC()
	codec, err := o.TrackLocal.Bind(c)
	o.payload = codec.PayloadType
	return codec, err
}

// insider has one of five people send well-encrypted nonsense, repeatably, while the others talk.
func insider(ctx context.Context) error {
	t := &tally{}
	var all []*somebody
	for n := range uint32(4) {
		s, err := join(ctx, "insider", n, t)
		if err != nil {
			return err
		}
		all = append(all, s)
	}
	bad, err := join(ctx, "insider", 900, &tally{})
	if err != nil {
		return err
	}
	for _, s := range append(all, bad) {
		select {
		case <-s.ready:
		case <-time.After(20 * time.Second):
			return fmt.Errorf("somebody never connected")
		}
	}
	it := &open{TrackLocal: bad.voice}
	if err := bad.sender.Sender().ReplaceTrack(it); err != nil {
		return err
	}
	time.Sleep(2 * time.Second)
	t.measuring.Store(true)
	from := rand.New(rand.NewPCG(1, 2))
	bytes := func(most int) []byte {
		b := make([]byte, from.IntN(most+1))
		for i := range b {
			b[i] = byte(from.Uint32())
		}
		return b
	}
	media, control := 0, 0
	for n := range 40_000 {
		if n%20 == 0 {
			time.Sleep(4 * time.Millisecond)
		}
		if from.IntN(2) == 0 {
			body := bytes(300)
			// A header that Pion and SRTP can carry, whose count and length may well be lies.
			head := []byte{0x80 | byte(from.IntN(64)), byte(200 + from.IntN(8)), 0, byte(from.IntN(80))}
			if _, err := bad.peer.SCTP().Transport().WriteRTCP([]rtcp.Packet{ptr(rtcp.RawPacket(append(head, body...)))}); err == nil {
				control++
			}
			continue
		}
		header := &rtp.Header{Version: 2, Marker: from.IntN(2) == 0, PayloadType: uint8(it.payload), SequenceNumber: uint16(from.Uint32()), Timestamp: from.Uint32(), SSRC: uint32(it.ssrc)}
		if from.IntN(4) == 0 {
			header.PayloadType = uint8(from.IntN(128))
		}
		if from.IntN(4) == 0 {
			header.SSRC = from.Uint32()
		}
		for range from.IntN(4) {
			_ = header.SetExtension(uint8(1+from.IntN(14)), append(bytes(15), 1))
		}
		for range from.IntN(3) {
			header.CSRC = append(header.CSRC, from.Uint32())
		}
		body := bytes(1100)
		if len(body) > 13 {
			// The others would take it for a packet that's being measured.
			body[12] = 0
		}
		if _, err := it.stream.WriteRTP(header, body); err == nil {
			media++
		}
	}
	t.measuring.Store(false)
	time.Sleep(500 * time.Millisecond)
	// Those four hear three each.
	arrived := 100 * float64(t.got.Load()) / float64(t.sent.Load()*3)
	fmt.Printf("%d packets of media and %d of control; %.2f%% of the others' voices arrived, %d at the wrong people\n", media, control, arrived, t.wrong.Load())
	for _, s := range append(all, bad) {
		s.leave()
	}
	if media < 10_000 || control < 10_000 {
		return fmt.Errorf("the nonsense wasn't sent")
	}
	if arrived < 99 || t.wrong.Load() > 0 {
		return fmt.Errorf("it disturbed the others")
	}
	return nil
}

func ptr(p rtcp.RawPacket) *rtcp.RawPacket { return &p }
