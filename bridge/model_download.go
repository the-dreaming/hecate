package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/the-dreaming/go-llama/pkg/llamacpp/store"
	"github.com/the-dreaming/lucien/config"
)

const modelDownloadURL = "https://huggingface.co/ggml-org/Laya-GGUF/resolve/main/Laya-Q8_0.gguf?download=true"

func prepareCachedModel(ctx context.Context, directory string, client *http.Client) error {
	storeClient, err := store.NewClient()
	if err != nil {
		return err
	}
	config := config.DefaultDecisionConfig()
	name, err := storeClient.GetDestPath(config.URI)
	if err != nil {
		return err
	}
	path := filepath.Join(directory, name)
	if checksum, err := fileSHA256(path); err == nil && checksum == config.SHA256 {
		return nil
	}
	return downloadModelResumable(ctx, modelDownloadURL, path, config.SHA256, client)
}

func downloadModelResumable(ctx context.Context, url, destination, expectedSHA256 string, client *http.Client) error {
	if client == nil {
		client = http.DefaultClient
	}
	if err := os.MkdirAll(filepath.Dir(destination), 0700); err != nil {
		return err
	}
	partial := destination + ".part"
	request, err := http.NewRequestWithContext(ctx, http.MethodHead, url, nil)
	if err != nil {
		return err
	}
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("inspect model download: %w", err)
	}
	response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("inspect model download: HTTP %d", response.StatusCode)
	}
	total, err := strconv.ParseInt(response.Header.Get("Content-Length"), 10, 64)
	if err != nil || total <= 0 {
		return fmt.Errorf("inspect model download: invalid content length %q", response.Header.Get("Content-Length"))
	}
	if err := adoptLegacyPartial(partial, total); err != nil {
		return err
	}

	file, err := os.OpenFile(partial, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if info.Size() > total {
		if err := file.Truncate(0); err != nil {
			return err
		}
		info, _ = file.Stat()
	}
	offset := info.Size()
	if offset < total {
		request, err = http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return err
		}
		if offset > 0 {
			request.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
		}
		response, err = client.Do(request)
		if err != nil {
			return fmt.Errorf("download model from byte %d: %w", offset, err)
		}
		defer response.Body.Close()
		if offset > 0 && response.StatusCode == http.StatusOK {
			if err := file.Truncate(0); err != nil {
				return err
			}
			offset = 0
		} else if offset > 0 && response.StatusCode != http.StatusPartialContent {
			return fmt.Errorf("resume model download from byte %d: HTTP %d", offset, response.StatusCode)
		} else if offset > 0 && (!strings.HasPrefix(response.Header.Get("Content-Range"), fmt.Sprintf("bytes %d-", offset)) || !strings.HasSuffix(response.Header.Get("Content-Range"), "/"+strconv.FormatInt(total, 10))) {
			return fmt.Errorf("resume model download from unexpected range %q", response.Header.Get("Content-Range"))
		} else if offset == 0 && response.StatusCode != http.StatusOK {
			return fmt.Errorf("download model: HTTP %d", response.StatusCode)
		}
		if _, err := file.Seek(offset, io.SeekStart); err != nil {
			return err
		}
		if _, err := io.Copy(file, response.Body); err != nil {
			return fmt.Errorf("download model (kept partial file for resuming): %w", err)
		}
	}
	if err := file.Sync(); err != nil {
		return err
	}
	info, err = file.Stat()
	if err != nil {
		return err
	}
	if info.Size() != total {
		return fmt.Errorf("incomplete model download: got %d of %d bytes; partial file kept for resuming", info.Size(), total)
	}
	checksum, err := fileSHA256(partial)
	if err != nil {
		return err
	}
	if !strings.EqualFold(checksum, expectedSHA256) {
		_ = os.Remove(partial)
		return fmt.Errorf("downloaded model SHA-256 mismatch; discarded the invalid complete file")
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(partial, destination)
}

func adoptLegacyPartial(partial string, total int64) error {
	if _, err := os.Stat(partial); err == nil {
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	entries, err := os.ReadDir(filepath.Dir(partial))
	if err != nil {
		return err
	}
	var bestPath string
	var bestSize int64
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasPrefix(entry.Name(), ".gguf-") || !strings.HasSuffix(entry.Name(), ".tmp") {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() || info.Size() <= bestSize || info.Size() > total {
			continue
		}
		bestPath = filepath.Join(filepath.Dir(partial), entry.Name())
		bestSize = info.Size()
	}
	if bestPath != "" {
		return os.Rename(bestPath, partial)
	}
	return nil
}

func fileSHA256(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}
