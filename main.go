package main

import (
	"crypto/tls"
	"crypto/x509"
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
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
	clientCA := flag.String("ca", "", "CA certificate file for client certificate verification")
	certFile := flag.String("tls_crt", "", "TLS server certificate file")
	keyFile := flag.String("tls_key", "", "TLS server private key file")
	flag.Parse()

	tlsConfig, mode, err := transportConfig(*certFile, *keyFile, *clientCA)
	if err != nil {
		return err
	}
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
	if mode != "mTLS" && !listener.Addr().(*net.TCPAddr).IP.IsLoopback() {
		log.Print("Warning: listening outside loopback without client authentication.")
	}
	server := &http.Server{
		Handler:           routes(graph, web),
		TLSConfig:         tlsConfig,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	scheme := "http"
	if tlsConfig != nil {
		scheme = "https"
	}
	log.Printf("listening in %s mode on %s://%s (schema %s, %d nodes, %d edges)",
		mode, scheme, listener.Addr(), graph.metadata.SchemaVersion, graph.metadata.NodeCount, graph.metadata.EdgeCount)
	if tlsConfig != nil {
		return server.ServeTLS(listener, "", "")
	}
	return server.Serve(listener)
}

func transportConfig(certFile, keyFile, clientCA string) (*tls.Config, string, error) {
	if certFile == "" && keyFile == "" && clientCA == "" {
		return nil, "HTTP", nil
	}
	if certFile == "" || keyFile == "" {
		return nil, "", fmt.Errorf("TLS requires both -tls_crt and -tls_key, including when -ca is set")
	}
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, "", fmt.Errorf("load TLS server certificate and key: %w", err)
	}
	config := &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{cert}}
	if clientCA == "" {
		return config, "HTTPS", nil
	}
	pem, err := os.ReadFile(clientCA)
	if err != nil {
		return nil, "", fmt.Errorf("read -ca file: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		return nil, "", fmt.Errorf("-ca file contains no valid PEM certificates")
	}
	config.ClientCAs = pool
	config.ClientAuth = tls.RequireAndVerifyClientCert
	return config, "mTLS", nil
}
