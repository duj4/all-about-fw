package main

import (
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"time"
)

//go:embed web
var assets embed.FS

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	graphDir := flag.String("graph-dir", "./graph", "directory containing the graph JSON files")
	listen := flag.String("listen", "0.0.0.0:8080", "address and port")
	flag.Parse()

	host, _, err := net.SplitHostPort(*listen)
	if err != nil {
		return fmt.Errorf("-listen: %w", err)
	}
	network := "tcp"
	if net.ParseIP(host).To4() != nil {
		network = "tcp4"
	}
	graph, err := LoadGraph(*graphDir)
	if err != nil {
		return fmt.Errorf("load graph: %w", err)
	}
	web, err := fs.Sub(assets, "web")
	if err != nil {
		return err
	}
	listener, err := net.Listen(network, *listen)
	if err != nil {
		return err
	}
	if !listener.Addr().(*net.TCPAddr).IP.IsLoopback() {
		log.Print("Warning: listening outside loopback. This PoC has no authentication.")
	}
	server := &http.Server{
		Handler:           routes(graph, web),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	log.Printf("listening on http://%s (schema %s, %d nodes, %d edges)",
		listener.Addr(), graph.metadata.SchemaVersion, graph.metadata.NodeCount, graph.metadata.EdgeCount)
	return server.Serve(listener)
}
