// IPQC DNS observer. Authoritative, non-recursive, in-memory only.
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	dns "golang.org/x/net/dns/dnsmessage"
)

const (
	zone         = "d.ipqc.cc."
	nameserver   = "ns-d.ipqc.cc."
	lifetime     = 20 * time.Second
	maxSessions  = 2048
	maxResolvers = 24
)

var probeName = regexp.MustCompile(`^[0-3]-([0-9a-f]{32})\.d\.ipqc\.cc\.$`)
var ticketPattern = regexp.MustCompile(`^[0-9a-f]{48}$`)

type observation struct {
	expires   time.Time
	addresses map[netip.Addr]struct{}
	ready     chan struct{}
}
type observer struct {
	mu       sync.Mutex
	sessions map[string]*observation
	key      string
}

func newObserver(key string) *observer {
	return &observer{sessions: make(map[string]*observation), key: key}
}

// A name visible to recursive resolvers cannot be used to retrieve results.
func label(ticket string) string {
	sum := sha256.Sum256([]byte(ticket))
	return hex.EncodeToString(sum[:16])
}
func (o *observer) sweep(now time.Time) {
	o.mu.Lock()
	defer o.mu.Unlock()
	for id, s := range o.sessions {
		if !now.Before(s.expires) {
			delete(o.sessions, id)
		}
	}
}
func (o *observer) record(id string, ip netip.Addr) {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	s := o.sessions[id]
	if s == nil || !time.Now().Before(s.expires) || len(s.addresses) >= maxResolvers {
		return
	}
	if len(s.addresses) == 0 {
		close(s.ready)
	}
	s.addresses[ip] = struct{}{}
}
func (o *observer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Robots-Tag", "noindex")
	if r.Method == http.MethodGet && r.URL.Path == "/health" {
		w.WriteHeader(204)
		return
	}
	if r.Method != http.MethodPost || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+o.key)) != 1 {
		w.WriteHeader(404)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/start":
		var buf [24]byte
		rand.Read(buf[:])
		token := hex.EncodeToString(buf[:])
		id := label(token)
		o.mu.Lock()
		if len(o.sessions) >= maxSessions {
			o.mu.Unlock()
			w.WriteHeader(503)
			return
		}
		o.sessions[id] = &observation{expires: time.Now().Add(lifetime), addresses: make(map[netip.Addr]struct{}), ready: make(chan struct{})}
		o.mu.Unlock()
		json.NewEncoder(w).Encode(map[string]string{"token": token, "label": id})
	case "/result":
		ticket := r.Header.Get("X-Probe-Token")
		if !ticketPattern.MatchString(ticket) {
			w.WriteHeader(400)
			return
		}
		id := label(ticket)
		o.mu.Lock()
		s := o.sessions[id]
		o.mu.Unlock()
		if s == nil || !time.Now().Before(s.expires) {
			w.WriteHeader(404)
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-s.ready:
			select {
			case <-time.After(420 * time.Millisecond):
			case <-r.Context().Done():
				return
			}
		case <-time.After(1800 * time.Millisecond):
		}
		o.mu.Lock()
		if o.sessions[id] != s || !time.Now().Before(s.expires) {
			o.mu.Unlock()
			w.WriteHeader(404)
			return
		}
		delete(o.sessions, id)
		ips := make([]string, 0, len(s.addresses))
		for addr := range s.addresses {
			ips = append(ips, addr.String())
		}
		o.mu.Unlock()
		slices.Sort(ips)
		json.NewEncoder(w).Encode(map[string][]string{"ips": ips})
	default:
		w.WriteHeader(404)
	}
}

func (o *observer) answer(raw []byte, ip netip.Addr) []byte {
	if len(raw) < 12 || binary.BigEndian.Uint16(raw[4:6]) != 1 {
		return nil
	}
	var parser dns.Parser
	hdr, err := parser.Start(raw)
	if err != nil || hdr.Response || hdr.OpCode != 0 {
		return nil
	}
	q, err := parser.Question()
	if err != nil {
		return nil
	}
	name := strings.ToLower(q.Name.String())
	msg := dns.Message{Header: dns.Header{ID: hdr.ID, Response: true, RecursionDesired: hdr.RecursionDesired}, Questions: []dns.Question{q}}
	root := dns.MustNewName(zone)
	ns := dns.MustNewName(nameserver)
	soa := dns.Resource{Header: dns.ResourceHeader{Name: root, Class: dns.ClassINET, TTL: 10}, Body: &dns.SOAResource{NS: ns, MBox: dns.MustNewName("hostmaster.ipqc.cc."), Serial: 2026121301, Refresh: 3600, Retry: 300, Expire: 86400, MinTTL: 0}}
	if q.Class != dns.ClassINET || (name != zone && !strings.HasSuffix(name, "."+zone)) || q.Type == dns.TypeAXFR || q.Type == dns.TypeALL {
		msg.RCode = dns.RCodeRefused
	} else {
		msg.Authoritative = true
		switch {
		case name == zone && q.Type == dns.TypeNS:
			msg.Answers = []dns.Resource{{Header: dns.ResourceHeader{Name: root, Class: dns.ClassINET, TTL: 300}, Body: &dns.NSResource{NS: ns}}}
		case name == zone && q.Type == dns.TypeSOA:
			msg.Answers = []dns.Resource{soa}
		default:
			// NOERROR / NODATA: trigger only DNS. No HTTP connection to a wildcard target.
			if q.Type == dns.TypeA || q.Type == dns.TypeAAAA {
				if match := probeName.FindStringSubmatch(name); match != nil {
					o.record(match[1], ip)
				}
			}
			msg.Authorities = []dns.Resource{soa}
		}
	}
	reply, err := msg.Pack()
	if err != nil || len(reply) > 512 {
		return nil
	}
	return reply
}
func (o *observer) tcp(conn *net.TCPConn) {
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(4 * time.Second))
	var lenbuf [2]byte
	for range 16 {
		if _, err := io.ReadFull(conn, lenbuf[:]); err != nil {
			return
		}
		n := binary.BigEndian.Uint16(lenbuf[:])
		if n < 12 || n > 4096 {
			return
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(conn, buf); err != nil {
			return
		}
		reply := o.answer(buf, conn.RemoteAddr().(*net.TCPAddr).AddrPort().Addr())
		if len(reply) == 0 {
			return
		}
		binary.BigEndian.PutUint16(lenbuf[:], uint16(len(reply)))
		if _, err := conn.Write(append(lenbuf[:], reply...)); err != nil {
			return
		}
	}
}

func main() {
	key := os.Getenv("DNS_OBSERVER_KEY")
	if len(key) < 32 {
		log.Fatal("missing observer configuration")
	}
	o := newObserver(key)
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{Port: 1053})
	if err != nil {
		log.Fatal(err)
	}
	tcp, err := net.ListenTCP("tcp4", &net.TCPAddr{Port: 1053})
	if err != nil {
		log.Fatal(err)
	}
	go func() {
		tick := time.NewTicker(time.Second)
		for now := range tick.C {
			o.sweep(now)
		}
	}()
	go func() {
		var buf [4096]byte
		var second int64
		var count int
		for {
			n, peer, err := udp.ReadFromUDPAddrPort(buf[:])
			if err != nil {
				log.Fatal(err)
			}
			now := time.Now().Unix()
			if now != second {
				second = now
				count = 0
			}
			count++
			if count > 2000 {
				continue
			}
			if reply := o.answer(buf[:n], peer.Addr()); len(reply) > 0 {
				udp.WriteToUDPAddrPort(reply, peer)
			}
		}
	}()
	go func() {
		slots := make(chan struct{}, 64)
		for {
			c, err := tcp.AcceptTCP()
			if err != nil {
				log.Fatal(err)
			}
			select {
			case slots <- struct{}{}:
				go func() { defer func() { <-slots }(); o.tcp(c) }()
			default:
				c.Close()
			}
		}
	}()
	server := http.Server{Addr: ":4101", Handler: o, ReadTimeout: 3 * time.Second, WriteTimeout: 5 * time.Second, IdleTimeout: 20 * time.Second, MaxHeaderBytes: 4096}
	log.Fatal(server.ListenAndServe())
}
