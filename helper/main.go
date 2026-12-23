// Intelligent label printing – native messaging helper.
//
// Chrome starts this program with the extension origin as the first argument
// and talks to it over stdin/stdout (4-byte little-endian length + JSON).
// Run without arguments (double-click on Windows) or with "install" to
// register it with the browsers; "uninstall" removes it again.
package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"unicode/utf8"
)

const (
	Version  = "2.2.0"
	HostName = "com.intelligent_label_printing.host"
	maxChunk = 600 * 1024 // file bytes per message (helper -> Chrome is limited to 1 MB)

	// Generous limits: far above real label jobs, low enough to stop runaway ones.
	maxMessage = 256 << 20 // bytes in one request
	maxFile    = 200 << 20 // bytes in a PDF read from disk
	maxCopies  = 100
)

// Extension IDs allowed to talk to the helper (one per store that assigns its own).
var allowedOrigins = []string{
	"chrome-extension://fcfpnegfonhlplflgmjapjgkdcpdfkma/",
}

// Media is one paper size a printer offers. Sizes and margins are in mm.
type Media struct {
	Code    string   `json:"code"`
	Name    string   `json:"name"`
	W       float64  `json:"w,omitempty"`
	H       float64  `json:"h,omitempty"`
	Margins *Margins `json:"margins,omitempty"`
	Custom  bool     `json:"custom,omitempty"`
}

type Margins struct {
	L float64 `json:"l"`
	B float64 `json:"b"`
	R float64 `json:"r"`
	T float64 `json:"t"`
}

type Printer struct {
	Name            string  `json:"name"`
	IsDefault       bool    `json:"isDefault"`
	Media           []Media `json:"media"`
	DefaultMedia    string  `json:"defaultMedia"`
	CustomSupported bool    `json:"customSupported"`
	LastUsedMedia   string  `json:"lastUsedMedia"`
}

type PrintOptions struct {
	Copies  int    `json:"copies"`
	Media   string `json:"media"`
	Scaling string `json:"scaling"` // "none" | "fit"
	// ExactPaper: the page width is the paper width (e.g. a roll of continuous
	// tape printing a short label) – don't swap sides or rotate on Windows.
	ExactPaper bool `json:"exactPaper"`
}

type Request struct {
	Cmd     string   `json:"cmd"`
	Printer string   `json:"printer"`
	Title   string   `json:"title"`
	Data    string   `json:"data"`   // PDF (base64) – macOS / Linux
	Images  []string `json:"images"` // PNG pages (base64) – Windows
	Paper   *struct {
		W float64 `json:"w"`
		H float64 `json:"h"`
	} `json:"paper"`
	Options PrintOptions `json:"options"`
	Path    string       `json:"path"`
	Offset  int64        `json:"offset"`
	// Network: the path may be on a network share. The extension sets it only for
	// files the user opened or downloaded, never for links found on a web page.
	Network bool `json:"network"`
}

type Response map[string]any

func fail(format string, a ...any) Response {
	return Response{"ok": false, "error": fmt.Sprintf(format, a...)}
}

func handle(req *Request) Response {
	switch req.Cmd {
	case "ping":
		return Response{"ok": true, "version": Version, "platform": runtime.GOOS, "format": printFormat}
	case "printers":
		printers, err := listPrinters()
		if err != nil {
			return fail("%v", err)
		}
		return Response{"ok": true, "printers": printers}
	case "printerInfo":
		return printerInfo(req)
	case "print":
		return printJob(req)
	case "read":
		return readFile(req)
	}
	return fail("Unknown command: %s", req.Cmd)
}

// isNetworkPath reports UNC paths (//server/share, \\server\share). Opening one on
// Windows connects to that server and may send it the user's credentials.
func isNetworkPath(path string) bool {
	p := strings.ReplaceAll(path, `\`, "/")
	return strings.HasPrefix(p, "//")
}

// isDevicePath reports Windows device paths (\\.\pipe\x, \\?\C:\x, \??\x).
func isDevicePath(path string) bool {
	p := strings.ReplaceAll(path, `\`, "/")
	return strings.HasPrefix(p, "//./") || strings.HasPrefix(p, "//?/") || strings.HasPrefix(p, "/??/")
}

// truncate shortens s to at most n bytes without cutting a character in half,
// and drops control characters (job titles come from file names).
func truncate(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, ""))
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func jobTitle(req *Request) string {
	if t := truncate(req.Title, 100); t != "" {
		return t
	}
	return "Label"
}

func jobCopies(req *Request) int {
	return min(max(req.Options.Copies, 1), maxCopies)
}

func readFile(req *Request) Response {
	path := req.Path
	// "/C:/Users/…" (from a file:// URL) is not a valid Windows path
	if runtime.GOOS == "windows" && len(path) > 3 && path[0] == '/' && path[2] == ':' {
		path = path[1:]
	}
	if strings.HasPrefix(path, "~") {
		home, _ := os.UserHomeDir()
		path = filepath.Join(home, path[1:])
	}
	if !strings.HasSuffix(strings.ToLower(path), ".pdf") {
		return fail("The helper only reads .pdf files.")
	}
	if isDevicePath(path) || (isNetworkPath(path) && !req.Network) {
		return fail("The helper does not open this kind of path: %s", path)
	}
	// look before opening: pipes and devices could block or misbehave
	if st, err := os.Stat(path); err != nil || !st.Mode().IsRegular() {
		return fail("File not found: %s", path)
	}
	f, err := os.Open(path)
	if err != nil {
		return fail("File not found: %s", path)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return fail("File not found: %s", path)
	}
	if st.Size() > maxFile {
		return fail("The file is too large to be a label (%d MB).", st.Size()>>20)
	}
	if req.Offset < 0 || req.Offset > st.Size() {
		return fail("Invalid offset.")
	}
	head := make([]byte, 1024)
	hn, _ := f.ReadAt(head, 0)
	if !bytes.Contains(head[:hn], []byte("%PDF")) {
		return fail("This is not a PDF file: %s", path)
	}
	if _, err := f.Seek(req.Offset, io.SeekStart); err != nil {
		return fail("%v", err)
	}
	buf := make([]byte, maxChunk)
	n, _ := io.ReadFull(f, buf)
	return Response{
		"ok":     true,
		"size":   st.Size(),
		"offset": req.Offset,
		"data":   base64.StdEncoding.EncodeToString(buf[:n]),
		"eof":    req.Offset+int64(n) >= st.Size(),
	}
}

func serve() {
	var length uint32
	if err := binary.Read(os.Stdin, binary.LittleEndian, &length); err != nil {
		return
	}
	if length > maxMessage {
		reply(fail("The request is too large."))
		return
	}
	body := make([]byte, length)
	if _, err := io.ReadFull(os.Stdin, body); err != nil {
		return
	}
	var resp Response
	var req Request
	if err := json.Unmarshal(body, &req); err != nil {
		resp = fail("Invalid request: %v", err)
	} else {
		func() {
			defer func() {
				if r := recover(); r != nil { // always answer so the extension never hangs
					resp = fail("Internal error: %v", r)
				}
			}()
			resp = handle(&req)
		}()
	}
	reply(resp)
}

func reply(resp Response) {
	out, _ := json.Marshal(resp)
	binary.Write(os.Stdout, binary.LittleEndian, uint32(len(out)))
	os.Stdout.Write(out)
}

func usage() {
	fmt.Printf(`Intelligent label printing helper %s

  ilp-host install [--system] [--extension-id ID] [--remove-extension-id ID]
                                register the helper with Chrome, Edge, Brave and Chromium;
                                --extension-id also allows an extension with another ID
                                (e.g. one loaded unpacked); it can be repeated.
                                --remove-extension-id ID takes such an ID off the list again
  ilp-host uninstall [--system] remove the registration
  ilp-host status [--system]    show where the helper is registered
  ilp-host printers             list printers and paper sizes (for testing)
  ilp-host version
`, Version)
}

var reExtensionID = regexp.MustCompile(`^[a-p]{32}$`)

type options struct {
	system bool
	extra  []string // extra allowed origins
	remove []string // origins to take off the list
}

func parseOptions(args []string) (options, error) {
	var o options
	for i := 0; i < len(args); i++ {
		switch a := args[i]; {
		case a == "--system":
			o.system = true
		case (a == "--extension-id" || a == "--remove-extension-id") && i+1 < len(args):
			i++
			id := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(args[i]), "chrome-extension://"), "/")
			if !reExtensionID.MatchString(id) {
				return o, fmt.Errorf("%q is not a valid extension ID (32 letters a-p)", args[i])
			}
			origin := "chrome-extension://" + id + "/"
			if a == "--extension-id" {
				o.extra = append(o.extra, origin)
			} else {
				o.remove = append(o.remove, origin)
			}
		default:
			return o, fmt.Errorf("unknown option %q", a)
		}
	}
	return o, nil
}

func main() {
	args := os.Args[1:]
	// Chrome passes the calling extension's origin (and on Windows --parent-window=…).
	if len(args) > 0 && strings.HasPrefix(args[0], "chrome-extension://") {
		serve()
		return
	}
	cmd := ""
	if len(args) > 0 {
		cmd, args = args[0], args[1:]
	}
	opts, err := parseOptions(args)
	if err != nil {
		report("", err)
		return
	}
	switch cmd {
	case "", "install":
		if cmd == "" && !interactiveDefaultInstall {
			usage()
			return
		}
		report(install(opts))
	case "uninstall":
		report(uninstall(opts.system))
	case "status":
		report(status(opts.system))
	case "printers":
		p, err := listPrinters()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		out, _ := json.MarshalIndent(p, "", "  ")
		fmt.Println(string(out))
	case "version", "--version", "-v":
		fmt.Println(Version)
	default:
		usage()
	}
}
