package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestDownloadModelResumesPartialFile(t *testing.T) {
	contents := []byte("verified model data that has already been partly downloaded")
	digest := sha256.Sum256(contents)
	var requestedRange string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set("Content-Length", fmt.Sprint(len(contents)))
		if request.Method == http.MethodHead {
			return
		}
		requestedRange = request.Header.Get("Range")
		offset := 0
		if _, err := fmt.Sscanf(requestedRange, "bytes=%d-", &offset); err == nil {
			writer.Header().Set("Content-Length", fmt.Sprint(len(contents)-offset))
			writer.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", offset, len(contents)-1, len(contents)))
			writer.WriteHeader(http.StatusPartialContent)
		} else {
			writer.WriteHeader(http.StatusOK)
		}
		_, _ = writer.Write(contents[offset:])
	}))
	defer server.Close()

	destination := filepath.Join(t.TempDir(), "Laya-GGUF", "Laya-Q8_0.gguf")
	if err := os.MkdirAll(filepath.Dir(destination), 0700); err != nil {
		t.Fatal(err)
	}
	partial := contents[:17]
	legacyPartial := filepath.Join(filepath.Dir(destination), ".gguf-123.tmp")
	if err := os.WriteFile(legacyPartial, partial, 0600); err != nil {
		t.Fatal(err)
	}

	if err := downloadModelResumable(t.Context(), server.URL, destination, hex.EncodeToString(digest[:]), server.Client()); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(destination)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(contents) {
		t.Fatalf("downloaded model %q, want %q", got, contents)
	}
	if requestedRange != "bytes=17-" {
		t.Fatalf("requested range %q, want bytes=17-", requestedRange)
	}
	if _, err := os.Stat(destination + ".part"); !os.IsNotExist(err) {
		t.Fatalf("partial file remains: %v", err)
	}
	if _, err := os.Stat(legacyPartial); !os.IsNotExist(err) {
		t.Fatalf("legacy partial file remains: %v", err)
	}
}
