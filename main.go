package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"

	"tailscale.com/tsnet"
)

//go:embed web/*
var embeddedWeb embed.FS

type Config struct {
	Addr          string
	AudioDir      string
	AllowMissing  bool
	UseTSNet      bool
	TSNetMode     string
	TSNetHostname string
	TSNetStateDir string
	TSNetAuthKey  string
}

type Sound struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	FileName string `json:"fileName"`
	RelPath  string `json:"relPath"`
	Ext      string `json:"ext"`
	MIME     string `json:"mime"`
	Size     int64  `json:"size"`
	ModTime  string `json:"modTime"`
	URL      string `json:"url"`
	Color    string `json:"color"`
}

type Library struct {
	dir          string
	allowMissing bool

	mu     sync.RWMutex
	sounds []Sound
	byID   map[string]Sound
}

var supportedAudio = map[string]string{
	".aac":  "audio/aac",
	".aif":  "audio/aiff",
	".aiff": "audio/aiff",
	".flac": "audio/flac",
	".m4a":  "audio/mp4",
	".mp3":  "audio/mpeg",
	".mp4":  "video/mp4",
	".oga":  "audio/ogg",
	".ogg":  "audio/ogg",
	".opus": "audio/ogg",
	".wav":  "audio/wav",
	".wave": "audio/wav",
	".webm": "audio/webm",
}

var swatches = []string{
	"#7c3aed",
	"#db2777",
	"#e4572e",
	"#d97706",
	"#65a30d",
	"#0891b2",
	"#2563eb",
}

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
	cfg := loadConfig()

	library := &Library{
		dir:          cfg.AudioDir,
		allowMissing: cfg.AllowMissing,
		byID:         make(map[string]Sound),
	}
	if err := library.Scan(); err != nil {
		logger.Error("scan audio directory", "dir", cfg.AudioDir, "err", err)
		os.Exit(1)
	}

	webRoot, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		logger.Error("load embedded web assets", "err", err)
		os.Exit(1)
	}

	handler := routes(library, webRoot, logger)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := serve(ctx, cfg, handler, logger); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("server stopped", "err", err)
		os.Exit(1)
	}
}

func loadConfig() Config {
	audioDirEnv := strings.TrimSpace(os.Getenv("SOUNDBOARD_AUDIO_DIR"))
	audioDir := audioDirEnv
	if audioDir == "" {
		audioDir = "./sounds"
	}

	use := useTSNet()
	mode := tsnetMode()
	addr := strings.TrimSpace(os.Getenv("SOUNDBOARD_ADDR"))
	if addr == "" {
		if use && (mode == "https" || mode == "funnel") {
			addr = ":443"
		} else {
			addr = ":8080"
		}
	}

	return Config{
		Addr:          addr,
		AudioDir:      audioDir,
		AllowMissing:  audioDirEnv == "",
		UseTSNet:      use,
		TSNetMode:     mode,
		TSNetHostname: firstEnv("SOUNDBOARD_TSNET_HOSTNAME", "TSNET_HOSTNAME", "ts-soundboard"),
		TSNetStateDir: getenv("SOUNDBOARD_TSNET_STATE_DIR", "./tsnet-state"),
		TSNetAuthKey:  firstEnv("SOUNDBOARD_TSNET_AUTHKEY", "TS_AUTHKEY", ""),
	}
}

func useTSNet() bool {
	raw := strings.TrimSpace(os.Getenv("SOUNDBOARD_TSNET"))
	if raw != "" {
		enabled, err := strconv.ParseBool(raw)
		if err == nil {
			return enabled
		}
	}
	return os.Getenv("TS_AUTHKEY") != "" ||
		os.Getenv("SOUNDBOARD_TSNET_AUTHKEY") != "" ||
		os.Getenv("TSNET_HOSTNAME") != "" ||
		os.Getenv("SOUNDBOARD_TSNET_HOSTNAME") != ""
}

func tsnetMode() string {
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("SOUNDBOARD_TSNET_MODE")))
	if mode != "" {
		return mode
	}
	if enabledEnv("SOUNDBOARD_TSNET_FUNNEL") {
		return "funnel"
	}
	if enabledEnv("SOUNDBOARD_TSNET_HTTPS") {
		return "https"
	}
	return "http"
}

func enabledEnv(key string) bool {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return false
	}
	enabled, err := strconv.ParseBool(raw)
	return err == nil && enabled
}

func serve(ctx context.Context, cfg Config, handler http.Handler, logger *slog.Logger) error {
	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}

	var listener net.Listener
	if cfg.UseTSNet {
		if err := os.MkdirAll(cfg.TSNetStateDir, 0o700); err != nil {
			return fmt.Errorf("create tsnet state dir: %w", err)
		}
		ts := &tsnet.Server{
			Hostname: cfg.TSNetHostname,
			Dir:      cfg.TSNetStateDir,
			AuthKey:  cfg.TSNetAuthKey,
		}
		defer ts.Close()

		var ln net.Listener
		var err error
		switch cfg.TSNetMode {
		case "http":
			ln, err = ts.Listen("tcp", cfg.Addr)
		case "https":
			ln, err = ts.ListenTLS("tcp", cfg.Addr)
		case "funnel":
			ln, err = ts.ListenFunnel("tcp", cfg.Addr)
		default:
			return fmt.Errorf("unsupported SOUNDBOARD_TSNET_MODE %q; use http, https, or funnel", cfg.TSNetMode)
		}
		if err != nil {
			return fmt.Errorf("listen on tailnet: %w", err)
		}
		listener = ln
		attrs := []any{"hostname", cfg.TSNetHostname, "mode", cfg.TSNetMode, "addr", cfg.Addr}
		if domains := ts.CertDomains(); len(domains) > 0 {
			attrs = append(attrs, "url", "https://"+domains[0])
		}
		logger.Info("serving on tailnet", attrs...)
	} else {
		ln, err := net.Listen("tcp", cfg.Addr)
		if err != nil {
			return fmt.Errorf("listen: %w", err)
		}
		listener = ln
		logger.Info("serving locally", "addr", listener.Addr().String())
	}

	errCh := make(chan error, 1)
	go func() {
		errCh <- server.Serve(listener)
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdownCtx)
	case err := <-errCh:
		return err
	}
}

func routes(library *Library, webRoot fs.FS, logger *slog.Logger) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/sounds", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"audioDir": library.Dir(),
			"sounds":   library.Sounds(),
		})
	})

	mux.HandleFunc("POST /api/reload", func(w http.ResponseWriter, r *http.Request) {
		if err := library.Scan(); err != nil {
			logger.Error("reload audio directory", "err", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"audioDir": library.Dir(),
			"sounds":   library.Sounds(),
		})
	})

	mux.HandleFunc("GET /api/sounds/{id}/audio", func(w http.ResponseWriter, r *http.Request) {
		sound, ok := library.Find(r.PathValue("id"))
		if !ok {
			http.NotFound(w, r)
			return
		}

		w.Header().Set("Content-Type", sound.MIME)
		w.Header().Set("Content-Disposition", fmt.Sprintf("inline; filename=%q", sound.FileName))
		http.ServeFile(w, r, filepath.Join(library.Dir(), sound.RelPath))
	})

	fileServer := http.FileServer(http.FS(webRoot))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			serveIndex(w, r, webRoot)
			return
		}

		name := strings.TrimPrefix(filepath.Clean(r.URL.Path), string(filepath.Separator))
		if _, err := fs.Stat(webRoot, name); err != nil {
			http.NotFound(w, r)
			return
		}

		w.Header().Set("Cache-Control", "no-store")
		fileServer.ServeHTTP(w, r)
	})

	return mux
}

func serveIndex(w http.ResponseWriter, r *http.Request, webRoot fs.FS) {
	w.Header().Set("Cache-Control", "no-store")
	http.ServeFileFS(w, r, webRoot, "index.html")
}

func (l *Library) Dir() string {
	return l.dir
}

func (l *Library) Sounds() []Sound {
	l.mu.RLock()
	defer l.mu.RUnlock()

	sounds := make([]Sound, len(l.sounds))
	copy(sounds, l.sounds)
	return sounds
}

func (l *Library) Find(id string) (Sound, bool) {
	l.mu.RLock()
	defer l.mu.RUnlock()

	sound, ok := l.byID[id]
	return sound, ok
}

func (l *Library) Scan() error {
	absDir, err := filepath.Abs(l.dir)
	if err != nil {
		return fmt.Errorf("resolve audio directory: %w", err)
	}

	info, err := os.Stat(absDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) && l.allowMissing {
			l.replace(absDir, nil)
			return nil
		}
		return fmt.Errorf("stat audio directory %q: %w", absDir, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("audio path %q is not a directory", absDir)
	}

	var sounds []Sound
	err = filepath.WalkDir(absDir, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			if strings.HasPrefix(entry.Name(), ".") && path != absDir {
				return filepath.SkipDir
			}
			return nil
		}

		ext := strings.ToLower(filepath.Ext(entry.Name()))
		defaultMIME, ok := supportedAudio[ext]
		if !ok {
			return nil
		}

		info, err := entry.Info()
		if err != nil {
			return err
		}

		rel, err := filepath.Rel(absDir, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		id := soundID(rel)
		audioType := mime.TypeByExtension(ext)
		if audioType == "" {
			audioType = defaultMIME
		}

		sounds = append(sounds, Sound{
			ID:       id,
			Name:     displayName(entry.Name()),
			FileName: entry.Name(),
			RelPath:  rel,
			Ext:      strings.TrimPrefix(ext, "."),
			MIME:     audioType,
			Size:     info.Size(),
			ModTime:  info.ModTime().UTC().Format(time.RFC3339),
			URL:      "/api/sounds/" + url.PathEscape(id) + "/audio",
			Color:    swatches[int(id[0])%len(swatches)],
		})

		return nil
	})
	if err != nil {
		return fmt.Errorf("walk audio directory: %w", err)
	}

	sort.Slice(sounds, func(i, j int) bool {
		return strings.ToLower(sounds[i].RelPath) < strings.ToLower(sounds[j].RelPath)
	})
	l.replace(absDir, sounds)
	return nil
}

func (l *Library) replace(absDir string, sounds []Sound) {
	byID := make(map[string]Sound, len(sounds))
	for _, sound := range sounds {
		byID[sound.ID] = sound
	}

	l.mu.Lock()
	defer l.mu.Unlock()
	l.dir = absDir
	l.sounds = sounds
	l.byID = byID
}

func soundID(rel string) string {
	sum := sha256.Sum256([]byte(rel))
	return hex.EncodeToString(sum[:8])
}

func displayName(fileName string) string {
	name := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	name = strings.NewReplacer("_", " ", "-", " ").Replace(name)
	words := strings.Fields(name)
	for i, word := range words {
		runes := []rune(word)
		if len(runes) == 0 {
			continue
		}
		runes[0] = unicode.ToUpper(runes[0])
		words[i] = string(runes)
	}
	if len(words) == 0 {
		return fileName
	}
	return strings.Join(words, " ")
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func getenv(key string, fallback string) string {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	return value
}

func firstEnv(keys ...string) string {
	for _, key := range keys[:len(keys)-1] {
		value := strings.TrimSpace(os.Getenv(key))
		if value != "" {
			return value
		}
	}
	return keys[len(keys)-1]
}
