package main

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

type apiHandler func(http.ResponseWriter, url.Values)

type nodeSummary struct {
	ID         string                     `json:"id"`
	Type       string                     `json:"type"`
	Properties map[string]json.RawMessage `json:"properties,omitempty"`
}

// These are the business labels used by relationship links in the detail panel.
var summaryFields = map[string][]string{
	application: {"eonid", "names", "observedNames", "observedApplicationNames", "name", "applicationName", "displayName"},
	rule:        {"id"},
	group:       {"id", "name", "groupName", "displayName"},
	flow:        {"flowid", "servicesAndPorts", "service", "name", "protocol"},
	"IP":        {"address"},
	"CIDR":      {"network", "cidr"},
	"IP_RANGE":  {"start", "end"},
}

func (g *Graph) relatedNodes(id string, edges []*Edge) []nodeSummary {
	seen := make(map[string]bool)
	nodes := make([]nodeSummary, 0)
	for _, edge := range edges {
		other := edge.Target
		if other == id {
			other = edge.Source
		}
		if seen[other] {
			continue
		}
		seen[other] = true
		node := g.nodesByID[other]
		fields := make(map[string]json.RawMessage)
		for _, field := range summaryFields[node.Type] {
			if value, ok := node.Properties[field]; ok {
				fields[field] = value
			}
		}
		nodes = append(nodes, nodeSummary{node.ID, node.Type, fields})
	}
	return nodes
}

func readOnlyAPI(allowed []string, handler apiHandler, allowEmpty ...string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			apiError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Use GET for this endpoint.")
			return
		}
		params, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil {
			apiError(w, http.StatusBadRequest, "invalid_parameters", "The query string is malformed.")
			return
		}
		for key, values := range params {
			if !slices.Contains(allowed, key) || len(values) != 1 ||
				(strings.TrimSpace(values[0]) == "" && !slices.Contains(allowEmpty, key)) {
				apiError(w, http.StatusBadRequest, "invalid_parameters", "Use supported parameters once each with a non-empty value.")
				return
			}
		}
		handler(w, params)
	}
}

func routes(g *Graph, web fs.FS) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", readOnlyAPI(nil, func(w http.ResponseWriter, _ url.Values) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}))
	mux.HandleFunc("/api/v1/metadata", readOnlyAPI(nil, func(w http.ResponseWriter, _ url.Values) {
		writeJSON(w, http.StatusOK, g.metadata)
	}))
	mux.HandleFunc("/api/v1/search", readOnlyAPI(
		[]string{"eonid", "direction", "status", "ruleId", "flowId", "group"}, g.handleSearch,
		"eonid", "status", "ruleId", "flowId", "group"))
	mux.HandleFunc("/api/v1/nodes", readOnlyAPI([]string{"id"}, func(w http.ResponseWriter, params url.Values) {
		n := g.requireNode(w, params.Get("id"))
		if n != nil {
			edges := g.relationships(n.ID)
			writeJSON(w, http.StatusOK, struct {
				Node          *Node         `json:"node"`
				Relationships []*Edge       `json:"relationships"`
				RelatedNodes  []nodeSummary `json:"relatedNodes"`
			}{n, edges, g.relatedNodes(n.ID, edges)})
		}
	}))
	mux.HandleFunc("/api/v1/expand", readOnlyAPI([]string{"nodeId"}, func(w http.ResponseWriter, params url.Values) {
		n := g.requireNode(w, params.Get("nodeId"))
		if n != nil {
			writeJSON(w, http.StatusOK, g.expand(n))
		}
	}))
	for _, path := range []string{"/api", "/api/"} {
		mux.HandleFunc(path, func(w http.ResponseWriter, _ *http.Request) {
			apiError(w, http.StatusNotFound, "route_not_found", "This API endpoint does not exist.")
		})
	}

	static := http.FileServerFS(web)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/", "/favicon.svg", "/css/style.css", "/js/app.js", "/js/graph.js", "/js/overview.js", "/js/vendor/d3.min.js", "/js/vendor/LICENSE":
			w.Header().Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			static.ServeHTTP(w, r)
		default:
			http.NotFound(w, r)
		}
	})
	return mux
}

func (g *Graph) handleSearch(w http.ResponseWriter, params url.Values) {
	eonid := strings.TrimSpace(params.Get("eonid"))
	if eonid != "" && !validEONID(eonid) {
		apiError(w, http.StatusBadRequest, "invalid_eonid", "Enter an EONID without control characters.")
		return
	}
	filters := Filters{
		Direction: strings.TrimSpace(params.Get("direction")),
		Status:    strings.TrimSpace(params.Get("status")),
		RuleID:    strings.TrimSpace(params.Get("ruleId")),
		FlowID:    strings.TrimSpace(params.Get("flowId")),
		Group:     strings.TrimSpace(params.Get("group")),
	}
	if eonid == "" && filters.RuleID == "" && filters.FlowID == "" && filters.Group == "" {
		apiError(w, http.StatusBadRequest, "missing_search_entity", "Enter at least one EONID, Rule ID, Flow ID or Group.")
		return
	}
	switch filters.Direction {
	case "":
		filters.Direction = "all"
	case "all":
	case "inbound", "outbound":
		if eonid == "" {
			apiError(w, http.StatusBadRequest, "direction_requires_eonid", "Direction requires an EONID.")
			return
		}
	default:
		apiError(w, http.StatusBadRequest, "invalid_direction", "Direction must be all, inbound, or outbound.")
		return
	}
	result, found := g.search(eonid, filters)
	if !found {
		apiError(w, http.StatusNotFound, "eonid_not_found", "This EONID was not found in the loaded dataset.")
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (g *Graph) requireNode(w http.ResponseWriter, id string) *Node {
	if id == "" {
		apiError(w, http.StatusBadRequest, "missing_node_id", "Supply a node ID.")
		return nil
	}
	n := g.nodesByID[id]
	if n == nil {
		apiError(w, http.StatusNotFound, "node_not_found", "This node was not found in the loaded dataset.")
	}
	return n
}

type errorResponse struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func apiError(w http.ResponseWriter, status int, code, message string) {
	var response errorResponse
	response.Error.Code = code
	response.Error.Message = message
	writeJSON(w, status, response)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
