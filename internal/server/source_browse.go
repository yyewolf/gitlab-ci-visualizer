package server

import (
	"encoding/json"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
)

type sourceEntry struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	IsDirectory bool   `json:"is_directory"`
}

type sourceListing struct {
	Directory string        `json:"directory"`
	Parent    string        `json:"parent,omitempty"`
	Entries   []sourceEntry `json:"entries"`
}

func (session *projectSession) browseSource(writer http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	peer, _, _ := net.SplitHostPort(request.RemoteAddr)
	if !net.ParseIP(peer).IsLoopback() || !allowedSourceRequest(request) {
		http.Error(writer, "browse files from the local glvis window", http.StatusForbidden)
		return
	}
	mediaType, _, _ := mime.ParseMediaType(request.Header.Get("Content-Type"))
	if mediaType != "application/json" {
		http.Error(writer, "JSON required", http.StatusUnsupportedMediaType)
		return
	}
	var input struct {
		Directory string `json:"directory"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(writer, request.Body, 8192)).Decode(&input); err != nil {
		http.Error(writer, "provide a valid local directory", http.StatusBadRequest)
		return
	}
	directory := input.Directory
	var err error
	if directory == "" {
		source, _ := session.snapshot()
		directory = workDir(source.options)
		if source.options.File != "" {
			directory = filepath.Dir(source.options.File)
		}
		directory, err = filepath.Abs(directory)
	} else {
		directory, err = absoluteSourcePath(directory)
	}
	if err != nil {
		http.Error(writer, err.Error(), http.StatusBadRequest)
		return
	}
	listing, err := listSourceDirectory(filepath.Clean(directory))
	if err != nil {
		http.Error(writer, err.Error(), http.StatusBadRequest)
		return
	}
	writer.Header().Set("Cache-Control", "no-store")
	writeJSON(writer, listing)
}

func listSourceDirectory(directory string) (sourceListing, error) {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return sourceListing{}, err
	}
	listing := sourceListing{Directory: directory, Entries: []sourceEntry{}}
	if parent := filepath.Dir(directory); parent != directory {
		listing.Parent = parent
	}
	var yamlFiles []sourceEntry
	for _, entry := range entries {
		name := entry.Name()
		path := filepath.Join(directory, name)
		mode := entry.Type()
		if mode&os.ModeSymlink != 0 {
			target, err := os.Stat(path)
			if err != nil {
				continue
			}
			mode = target.Mode()
		}
		item := sourceEntry{Name: name, Path: path, IsDirectory: mode.IsDir()}
		if item.IsDirectory {
			listing.Entries = append(listing.Entries, item)
		} else if mode.IsRegular() && isYAMLPath(name) {
			yamlFiles = append(yamlFiles, item)
		}
	}
	listing.Entries = append(listing.Entries, yamlFiles...)
	return listing, nil
}
