package main

import (
	"encoding/json"
	"io"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"syscall"
	"testing"
	"time"
)

func pressed(codes ...int) keys {
	var k keys
	for _, code := range codes {
		k[code/8] |= 1 << (code % 8)
	}
	return k
}

func checkButtons(t *testing.T, p pad, want ...int) {
	t.Helper()
	var got []int
	for i, b := range p.Buttons {
		if b {
			got = append(got, i)
		}
	}
	if !slices.Equal(got, want) {
		t.Fatalf("buttons %v, want %v", got, want)
	}
}

func TestButtonsAndHats(t *testing.T) {
	p := device{}.decode(pressed(0x130, 0x134, 0x13b, 0x13c, 0x220), axes{0x10: {value: 1}})
	checkButtons(t, p, 0, 3, 9, 12, 15, 16)
	checkButtons(t, device{}.decode(pressed(0x136, 0x137, 0x13d, 0x13e), axes{0x11: {value: 1}, 0x10: {value: -1}}), 4, 5, 10, 11, 13, 14)
}

func TestSonyPositions(t *testing.T) {
	for i, code := range []int{0x134, 0x133} {
		checkButtons(t, device{vendor: 0x054c}.decode(pressed(code), axes{}), 2+i)
		checkButtons(t, device{}.decode(pressed(code), axes{}), 3-i)
	}
}

func TestAnalogTriggers(t *testing.T) {
	for _, bounds := range [][2]int32{{0, 255}, {-32768, 32767}} {
		lo, hi := bounds[0], bounds[1]
		for i, code := range []int{2, 5} {
			rest := absInfo{value: lo, minimum: lo, maximum: hi}
			a := axes{2: rest, 5: rest}
			a[code].value = hi
			p := device{}.decode(keys{}, a)
			checkButtons(t, p, 6+i)
			if p.Triggers[i] != 1 || p.Triggers[1-i] != 0 {
				t.Fatal(p)
			}
		}
	}
}

func TestDigitalTriggers(t *testing.T) {
	p := device{}.decode(pressed(0x138, 0x139, 0x13a), axes{})
	checkButtons(t, p, 6, 7, 8)
	if p.Triggers != [2]float64{1, 1} {
		t.Fatal(p)
	}
}

func TestSticksAndPartialTriggers(t *testing.T) {
	p := device{}.decode(keys{}, axes{
		0: {value: 32768, maximum: 65535}, 1: {value: 99999, maximum: 65535},
		2: {value: 25, maximum: 100}, 3: {value: -5, minimum: -10, maximum: 10},
		4: {value: -32768, minimum: -32768, maximum: 32767}, 5: {value: 50, maximum: 100},
	})
	checkButtons(t, p)
	if math.Abs(p.Axes[0]) > 0.0001 || p.Axes[1] != 1 || p.Axes[2] != -0.5 || p.Axes[3] != -1 || p.Triggers != [2]float64{0.25, 0.5} {
		t.Fatal(p)
	}
	p = device{}.decode(keys{}, axes{0: {value: 3, minimum: 2, maximum: 2}})
	if p.Axes != [4]float64{} || p.Triggers != [2]float64{} {
		t.Fatal(p)
	}
}

const gamepadBits = "1000000000000 0 0 0 0\n"

func TestCapabilities(t *testing.T) {
	for _, bits := range []string{gamepadBits, "ff " + gamepadBits, "0 0 1", "1000000000000 0 0 0", "bad!", ""} {
		got, err := hasGamepad(bits)
		if got != (bits == gamepadBits || bits == "ff "+gamepadBits) || (err != nil) != (bits == "bad!" || bits == "") {
			t.Errorf("%q: %v %v", bits, got, err)
		}
	}
}

func fixture(t *testing.T) *reader {
	r := &reader{sysfs: t.TempDir(), dev: t.TempDir()}
	t.Cleanup(r.close)
	return r
}

func addNode(t *testing.T, r *reader, node, bits string, accessible bool) {
	t.Helper()
	for key, value := range map[string]string{"capabilities/key": bits, "id/vendor": "054c\n", "name": "fixture\n"} {
		path := filepath.Join(r.sysfs, node, "device", key)
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if accessible {
		if err := os.WriteFile(filepath.Join(r.dev, node), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func sample(d device) (pad, error) { return d.decode(pressed(0x134), axes{}), nil }

func TestScanHotplug(t *testing.T) {
	r := fixture(t)
	addNode(t, r, "event0", "40000000", false)
	addNode(t, r, "event1", gamepadBits, true)
	addNode(t, r, "event1x", gamepadBits, false)
	r.scan()
	first := r.snapshot(sample)
	if !first.Available || len(first.Pads) != 1 || first.Pads[0].Name != "fixture" {
		t.Fatal(first)
	}
	checkButtons(t, first.Pads[0], 2)
	fd := r.devices[0].file
	r.scan()
	if r.devices[0].file != fd {
		t.Fatal("reopened live device")
	}
	if err := os.Rename(filepath.Join(r.sysfs, "event1"), filepath.Join(r.sysfs, "gone")); err != nil {
		t.Fatal(err)
	}
	r.scan()
	if _, err := fd.Stat(); err == nil || r.snapshot(sample).Available {
		t.Fatal("detached device still active")
	}
	addNode(t, r, "event1", gamepadBits, true)
	r.scan()
	if r.snapshot(sample).Pads[0].Index == first.Pads[0].Index {
		t.Fatal("reused detached index")
	}
}

func TestIncompleteScan(t *testing.T) {
	r := fixture(t)
	addNode(t, r, "event0", gamepadBits, true)
	addNode(t, r, "event1", gamepadBits, false)
	r.scan()
	f := r.snapshot(sample)
	if f.Available || f.Pads == nil || len(f.Pads) != 0 {
		t.Fatal(f)
	}
}

func TestDisconnectInvalidatesWholeFrame(t *testing.T) {
	r := fixture(t)
	addNode(t, r, "event0", gamepadBits, true)
	addNode(t, r, "event1", gamepadBits, true)
	r.scan()
	f := r.snapshot(func(d device) (pad, error) {
		if d.index == 0 {
			return pad{}, syscall.ENODEV
		}
		return sample(d)
	})
	if f.Available || len(f.Pads) != 0 || r.snapshot(sample).Available {
		t.Fatal(f)
	}
	r.scan()
	if f := r.snapshot(sample); !f.Available || f.Pads[0].Index != 1 || f.Pads[1].Index != 2 {
		t.Fatal(f)
	}
}

func TestHeartbeatAndParentEOF(t *testing.T) {
	r := fixture(t)
	in, parent := io.Pipe()
	output, out := io.Pipe()
	defer parent.Close()
	defer output.Close()
	done := make(chan struct{})
	go func() { run(r, in, out); out.Close(); close(done) }()
	frames := make(chan string, 2)
	go func() {
		dec := json.NewDecoder(output)
		for range 2 {
			var raw json.RawMessage
			if dec.Decode(&raw) != nil {
				return
			}
			frames <- string(raw)
		}
	}()
	for range 2 {
		select {
		case got := <-frames:
			if got != `{"available":false,"pads":[]}` {
				t.Fatal(got)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("missing frame")
		}
	}
	parent.Close()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("still running after EOF")
	}
}

func TestSteamPlayerDevices(t *testing.T) {
	t.Setenv("SDL_GAMECONTROLLER_IGNORE_DEVICES", "0x045e/0x028e,0x054C/0x0CE6")
	r := fixture(t)
	for i, ids := range [][2]string{{"054c", "0ce6"}, {"054c", "09cc"}, {"28de", "11ff"}, {"28de", "11ff"}} {
		node := "event" + strconv.Itoa(i)
		addNode(t, r, node, gamepadBits, true)
		for j, field := range []string{"vendor", "product"} {
			if err := os.WriteFile(filepath.Join(r.sysfs, node, "device/id", field), []byte(ids[j]), 0600); err != nil {
				t.Fatal(err)
			}
		}
		r.scan()
		got := r.snapshot(sample)
		if len(got.Pads) != i+1 || got.Pads[0].PlayerHidden != (i >= 2) {
			t.Fatal(got)
		}
		for _, p := range got.Pads[1:] {
			if p.PlayerHidden {
				t.Fatal(p)
			}
		}
	}
	for _, node := range []string{"event2", "event3"} {
		if err := os.Rename(filepath.Join(r.sysfs, node), filepath.Join(r.sysfs, "gone-"+node)); err != nil {
			t.Fatal(err)
		}
	}
	r.scan()
	if r.snapshot(sample).Pads[0].PlayerHidden {
		t.Fatal("physical pad still hidden without Steam devices")
	}
}
