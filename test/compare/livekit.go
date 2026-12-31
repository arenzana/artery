package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

var lkTracks sync.Map

func enter(ctx context.Context, call string, number uint32, t *tally) (*somebody, error) {
	if os.Getenv("KIND") != "livekit" {
		return join(ctx, call, number, t)
	}
	s := &somebody{number: number, call: call, tally: t, ready: make(chan struct{})}
	s.ctx, s.stop = context.WithCancel(ctx)
	cb := lksdk.NewRoomCallback()
	cb.OnTrackSubscribed = func(track *webrtc.TrackRemote, _ *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
		go s.listen(track)
	}
	room, err := lksdk.ConnectToRoom(*address, lksdk.ConnectInfo{APIKey: "demo", APISecret: *secret, RoomName: call, ParticipantIdentity: fmt.Sprint("p", number)}, cb)
	if err != nil {
		return nil, err
	}
	s.room = room
	track, err := lksdk.NewLocalTrack(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2})
	if err != nil {
		return nil, err
	}
	lkTracks.Store(s, track)
	if _, err = room.LocalParticipant.PublishTrack(track, &lksdk.TrackPublicationOptions{Name: "voice", Source: livekit.TrackSource_MICROPHONE}); err != nil {
		return nil, err
	}
	close(s.ready)
	go s.speak()
	return s, nil
}

func (s *somebody) write(p *rtp.Packet) error {
	if s.room != nil {
		track, _ := lkTracks.Load(s)
		return track.(*lksdk.LocalTrack).WriteRTP(p, nil)
	}
	return s.voice.WriteRTP(p)
}

// usage asks Docker for the container's processor time in seconds and memory in MB, without the files it has read.
func usage() (float64, float64, int) {
	client := http.Client{Transport: &http.Transport{DisableKeepAlives: true, DialContext: func(context.Context, string, string) (net.Conn, error) {
		return net.Dial("unix", "/var/run/docker.sock")
	}}, Timeout: 5 * time.Second}
	answer, err := client.Get("http://d/containers/" + os.Getenv("TARGET") + "/stats?stream=false&one-shot=true")
	if err != nil {
		return 0, 0, 0
	}
	defer answer.Body.Close()
	var v struct {
		CPU struct {
			Usage struct {
				Total float64 `json:"total_usage"`
			} `json:"cpu_usage"`
		} `json:"cpu_stats"`
		Memory struct {
			Usage float64            `json:"usage"`
			Stats map[string]float64 `json:"stats"`
		} `json:"memory_stats"`
	}
	_ = json.NewDecoder(answer.Body).Decode(&v)
	return v.CPU.Usage.Total / 1e9, (v.Memory.Usage - v.Memory.Stats["inactive_file"]) / 1e6, 0
}
