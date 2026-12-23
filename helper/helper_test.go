package main

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestReadFile(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	good := write("ok.pdf", "%PDF-1.7 hello")
	r := readFile(&Request{Path: good, Offset: 9})
	if r["ok"] != true || r["eof"] != true || r["data"] != base64.StdEncoding.EncodeToString([]byte("hello")) {
		t.Fatalf("good file: %v", r)
	}
	if err := os.Mkdir(filepath.Join(dir, "folder.pdf"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, req := range map[string]*Request{
		"not a pdf":        {Path: write("fake.pdf", "secret text")},
		"other extension":  {Path: write("notes.txt", "%PDF-1.7")},
		"folder":           {Path: filepath.Join(dir, "folder.pdf")},
		"missing":          {Path: filepath.Join(dir, "missing.pdf")},
		"negative offset":  {Path: good, Offset: -1},
		"offset too large": {Path: good, Offset: 1000},
		"network":          {Path: "//attacker.example/share/x.pdf"},
		"network, windows": {Path: `\\attacker.example\share\x.pdf`},
		"device":           {Path: `\\.\pipe\x.pdf`, Network: true},
	} {
		if r := readFile(req); r["ok"] != false {
			t.Errorf("%s: should be refused, got %v", name, r)
		}
	}
}

func TestPathKinds(t *testing.T) {
	for p, want := range map[string][2]bool{ // network, device
		"/Users/x/a.pdf": {false, false}, `C:\x\a.pdf`: {false, false}, "C:/x/a.pdf": {false, false},
		"//srv/s/a.pdf": {true, false}, `\\srv\s\a.pdf`: {true, false}, `/\srv\s\a.pdf`: {true, false},
		`\\?\C:\a.pdf`: {true, true}, `\\.\pipe\a.pdf`: {true, true}, `\??\C:\a.pdf`: {false, true},
	} {
		if got := [2]bool{isNetworkPath(p), isDevicePath(p)}; got != want {
			t.Errorf("%s: got %v, want %v", p, got, want)
		}
	}
}

func TestJobTitleAndCopies(t *testing.T) {
	long := &Request{Title: strings.Repeat("a", 99) + "żółta etykieta.pdf"}
	if got := jobTitle(long); !utf8.ValidString(got) || len(got) > 100 || len(got) < 99 {
		t.Errorf("title %q (%d bytes)", got, len(got))
	}
	if got := jobTitle(&Request{Title: "a\nb\x00c"}); got != "abc" {
		t.Errorf("control characters: %q", got)
	}
	if got := jobTitle(&Request{}); got != "Label" {
		t.Errorf("empty title: %q", got)
	}
	for in, want := range map[int]int{-5: 1, 0: 1, 3: 3, 99999: maxCopies} {
		if got := jobCopies(&Request{Options: PrintOptions{Copies: in}}); got != want {
			t.Errorf("copies %d: got %d, want %d", in, got, want)
		}
	}
}

func TestExtensionIDs(t *testing.T) {
	a, b := strings.Repeat("a", 32), strings.Repeat("b", 32)
	o, err := parseOptions([]string{"--extension-id", a, "--remove-extension-id", b})
	if err != nil || len(o.extra) != 1 || len(o.remove) != 1 {
		t.Fatalf("options: %+v %v", o, err)
	}
	if _, err := parseOptions([]string{"--extension-id", "x"}); err == nil {
		t.Error("an invalid ID should be refused")
	}
	file := filepath.Join(t.TempDir(), "m.json")
	if err := os.WriteFile(file, manifestJSON("/x", append([]string{"chrome-extension://" + b + "/"}, allowedOrigins...)), 0o600); err != nil {
		t.Fatal(err)
	}
	got := strings.Join(mergeOrigins([]string{file}, o.extra, append(o.remove, allowedOrigins...)), " ")
	if strings.Contains(got, b) || !strings.Contains(got, a) || !strings.Contains(got, allowedOrigins[0]) {
		t.Errorf("origins: %s", got)
	}
}
