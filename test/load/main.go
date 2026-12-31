// Load puts synthetic people into calls on an Artery on this machine, and says what it costs and what arrives.
//
// Every packet of voice holds who sent it and when, so that what's counted is what the right people really got. The people
// are on Pion, which shares no code with Artery.
package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

var (
	address = flag.String("url", "ws://127.0.0.1:7880/v1/join", "where to join")
	secret  = flag.String("secret", "", "the app's secret")
	metrics = flag.String("metrics", "", "where the server's counts are")
	pid     = flag.Int("pid", 0, "the server's process, to measure")
	people  = flag.Int("people", 5, "how many are in each call")
	steps   = flag.String("calls", "1,2,4", "how many calls at each step")
	seconds = flag.Int("seconds", 8, "how long each step lasts")
	churn   = flag.Duration("churn", 0, "instead of steps, have people come and go for this long")
	pause   = flag.Duration("pause", 150*time.Millisecond, "how long between one coming or going and the next")
	hostile = flag.Bool("insider", false, "instead of steps, have one of five people send nonsense")
	size    = flag.Int("bytes", 100, "how large each packet of voice is")
)

var start = time.Now()

type tally struct {
	sent, got, wrong, late, extra atomic.Int64
	mu                            sync.Mutex
	delays                        []float64
	measuring                     atomic.Bool
}

type seenTrack struct {
	ID string `json:"id"`
}
type person struct {
	Device string      `json:"device"`
	ID     string      `json:"id"`
	Tracks []seenTrack `json:"tracks"`
}
type message struct {
	Type   string            `json:"type"`
	Code   string            `json:"code"`
	SDP    string            `json:"sdp"`
	ID     int               `json:"id"`
	Device string            `json:"device"`
	Track  json.RawMessage   `json:"track"`
	Person person            `json:"person"`
	People []person          `json:"people"`
	Tracks map[string]string `json:"tracks"`
}

// Somebody is one synthetic person. Their number goes into every packet they send.
type somebody struct {
	number  uint32
	call    string
	socket  *websocket.Conn
	peer    *webrtc.PeerConnection
	voice   *webrtc.TrackLocalStaticRTP
	sender  *webrtc.RTPTransceiver
	tally   *tally
	ctx     context.Context
	stop    context.CancelFunc
	mu      sync.Mutex
	wanted  []string
	seats   []*webrtc.RTPTransceiver
	offers  int
	answers chan message
	changed chan struct{}
	ready   chan struct{}
	once    sync.Once
}

func pass(call, sub string) string {
	now := time.Now().Unix()
	claims, _ := json.Marshal(map[string]any{"iss": "demo", "call": call, "sub": sub, "iat": now, "exp": now + 300})
	b64 := base64.RawURLEncoding
	body := b64.EncodeToString([]byte(`{"alg":"HS256"}`)) + "." + b64.EncodeToString(claims)
	mac := hmac.New(sha256.New, []byte(*secret))
	mac.Write([]byte(body))
	return body + "." + b64.EncodeToString(mac.Sum(nil))
}

func (s *somebody) say(v any) error {
	text, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return s.socket.Write(s.ctx, websocket.MessageText, text)
}

func join(ctx context.Context, call string, number uint32, t *tally) (*somebody, error) {
	s := &somebody{number: number, call: call, tally: t, answers: make(chan message, 4), changed: make(chan struct{}, 1), ready: make(chan struct{})}
	s.ctx, s.stop = context.WithCancel(ctx)
	var err error
	if s.socket, _, err = websocket.Dial(s.ctx, *address, nil); err != nil {
		return nil, err
	}
	s.socket.SetReadLimit(1 << 20)
	if err = s.say(map[string]string{"type": "join", "pass": pass(call, fmt.Sprint("p", number))}); err != nil {
		return nil, err
	}
	_, text, err := s.socket.Read(s.ctx)
	if err != nil {
		return nil, err
	}
	var m message
	if err = json.Unmarshal(text, &m); err != nil || m.Type != "joined" {
		return nil, errors.New(string(text))
	}
	for _, p := range m.People {
		for _, track := range p.Tracks {
			s.wanted = append(s.wanted, track.ID)
		}
	}
	engine := webrtc.SettingEngine{}
	engine.SetIncludeLoopbackCandidate(true)
	if s.peer, err = webrtc.NewAPI(webrtc.WithSettingEngine(engine), withOpus()).NewPeerConnection(webrtc.Configuration{BundlePolicy: webrtc.BundlePolicyMaxBundle}); err != nil {
		return nil, err
	}
	s.peer.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateConnected {
			s.once.Do(func() { close(s.ready) })
		}
	})
	s.peer.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) { go s.listen(track) })
	if s.voice, err = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "voice", "voice"); err != nil {
		return nil, err
	}
	if s.sender, err = s.peer.AddTransceiverFromTrack(s.voice, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly}); err != nil {
		return nil, err
	}
	go s.read()
	if err = s.exchange(); err != nil {
		return nil, err
	}
	go s.follow()
	go s.speak()
	return s, nil
}

func (s *somebody) read() {
	for {
		_, text, err := s.socket.Read(s.ctx)
		if err != nil {
			return
		}
		var m message
		if json.Unmarshal(text, &m) != nil {
			continue
		}
		switch m.Type {
		case "answer":
			s.answers <- m
		case "error":
			fmt.Println("an error:", string(text))
		case "track":
			var track seenTrack
			_ = json.Unmarshal(m.Track, &track)
			s.change(func() { s.wanted = append(s.wanted, track.ID) })
		case "untrack":
			var id string
			_ = json.Unmarshal(m.Track, &id)
			s.change(func() { s.wanted = slices.DeleteFunc(s.wanted, func(it string) bool { return it == id }) })
		}
	}
}

func (s *somebody) change(how func()) {
	s.mu.Lock()
	how()
	s.mu.Unlock()
	select {
	case s.changed <- struct{}{}:
	default:
	}
}

// follow makes the connection follow what there is to hear.
func (s *somebody) follow() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.changed:
			time.Sleep(100 * time.Millisecond)
			if err := s.exchange(); err != nil && s.ctx.Err() == nil {
				fmt.Println("an exchange failed:", err)
			}
		}
	}
}

func (s *somebody) exchange() error {
	s.mu.Lock()
	wanted := slices.Clone(s.wanted)
	s.mu.Unlock()
	for len(s.seats) < len(wanted) {
		seat, err := s.peer.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly})
		if err != nil {
			return err
		}
		s.seats = append(s.seats, seat)
	}
	offer, err := s.peer.CreateOffer(nil)
	if err != nil {
		return err
	}
	if err = s.peer.SetLocalDescription(offer); err != nil {
		return err
	}
	s.offers++
	wants := []map[string]string{}
	for i, seat := range s.seats {
		track := ""
		if i < len(wanted) {
			track = wanted[i]
		}
		wants = append(wants, map[string]string{"mid": seat.Mid(), "track": track})
	}
	if err = s.say(map[string]any{"type": "offer", "id": s.offers, "sdp": s.peer.LocalDescription().SDP, "sends": []any{map[string]any{"mid": s.sender.Mid(), "track": "voice", "muted": false}}, "wants": wants}); err != nil {
		return err
	}
	select {
	case m := <-s.answers:
		return s.peer.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: m.SDP})
	case <-s.ctx.Done():
		return s.ctx.Err()
	case <-time.After(10 * time.Second):
		return errors.New("no answer")
	}
}

func (s *somebody) speak() {
	select {
	case <-s.ready:
	case <-s.ctx.Done():
		return
	}
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	for n := uint32(0); ; n++ {
		select {
		case <-s.ctx.Done():
			return
		case <-tick.C:
		}
		payload := make([]byte, *size)
		binary.BigEndian.PutUint32(payload, s.number)
		binary.BigEndian.PutUint64(payload[4:], uint64(time.Since(start)))
		if s.tally.measuring.Load() {
			payload[12] = 1
			s.tally.sent.Add(1)
		}
		_ = s.voice.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: uint16(n), Timestamp: n * 960}, Payload: payload})
	}
}

func (s *somebody) listen(track *webrtc.TrackRemote) {
	for {
		packet, _, err := track.ReadRTP()
		if err != nil {
			return
		}
		if len(packet.Payload) != *size || packet.Payload[12] != 1 {
			continue
		}
		from := binary.BigEndian.Uint32(packet.Payload)
		if from == s.number || from/1000 != s.number/1000 {
			s.tally.wrong.Add(1)
			continue
		}
		s.tally.got.Add(1)
		if rand.IntN(20) == 0 {
			delay := float64(uint64(time.Since(start))-binary.BigEndian.Uint64(packet.Payload[4:])) / 1e6
			s.tally.mu.Lock()
			s.tally.delays = append(s.tally.delays, delay)
			s.tally.mu.Unlock()
		}
	}
}

func (s *somebody) leave() {
	_ = s.socket.Close(websocket.StatusNormalClosure, "")
	s.stop()
	_ = s.peer.Close()
}

func withOpus() func(*webrtc.API) {
	engine := &webrtc.MediaEngine{}
	_ = engine.RegisterDefaultCodecs()
	return webrtc.WithMediaEngine(engine)
}

// usage is the server's processor time so far, its memory in MB and its descriptors.
func usage() (float64, float64, int) {
	out, _ := exec.Command("ps", "-o", "time=,rss=", "-p", strconv.Itoa(*pid)).Output()
	fields := strings.Fields(string(out))
	if len(fields) < 2 {
		return 0, 0, 0
	}
	total := 0.0
	for _, part := range strings.Split(fields[0], ":") {
		n, _ := strconv.ParseFloat(part, 64)
		total = total*60 + n
	}
	rss, _ := strconv.ParseFloat(fields[1], 64)
	files, _ := exec.Command("sh", "-c", fmt.Sprintf("lsof -p %d 2>/dev/null | wc -l", *pid)).Output()
	n, _ := strconv.Atoi(strings.TrimSpace(string(files)))
	return total, rss / 1024, n
}

// busy is how much of its time the server says it works, in hundredths.
func busy() float64 {
	answer, err := http.Get(*metrics)
	if err != nil {
		return 0
	}
	defer answer.Body.Close()
	text, _ := io.ReadAll(answer.Body)
	for _, line := range strings.Split(string(text), "\n") {
		if value, ok := strings.CutPrefix(line, "artery_busy_thousandths "); ok {
			n, _ := strconv.ParseFloat(value, 64)
			return n / 10
		}
	}
	return 0
}

func at(sorted []float64, share float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	return sorted[int(share*float64(len(sorted)-1))]
}

// streams is how many go out when this many people fill calls one after another.
func streams(all int) int {
	last := all % *people
	return (all-last)*(*people-1) + last*(last-1)
}

func ramp(ctx context.Context) {
	fmt.Println("| Calls | People | Streams out | CPU, of one core | CPU a person | Busy | Memory | Arrived | Delay, half | Delay, 99% |")
	fmt.Println("|---|---|---|---|---|---|---|---|---|---|")
	t := &tally{}
	var all []*somebody
	isFull := false
	for _, text := range strings.Split(*steps, ",") {
		calls, _ := strconv.Atoi(text)
		for call := len(all) / *people; call < calls && !isFull; call++ {
			for n := range *people {
				s, err := join(ctx, fmt.Sprint("load-", call), uint32(call*1000+n), t)
				if err != nil && strings.Contains(err.Error(), `"busy"`) {
					fmt.Printf("turned away: number %d\n", len(all)+1)
					isFull = true
					break
				}
				if err != nil {
					fmt.Println("somebody couldn't join:", err)
					return
				}
				all = append(all, s)
			}
		}
		for _, s := range all {
			select {
			case <-s.ready:
			case <-time.After(20 * time.Second):
				fmt.Println("somebody never connected")
				return
			}
		}
		time.Sleep(2 * time.Second)
		t.sent.Store(0)
		t.got.Store(0)
		t.delays = nil
		before, _, _ := usage()
		began := time.Now()
		t.measuring.Store(true)
		time.Sleep(time.Duration(*seconds) * time.Second)
		t.measuring.Store(false)
		after, memory, _ := usage()
		share := busy()
		passed := time.Since(began).Seconds()
		time.Sleep(500 * time.Millisecond)
		t.mu.Lock()
		slices.Sort(t.delays)
		arrived := 100 * float64(t.got.Load()) / float64(t.sent.Load()*int64(*people-1)) * float64(len(all)) * float64(*people-1) / float64(streams(len(all)))
		cpu := 100 * (after - before) / passed
		fmt.Printf("| %d | %d | %d | %.0f%% | %.2f%% | %.0f%% | %.0f MB | %.2f%% | %.1f ms | %.1f ms |\n", calls, len(all), streams(len(all)), cpu, cpu/float64(len(all)), share, memory, arrived, at(t.delays, 0.5), at(t.delays, 0.99))
		t.mu.Unlock()
		if t.wrong.Load() > 0 {
			fmt.Println("packets that came to the wrong people:", t.wrong.Load())
		}
		if arrived < 90 {
			fmt.Println("that's where it breaks, and nobody was turned away before")
			defer os.Exit(1)
			break
		}
		if isFull {
			break
		}
	}
	for _, s := range all {
		s.leave()
	}
	time.Sleep(time.Second)
	_, memory, files := usage()
	fmt.Printf("after everyone left: %.0f MB, %d descriptors\n", memory, files)
}

// soak has people come and go, and says every so often what the server holds.
func soak(ctx context.Context) {
	const calls = 4
	t := &tally{}
	t.measuring.Store(true)
	here := make([]map[uint32]*somebody, calls)
	for i := range here {
		here[i] = map[uint32]*somebody{}
	}
	joined, left, failed := 0, 0, 0
	end := time.Now().Add(*churn)
	next := time.Now()
	number := uint32(0)
	fmt.Println("| Minute | People | Joined so far | Memory | Descriptors | CPU, of one core |\n|---|---|---|---|---|---|")
	last, _, _ := usage()
	for time.Now().Before(end) {
		if !time.Now().Before(next) {
			next = next.Add(30 * time.Second)
			cpu, memory, files := usage()
			count := 0
			for _, call := range here {
				count += len(call)
			}
			fmt.Printf("| %.1f | %d | %d | %.1f MB | %d | %.0f%% |\n", (*churn - time.Until(end)).Minutes(), count, joined, memory, files, 100*(cpu-last)/30)
			last = cpu
		}
		i := rand.IntN(calls)
		if len(here[i]) < 2 || (len(here[i]) < 8 && rand.IntN(2) == 0) {
			number = (number + 1) % 1000
			if here[i][number] == nil {
				s, err := join(ctx, fmt.Sprint("soak-", i), uint32(i)*1000+number, t)
				if err != nil {
					failed++
					fmt.Println("somebody couldn't join:", err)
				} else {
					here[i][number] = s
					joined++
				}
			}
		} else {
			for n, s := range here[i] {
				if rand.IntN(3) == 0 {
					// Some vanish without a word.
					s.stop()
					_ = s.peer.Close()
				} else {
					s.leave()
				}
				delete(here[i], n)
				left++
				break
			}
		}
		time.Sleep(*pause)
	}
	for _, call := range here {
		for _, s := range call {
			s.leave()
		}
	}
	time.Sleep(18 * time.Second)
	_, memory, files := usage()
	fmt.Printf("%d joined, %d failed; %d packets heard, %d by the wrong people\nafter everyone left: %.1f MB, %d descriptors\n", joined, failed, t.got.Load(), t.wrong.Load(), memory, files)
	if failed > 0 || t.wrong.Load() > 0 {
		os.Exit(1)
	}
}

func main() {
	flag.Parse()
	if *hostile {
		if err := insider(context.Background()); err != nil {
			fmt.Println("failed:", err)
			os.Exit(1)
		}
	} else if *churn > 0 {
		soak(context.Background())
	} else {
		ramp(context.Background())
	}
}
