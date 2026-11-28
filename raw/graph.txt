package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
)

const (
	schemaVersion = "1.0"

	application = "APPLICATION"
	rule        = "RULE"
	flow        = "FLOW"
	group       = "GROUP"

	sourceRule      = "APPLICATION_SOURCE_OF_RULE"
	ruleDestination = "RULE_TARGETS_APPLICATION"
	ruleFlow        = "RULE_REFERENCES_FLOW"
	ruleCandidate   = "RULE_CANDIDATE_FLOW_REFERENCE"
	ruleSourceGroup = "RULE_USES_SOURCE_GROUP"
	ruleDestGroup   = "RULE_USES_DESTINATION_GROUP"
	sourceFlow      = "APPLICATION_SOURCE_OF_FLOW"
	flowDestination = "FLOW_TARGETS_APPLICATION"
	flowPrevious    = "FLOW_PREVIOUS_VERSION"
	groupGroup      = "GROUP_CONTAINS_GROUP"
	groupIP         = "GROUP_CONTAINS_IP"
	groupCIDR       = "GROUP_CONTAINS_CIDR"
	groupRange      = "GROUP_CONTAINS_IP_RANGE"
	unconfirmed     = "UNCONFIRMED_COMPOSITE_REFERENCE"
)

var nodeTypes = []string{application, "CIDR", flow, group, "IP", "IP_RANGE", rule}

var edgeEndpoints = map[string][2]string{
	sourceRule:      {application, rule},
	ruleDestination: {rule, application},
	ruleFlow:        {rule, flow},
	ruleCandidate:   {rule, flow},
	ruleSourceGroup: {rule, group},
	ruleDestGroup:   {rule, group},
	sourceFlow:      {application, flow},
	flowDestination: {flow, application},
	flowPrevious:    {flow, flow},
	groupGroup:      {group, group},
	groupIP:         {group, "IP"},
	groupCIDR:       {group, "CIDR"},
	groupRange:      {group, "IP_RANGE"},
}

type Node struct {
	ID         string                     `json:"id"`
	Type       string                     `json:"type"`
	Properties map[string]json.RawMessage `json:"properties"`
	raw        json.RawMessage
}

func (n Node) MarshalJSON() ([]byte, error) { return n.raw, nil }

func (n Node) eonid() string {
	if eonid := stringField(n.Properties, "eonid"); eonid != "" {
		return eonid
	}
	if eonid, ok := strings.CutPrefix(n.ID, "application:"); ok {
		return eonid
	}
	return ""
}

func (n Node) status() string { return stringField(n.Properties, "status", "ruleStatus") }

type Edge struct {
	ID             string `json:"id"`
	Source         string `json:"source"`
	Target         string `json:"target"`
	Type           string `json:"type"`
	SemanticStatus string `json:"semanticStatus"`
	raw            json.RawMessage
}

func (e Edge) MarshalJSON() ([]byte, error) { return e.raw, nil }

type Metadata struct {
	SchemaVersion     string   `json:"schemaVersion"`
	NodeCount         int      `json:"nodeCount"`
	EdgeCount         int      `json:"edgeCount"`
	NodeTypes         []string `json:"nodeTypes"`
	EdgeTypes         []string `json:"edgeTypes"`
	RuleStatuses      []string `json:"ruleStatuses"`
	SnapshotTimestamp string   `json:"snapshotTimestamp,omitempty"`
	Audit             *Audit   `json:"audit,omitempty"`
	Synthetic         bool     `json:"synthetic,omitempty"`
	ExampleEONID      string   `json:"exampleEonid,omitempty"`
}

type Audit struct {
	Status string `json:"status"`
}

type snapshotFields struct {
	SnapshotTimestamp json.RawMessage `json:"snapshotTimestamp"`
	ExportedAt        json.RawMessage `json:"exportedAt"`
	Snapshot          json.RawMessage `json:"snapshot"`
}

func (s snapshotFields) timestamps() []string {
	var snapshot map[string]json.RawMessage
	_ = json.Unmarshal(s.Snapshot, &snapshot)
	var direct, exported string
	_ = json.Unmarshal(s.SnapshotTimestamp, &direct)
	_ = json.Unmarshal(s.ExportedAt, &exported)
	return []string{direct, exported, stringField(snapshot, "timestamp"), stringField(snapshot, "exportedAt")}
}

type endpointRole uint8

const (
	sourceRole endpointRole = 1 << iota
	destinationRole
)

type ruleMatch struct {
	node *Node
	role endpointRole
}

type Graph struct {
	nodesByID    map[string]*Node
	appEONIDs    map[string]struct{}
	outgoing     map[string][]*Edge
	incoming     map[string][]*Edge
	rulesByEONID map[string][]ruleMatch
	searchIndex  map[string]map[string][]*Node
	metadata     Metadata
}

func readJSON(dir, name string, dest any) error {
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err == nil {
		err = json.Unmarshal(data, dest)
	}
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

func checkEnvelope(file, version string, count *int, items []json.RawMessage) error {
	if version != schemaVersion {
		return fmt.Errorf("%s: unsupported schemaVersion %q, expected %s", file, version, schemaVersion)
	}
	if count == nil || items == nil {
		return fmt.Errorf("%s: expected a declared count and an array of records", file)
	}
	if *count != len(items) {
		return fmt.Errorf("%s: declared count %d does not match actual count %d", file, *count, len(items))
	}
	return nil
}

func LoadGraph(dir string) (*Graph, error) {
	var nodes struct {
		snapshotFields
		SchemaVersion string            `json:"schemaVersion"`
		Count         *int              `json:"nodeCount"`
		Records       []json.RawMessage `json:"nodes"`
	}
	var edges struct {
		snapshotFields
		SchemaVersion string            `json:"schemaVersion"`
		Count         *int              `json:"edgeCount"`
		Records       []json.RawMessage `json:"edges"`
	}
	if err := readJSON(dir, "node.json", &nodes); err != nil {
		return nil, err
	}
	if err := checkEnvelope("node.json", nodes.SchemaVersion, nodes.Count, nodes.Records); err != nil {
		return nil, err
	}
	if err := readJSON(dir, "edge.json", &edges); err != nil {
		return nil, err
	}
	if err := checkEnvelope("edge.json", edges.SchemaVersion, edges.Count, edges.Records); err != nil {
		return nil, err
	}

	g := &Graph{
		nodesByID:    make(map[string]*Node, len(nodes.Records)),
		appEONIDs:    make(map[string]struct{}),
		outgoing:     make(map[string][]*Edge),
		incoming:     make(map[string][]*Edge),
		rulesByEONID: make(map[string][]ruleMatch),
		searchIndex: map[string]map[string][]*Node{
			rule: {}, flow: {}, group: {},
		},
		metadata: Metadata{
			SchemaVersion: schemaVersion,
			NodeCount:     len(nodes.Records),
			EdgeCount:     len(edges.Records),
			NodeTypes:     nodeTypes,
			EdgeTypes:     sortedKeys(edgeEndpoints),
			RuleStatuses:  []string{},
		},
	}
	for i, raw := range nodes.Records {
		n := &Node{raw: raw}
		if err := json.Unmarshal(raw, n); err != nil {
			return nil, fmt.Errorf("node.json: record %d: %w", i+1, err)
		}
		if n.ID == "" || n.ID != strings.TrimSpace(n.ID) || !slices.Contains(nodeTypes, n.Type) {
			return nil, fmt.Errorf("node.json: record %d has an invalid id or unsupported type", i+1)
		}
		if n.Type == application {
			eonid := n.eonid()
			if !validEONID(eonid) {
				return nil, fmt.Errorf("node.json: APPLICATION record %d requires a valid EONID", i+1)
			}
			g.appEONIDs[eonid] = struct{}{}
		}
		if _, exists := g.nodesByID[n.ID]; exists {
			return nil, fmt.Errorf("node.json: duplicate node id at record %d", i+1)
		}
		g.nodesByID[n.ID] = n
	}
	seenEdges := make(map[string]struct{}, len(edges.Records))
	for i, raw := range edges.Records {
		e := &Edge{raw: raw}
		if err := json.Unmarshal(raw, e); err != nil {
			return nil, fmt.Errorf("edge.json: record %d: %w", i+1, err)
		}
		if e.ID == "" || e.ID != strings.TrimSpace(e.ID) {
			return nil, fmt.Errorf("edge.json: invalid edge id at record %d", i+1)
		}
		if _, exists := seenEdges[e.ID]; exists {
			return nil, fmt.Errorf("edge.json: duplicate edge id at record %d", i+1)
		}
		seenEdges[e.ID] = struct{}{}
		source, target := g.nodesByID[e.Source], g.nodesByID[e.Target]
		if source == nil || target == nil {
			return nil, fmt.Errorf("edge.json: dangling endpoint at record %d", i+1)
		}
		endpoints, known := edgeEndpoints[e.Type]
		if !known {
			return nil, fmt.Errorf("edge.json: unsupported edge type at record %d", i+1)
		}
		if source.Type != endpoints[0] || target.Type != endpoints[1] {
			return nil, fmt.Errorf("edge.json: incorrect endpoint type for %s at record %d, expected %s → %s",
				e.Type, i+1, endpoints[0], endpoints[1])
		}
		if e.Type == ruleCandidate && e.SemanticStatus != unconfirmed {
			return nil, fmt.Errorf("edge.json: record %d requires semanticStatus %s", i+1, unconfirmed)
		}
		g.outgoing[e.Source] = append(g.outgoing[e.Source], e)
		g.incoming[e.Target] = append(g.incoming[e.Target], e)
	}
	g.buildSearchIndexes()
	auditTimes, err := g.loadAudit(dir)
	if err != nil {
		return nil, err
	}
	timestamps := append(nodes.timestamps(), edges.timestamps()...)
	g.metadata.SnapshotTimestamp = consistentTimestamp(append(timestamps, auditTimes...))
	return g, nil
}

func (g *Graph) buildSearchIndexes() {
	statuses := make(map[string]struct{})
	for _, id := range sortedKeys(g.nodesByID) {
		n := g.nodesByID[id]
		g.indexSearchEntity(n)
		if n.Type != rule {
			continue
		}
		if status := n.status(); status != "" {
			statuses[status] = struct{}{}
		}
		roles := make(map[string]endpointRole)
		for _, e := range g.incoming[id] {
			if e.Type == sourceRule {
				roles[g.nodesByID[e.Source].eonid()] |= sourceRole
			}
		}
		for _, e := range g.outgoing[id] {
			if e.Type == ruleDestination {
				roles[g.nodesByID[e.Target].eonid()] |= destinationRole
			}
		}
		for eonid, role := range roles {
			g.rulesByEONID[eonid] = append(g.rulesByEONID[eonid], ruleMatch{node: n, role: role})
		}
	}
	g.metadata.RuleStatuses = sortedKeys(statuses)
}

func (g *Graph) indexSearchEntity(n *Node) {
	index := g.searchIndex[n.Type]
	if index == nil {
		return
	}
	prefix := strings.ToLower(n.Type) + ":"
	field := "id"
	if n.Type == flow {
		field = "flowid"
	}
	aliases := []string{n.ID, strings.TrimPrefix(n.ID, prefix)}
	var id json.Number
	if json.Unmarshal(n.Properties[field], &id) == nil && id != "" {
		aliases = append(aliases, id.String(), prefix+id.String())
	}
	if n.Type == group {
		aliases = append(aliases, stringField(n.Properties, "name", "groupName", "displayName"))
	}
	for i, alias := range aliases {
		if alias != "" && !slices.Contains(aliases[:i], alias) {
			index[alias] = append(index[alias], n)
		}
	}
}

func (g *Graph) loadAudit(dir string) ([]string, error) {
	var fields map[string]json.RawMessage
	err := readJSON(dir, "audit.json", &fields)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if fields == nil {
		return nil, errors.New("audit.json: expected an object")
	}
	if _, exists := fields["schemaVersion"]; exists && stringField(fields, "schemaVersion") != schemaVersion {
		return nil, fmt.Errorf("audit.json: unsupported schemaVersion, expected %s", schemaVersion)
	}
	status := strings.ToLower(stringField(fields, "status", "outcome"))
	switch status {
	case "ok", "pass", "passed", "warning", "warn", "fail", "failed":
	default:
		status = "available"
	}
	g.metadata.Audit = &Audit{Status: status}
	g.metadata.Synthetic = stringField(fields, "datasetKind") == "synthetic"
	if eonid := stringField(fields, "exampleEONID"); g.metadata.Synthetic && len(g.rulesByEONID[eonid]) > 0 {
		g.metadata.ExampleEONID = eonid
	}
	snapshot := snapshotFields{
		SnapshotTimestamp: fields["snapshotTimestamp"],
		ExportedAt:        fields["exportedAt"],
		Snapshot:          fields["snapshot"],
	}
	return snapshot.timestamps(), nil
}

func consistentTimestamp(values []string) string {
	var timestamp time.Time
	for _, value := range values {
		parsed, err := time.Parse(time.RFC3339Nano, value)
		if err != nil {
			continue
		}
		if !timestamp.IsZero() && !timestamp.Equal(parsed) {
			return ""
		}
		timestamp = parsed
	}
	if timestamp.IsZero() {
		return ""
	}
	return timestamp.Format(time.RFC3339Nano)
}

func stringField(fields map[string]json.RawMessage, keys ...string) string {
	for _, key := range keys {
		var value string
		if json.Unmarshal(fields[key], &value) == nil && strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func sortedKeys[V any](items map[string]V) []string {
	keys := make([]string, 0, len(items))
	for key := range items {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	return keys
}

func validEONID(value string) bool {
	return value != "" && value == strings.TrimSpace(value) && strings.IndexFunc(value, unicode.IsControl) == -1
}

type Filters struct {
	Direction string `json:"direction"`
	Status    string `json:"status,omitempty"`
	RuleID    string `json:"ruleId,omitempty"`
	FlowID    string `json:"flowId,omitempty"`
	Group     string `json:"group,omitempty"`
}

type Subgraph struct {
	Nodes []*Node `json:"nodes"`
	Edges []*Edge `json:"edges"`
}

type SearchResult struct {
	EONID             string  `json:"eonid,omitempty"`
	RuleCount         int     `json:"ruleCount"`
	Inbound           *int    `json:"inbound,omitempty"`
	Outbound          *int    `json:"outbound,omitempty"`
	Filters           Filters `json:"filters"`
	MatchedReferences []*Edge `json:"matchedReferences,omitempty"`
	EmptyReason       string  `json:"emptyReason,omitempty"`
	DetailNodes       []*Node `json:"detailNodes,omitempty"`
	Subgraph
}

func (g *Graph) search(eonid string, filters Filters) (SearchResult, bool) {
	result := SearchResult{EONID: eonid, Filters: filters}
	if _, found := g.appEONIDs[eonid]; eonid != "" && !found {
		return result, false
	}
	var inboundCount, outboundCount int
	if eonid != "" {
		result.Inbound, result.Outbound = &inboundCount, &outboundCount
	}
	rules := g.searchIndex[rule][filters.RuleID]
	flows := g.searchIndex[flow][filters.FlowID]
	groups := g.searchIndex[group][filters.Group]
	flowRefs := g.directRuleReferences(flows, ruleFlow, ruleCandidate)
	groupRefs := g.directRuleReferences(groups, ruleSourceGroup, ruleDestGroup)

	matches := g.rulesByEONID[eonid]
	if eonid == "" {
		switch {
		case filters.RuleID != "":
			for _, n := range rules {
				matches = append(matches, ruleMatch{node: n})
			}
		case filters.FlowID != "":
			for id := range flowRefs {
				matches = append(matches, ruleMatch{node: g.nodesByID[id]})
			}
		case filters.Group != "":
			for id := range groupRefs {
				matches = append(matches, ruleMatch{node: g.nodesByID[id]})
			}
		}
	}
	nodes := make(map[string]*Node)
	edges := make(map[string]*Edge)
	for _, match := range matches {
		id := match.node.ID
		inbound := match.role&destinationRole != 0 && filters.Direction != "outbound"
		outbound := match.role&sourceRole != 0 && filters.Direction != "inbound"
		if (eonid != "" && !inbound && !outbound) ||
			(filters.Status != "" && match.node.status() != filters.Status) ||
			(filters.RuleID != "" && !slices.Contains(rules, match.node)) ||
			(filters.FlowID != "" && len(flowRefs[id]) == 0) ||
			(filters.Group != "" && len(groupRefs[id]) == 0) {
			continue
		}
		result.RuleCount++
		if inbound {
			inboundCount++
		}
		if outbound {
			outboundCount++
		}
		nodes[id] = match.node
		for _, e := range g.incoming[id] {
			if e.Type == sourceRule {
				g.addEdge(nodes, edges, e)
			}
		}
		for _, e := range g.outgoing[id] {
			if e.Type == ruleDestination {
				g.addEdge(nodes, edges, e)
			}
		}
		result.MatchedReferences = append(result.MatchedReferences, flowRefs[id]...)
		result.MatchedReferences = append(result.MatchedReferences, groupRefs[id]...)
	}
	result.Subgraph = orderedSubgraph(nodes, edges)
	slices.SortFunc(result.MatchedReferences, func(a, b *Edge) int { return strings.Compare(a.ID, b.ID) })
	if result.RuleCount == 0 {
		switch {
		case (filters.RuleID != "" && len(rules) == 0) ||
			(filters.FlowID != "" && len(flows) == 0) || (filters.Group != "" && len(groups) == 0):
			result.EmptyReason = "entity_not_found"
		case (filters.FlowID != "" && len(flowRefs) == 0) || (filters.Group != "" && len(groupRefs) == 0):
			result.EmptyReason = "no_direct_rules"
			if eonid == "" && filters.RuleID == "" && filters.Status == "" {
				switch {
				case filters.Group == "":
					result.DetailNodes = flows
				case filters.FlowID == "":
					result.DetailNodes = groups
				}
			}
		default:
			result.EmptyReason = "no_matching_rules"
		}
	}
	return result, true
}

func (g *Graph) directRuleReferences(nodes []*Node, types ...string) map[string][]*Edge {
	if len(nodes) == 0 {
		return nil
	}
	references := make(map[string][]*Edge)
	for _, n := range nodes {
		for _, e := range g.incoming[n.ID] {
			if slices.Contains(types, e.Type) {
				references[e.Source] = append(references[e.Source], e)
			}
		}
	}
	return references
}

func (g *Graph) addEdge(nodes map[string]*Node, edges map[string]*Edge, e *Edge) {
	nodes[e.Source] = g.nodesByID[e.Source]
	nodes[e.Target] = g.nodesByID[e.Target]
	edges[e.ID] = e
}

func orderedSubgraph(nodes map[string]*Node, edges map[string]*Edge) Subgraph {
	graph := Subgraph{Nodes: make([]*Node, 0, len(nodes)), Edges: make([]*Edge, 0, len(edges))}
	for _, id := range sortedKeys(nodes) {
		graph.Nodes = append(graph.Nodes, nodes[id])
	}
	for _, id := range sortedKeys(edges) {
		graph.Edges = append(graph.Edges, edges[id])
	}
	return graph
}

func (g *Graph) expand(n *Node) Subgraph {
	nodes := map[string]*Node{n.ID: n}
	edges := make(map[string]*Edge)
	for _, e := range g.outgoing[n.ID] {
		switch e.Type {
		case ruleDestination, ruleFlow, ruleCandidate, ruleSourceGroup, ruleDestGroup,
			groupGroup, groupIP, groupCIDR, groupRange, flowPrevious:
			g.addEdge(nodes, edges, e)
		}
	}
	for _, e := range g.incoming[n.ID] {
		if e.Type == sourceRule {
			g.addEdge(nodes, edges, e)
		}
	}
	return orderedSubgraph(nodes, edges)
}

func (g *Graph) relationships(id string) []*Edge {
	edges := make(map[string]*Edge)
	for _, e := range g.outgoing[id] {
		edges[e.ID] = e
	}
	for _, e := range g.incoming[id] {
		edges[e.ID] = e
	}
	return orderedSubgraph(nil, edges).Edges
}
