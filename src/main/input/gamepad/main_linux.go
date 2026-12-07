// Read-only evdev snapshots for the Electron client. No grabs or event injection.
package main

import (
	"cmp"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
	"unsafe"
)

type pad struct {
	PlayerHidden bool       `json:"playerHidden,omitempty"`
	Index        int        `json:"index"`
	Name         string     `json:"name"`
	Buttons      [17]bool   `json:"buttons"`
	Axes         [4]float64 `json:"axes"`
	Triggers     [2]float64 `json:"triggers"`
}

type frame struct {
	Available bool  `json:"available"`
	Pads      []pad `json:"pads"`
}

type device struct {
	node           string
	file           *os.File
	index          int
	name           string
	vendor         uint16
	steam, ignored bool
}

// EVIOCGKEY and EVIOCGABS use the asm-generic read layout on amd64 and arm64.
func query(fd uintptr, number, size uintptr, data unsafe.Pointer) error {
	request := 2<<30 | size<<16 | 'E'<<8 | number
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, fd, request, uintptr(data))
	if errno != 0 {
		return errno
	}
	return nil
}

type absInfo struct {
	value, minimum, maximum, fuzz, flat, resolution int32
}

func (a absInfo) normalized() float64 {
	if a.maximum <= a.minimum {
		return 0
	}
	fraction := (float64(a.value) - float64(a.minimum)) / (float64(a.maximum) - float64(a.minimum))
	return min(1, max(-1, 2*fraction-1))
}

type keys [96]byte
type axes [0x12]absInfo

func (d device) read() (pad, error) {
	var k keys
	var a axes
	if err := query(d.file.Fd(), 0x18, unsafe.Sizeof(k), unsafe.Pointer(&k)); err != nil {
		return pad{}, err
	}
	for _, code := range []uintptr{0, 1, 2, 3, 4, 5, 0x10, 0x11} {
		err := query(d.file.Fd(), 0x40+code, unsafe.Sizeof(a[code]), unsafe.Pointer(&a[code]))
		// EINVAL means an unsupported axis. A disconnect invalidates the whole frame.
		if err != nil && err != syscall.EINVAL {
			return pad{}, err
		}
	}
	return d.decode(k, a), nil
}

func (d device) decode(k keys, a axes) pad {
	p := pad{Index: d.index, Name: d.name}
	// Standard browser order. Sony labels north/west by position, xpad by X/Y.
	for i, code := range [...]int{
		0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b,
		0x13d, 0x13e, 0x220, 0x221, 0x222, 0x223, 0x13c,
	} {
		p.Buttons[i] = k[code/8]&(1<<(code%8)) != 0
	}
	if d.vendor == 0x054c {
		p.Buttons[2], p.Buttons[3] = p.Buttons[3], p.Buttons[2]
	}
	for i, code := range [...]int{0, 1, 3, 4} {
		p.Axes[i] = a[code].normalized()
	}
	for i, code := range [...]int{2, 5} {
		if p.Buttons[6+i] {
			p.Triggers[i] = 1
		} else if a[code].maximum > a[code].minimum {
			p.Triggers[i] = (a[code].normalized() + 1) / 2
			p.Buttons[6+i] = p.Triggers[i] > 0.5
		}
	}
	for i, code := range [...]int{0x11, 0x10} {
		b := 12 + 2*i
		p.Buttons[b] = p.Buttons[b] || a[code].value < 0
		p.Buttons[b+1] = p.Buttons[b+1] || a[code].value > 0
	}
	return p
}

type reader struct {
	sysfs, dev string
	devices    []device
	next       int
	complete   bool
}

var eventNode = regexp.MustCompile(`^event[0-9]+$`)

// sysfs prints the most significant 64-bit word first on both supported kernels.
func hasGamepad(bits string) (bool, error) {
	const button = 0x130
	words := strings.Fields(bits)
	if len(words) == 0 {
		return false, syscall.EINVAL
	}
	found := false
	for i, word := range words {
		value, err := strconv.ParseUint(word, 16, 64)
		if err != nil {
			return false, err
		}
		if len(words)-1-i == button/64 {
			found = value&(1<<(button%64)) != 0
		}
	}
	return found, nil
}

// Steam exports the physical devices it handles as SDL vendor/product pairs.
// Keep them in menu snapshots for controller-specific legends.
func playerDevices(vendor, product uint16, ignored string) (steam, hidden bool) {
	if vendor == 0x28de && product == 0x11ff {
		return true, false
	}
	pair := fmt.Sprintf("0x%04x/0x%04x", vendor, product)
	for _, entry := range strings.Split(ignored, ",") {
		if strings.EqualFold(strings.TrimSpace(entry), pair) {
			return false, true
		}
	}
	return false, false
}

func (r *reader) open(node, base string) (device, error) {
	name, err := os.ReadFile(filepath.Join(base, "name"))
	if err != nil {
		return device{}, err
	}
	vendor, err := os.ReadFile(filepath.Join(base, "id/vendor"))
	if err != nil {
		return device{}, err
	}
	id, err := strconv.ParseUint(strings.TrimSpace(string(vendor)), 16, 16)
	if err != nil {
		return device{}, err
	}
	file, err := os.OpenFile(filepath.Join(r.dev, node), os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return device{}, err
	}
	label := strings.TrimSpace(string(name))
	if len(label) > 200 {
		label = label[:200]
		for !utf8.ValidString(label) {
			label = label[:len(label)-1]
		}
	}
	d := device{node: node, file: file, index: r.next, name: label, vendor: uint16(id)}
	if product, err := os.ReadFile(filepath.Join(base, "id/product")); err == nil {
		if pid, err := strconv.ParseUint(strings.TrimSpace(string(product)), 16, 16); err == nil {
			d.steam, d.ignored = playerDevices(d.vendor, uint16(pid), os.Getenv("SDL_GAMECONTROLLER_IGNORE_DEVICES"))
		}
	}
	r.next++
	return d, nil
}

func (r *reader) scan() {
	entries, err := os.ReadDir(r.sysfs)
	r.complete = err == nil
	old := make(map[string]device)
	for _, d := range r.devices {
		old[d.node] = d
	}
	r.devices = r.devices[:0]
	for _, entry := range entries {
		node := entry.Name()
		if !eventNode.MatchString(node) {
			continue
		}
		base := filepath.Join(r.sysfs, node, "device")
		bits, err := os.ReadFile(filepath.Join(base, "capabilities/key"))
		if err != nil {
			r.complete = false
			continue
		}
		gamepad, err := hasGamepad(string(bits))
		if err != nil {
			r.complete = false
			continue
		}
		if !gamepad {
			continue
		}
		d, ok := old[node]
		if ok {
			delete(old, node)
		} else {
			d, err = r.open(node, base)
			if err != nil {
				r.complete = false
				continue
			}
		}
		r.devices = append(r.devices, d)
	}
	for _, d := range old {
		d.file.Close()
	}
	slices.SortFunc(r.devices, func(a, b device) int { return cmp.Compare(a.index, b.index) })
}

func (r *reader) close() {
	for _, d := range r.devices {
		d.file.Close()
	}
	r.devices = nil
}

func (r *reader) snapshot(read func(device) (pad, error)) frame {
	pads := make([]pad, 0, len(r.devices))
	live := r.devices[:0]
	for _, d := range r.devices {
		p, err := read(d)
		if err != nil {
			d.file.Close()
			r.complete = false
			continue
		}
		live = append(live, d)
		pads = append(pads, p)
	}
	r.devices = live
	if !r.complete || len(pads) == 0 || len(pads) > 32 {
		return frame{Pads: []pad{}}
	}
	// A standalone launch or loss of the virtual devices restores physical input.
	if slices.ContainsFunc(live, func(d device) bool { return d.steam }) {
		for i, d := range live {
			pads[i].PlayerHidden = d.ignored
		}
	}
	return frame{true, pads}
}

func run(r *reader, in io.Reader, out io.Writer) {
	defer r.close()
	done := make(chan struct{})
	go func() { io.Copy(io.Discard, in); close(done) }()
	encoder := json.NewEncoder(out)
	ticker := time.NewTicker(8 * time.Millisecond)
	defer ticker.Stop()
	var scanAt, sendAt time.Time
	var previous frame
	for now := time.Now(); ; {
		if !now.Before(scanAt) {
			r.scan()
			scanAt = now.Add(time.Second)
		}
		current := r.snapshot(device.read)
		if !now.Before(sendAt) || !slices.Equal(current.Pads, previous.Pads) {
			if encoder.Encode(current) != nil {
				return
			}
			previous = current
			sendAt = now.Add(250 * time.Millisecond)
		}
		select {
		case <-done:
			return // Electron owns stdin, including on abnormal exit.
		case now = <-ticker.C:
		}
	}
}

func main() {
	run(&reader{sysfs: "/sys/class/input", dev: "/dev/input"}, os.Stdin, os.Stdout)
}
