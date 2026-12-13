package main

import (
	"encoding/json"
	dns "golang.org/x/net/dns/dnsmessage"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func ask(t *testing.T, o *observer, name string, kind dns.Type) dns.Message {
	t.Helper()
	q := dns.Message{Header: dns.Header{ID: 44, RecursionDesired: true}, Questions: []dns.Question{{Name: dns.MustNewName(name), Class: dns.ClassINET, Type: kind}}}
	data, err := q.Pack()
	if err != nil {
		t.Fatal(err)
	}
	response := o.answer(data, netip.MustParseAddr("8.8.4.4"))
	var parsed dns.Message
	if err := parsed.Unpack(response); err != nil {
		t.Fatal(err)
	}
	if !parsed.Response || parsed.RecursionAvailable || parsed.ID != 44 {
		t.Fatal("invalid DNS headers")
	}
	return parsed
}
func TestZone(t *testing.T) {
	o := newObserver("test")
	for _, kind := range []dns.Type{dns.TypeNS, dns.TypeSOA} {
		r := ask(t, o, zone, kind)
		if !r.Authoritative || len(r.Answers) != 1 || r.Answers[0].Header.Type != kind {
			t.Fatal(r)
		}
	}
	for _, name := range []string{"others.example.", "bad" + zone} {
		r := ask(t, o, name, dns.TypeA)
		if r.Authoritative || r.RCode != dns.RCodeRefused || len(r.Answers) > 0 {
			t.Fatal(r)
		}
	}
	if ask(t, o, zone, dns.TypeAXFR).RCode != dns.RCodeRefused {
		t.Fatal("zone transfer")
	}
	if o.answer([]byte("bad"), netip.Addr{}) != nil {
		t.Fatal("invalid packet")
	}
}
func TestSessionIsolation(t *testing.T) {
	o := newObserver(strings.Repeat("a", 32))
	call := func(url, key, ticket string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", url, nil)
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("X-Probe-Token", ticket)
		w := httptest.NewRecorder()
		o.ServeHTTP(w, req)
		return w
	}
	if call("/start", "wrong", "").Code != 404 {
		t.Fatal("public session creation")
	}
	start := call("/start", o.key, "")
	var d struct{ Token, Label string }
	if err := json.Unmarshal(start.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	if d.Label != label(d.Token) || len(d.Label) != 32 || len(d.Token) != 48 {
		t.Fatal("bad challenge")
	}
	if call("/result", o.key, d.Label).Code != 400 {
		t.Fatal("label accepted as ticket")
	}
	o.record(d.Label, netip.MustParseAddr("127.0.0.1"))
	ask(t, o, "a-"+d.Label+"."+zone, dns.TypeA)
	if len(o.sessions[d.Label].addresses) > 0 {
		t.Fatal("unexpected resolver")
	}
	for _, kind := range []dns.Type{dns.TypeA, dns.TypeAAAA} {
		r := ask(t, o, "1-"+strings.ToUpper(d.Label)+"."+zone, kind)
		if r.RCode != dns.RCodeSuccess || len(r.Answers) != 0 || len(r.Authorities) != 1 {
			t.Fatal("expected authoritative NODATA")
		}
	}
	if call("/result", "wrong", d.Token).Code != 404 {
		t.Fatal("public lookup")
	}
	result := call("/result", o.key, d.Token)
	if result.Code != 200 || strings.TrimSpace(result.Body.String()) != `{"ips":["8.8.4.4"]}` || call("/result", o.key, d.Token).Code != 404 {
		t.Fatal("not deduplicated or single-use")
	}
	call("/start", o.key, "")
	o.sweep(time.Now().Add(time.Minute))
	if len(o.sessions) != 0 {
		t.Fatal("expired sessions still present")
	}
}
