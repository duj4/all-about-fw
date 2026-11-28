# Firewall Visualizer

A local Demo / PoC for the ESP Team. Search a loaded Firewall Graph snapshot by EONID and explore its direct application and rule relationships. The service uses Go's standard library, `net/http`, and `embed`. The browser uses HTML, CSS, Vanilla JavaScript, and a locally bundled D3.js to draw an interactive SVG graph.

## Run with the synthetic fixture

Go 1.22 or newer is required.

```sh
go run . -graph-dir ./testdata/graph
```

Open http://127.0.0.1:8080 and select **Try demo EONID** or search for **100001**. The fixture represents 4 matching rules, with 2 inbound and 3 outbound roles. The self-referencing rule counts once in the total and once per role.

## Startup options

| Flag | Default | Purpose |
| --- | --- | --- |
| `-graph-dir` | `./graph` | Directory containing the graph JSON files |
| `-listen` | `0.0.0.0:8080` | Address and port. Use `-listen 127.0.0.1:8080` for local-only access. |

## Access from a Windows browser on the homelab LAN

Run the synthetic fixture on the Rocky Linux 9 VM from the repository directory and open `http://<rocky9-ip>:8080` in Windows using the VM's LAN IPv4 address. Use `-listen <rocky9-ip>:8080` to bind only that local IPv4 address. The PoC has no authentication and logs a warning when it listens outside loopback. Anyone who can reach the listener can read the loaded graph through its API.

## Run with an authorized Graph directory

```sh
go run . -graph-dir /authorized/path/to/graph
```

The service loads `node.json` and `edge.json` using schema version `1.0`, with optional `audit.json`. It checks the declared counts, unique IDs, edge endpoints, and recognized relation types. The loader keeps the original Node and Edge records. It uses the Application's string `eonid` for searches and supports older `application:<EONID>` records without that property. Application cards use the first usable observed name for display. Details show all usable names and the recorded name-conflict flag.

The upstream Filter and Graph Materialization stages define the business data scope of the Graph Dataset. The service loads that dataset directly and offers no runtime authorization. Any Application EONID in the snapshot can be searched. Rule selection follows its direct source and destination edges.

Keep business data out of source control. Restart the process to load another snapshot.

## API

| Method and path | Result |
| --- | --- |
| `GET /healthz` | Health check |
| `GET /api/v1/metadata` | Schema version, counts, supported types, statuses, and available snapshot and audit summary fields |
| `GET /api/v1/search?eonid=100001` | Unique matching Rules, inbound and outbound counts, the selected filters, and the directed application graph |
| `GET /api/v1/nodes?id=rule:100` | Full node record, direct edges, and display fields for adjacent objects |
| `GET /api/v1/expand?nodeId=rule:100` | One layer of Rule groups and flows, Group members, or previous Flow for the given node type |

Search accepts `direction=all|inbound|outbound`, `status`, `ruleId`, `flowId`, and `group`. Filters combine with AND. ID filters accept graph node IDs and business IDs in bare or prefixed form. Group also accepts an exact case-sensitive name. The group and flow filters use direct Rule references, including unconfirmed composite Flow candidates. Direction restricts counted roles. A returned Rule still shows its recorded source and destination. A known Application with no matching Rules returns empty arrays. An EONID absent from the loaded snapshot returns HTTP 404.

## Explore the graph

Search results use source, Rule, and destination lanes. The queried Application is highlighted in both roles when present. Select a node to highlight its edges and open its details. Drag the canvas to pan through dense results. **Fit View** fits the current graph, including any dragged or expanded nodes. **Reset Graph** restores the current page to its starting layout and closes details. Results above 16 Rules are paged, with the total and displayed range shown. Direction and Rule Status refresh a submitted EONID automatically. Submit text filters with **Search** or Enter. **Clear Filters** keeps the EONID and reruns the query.

Expand a Rule's Source Groups, Destination Groups, and Associated Flow independently. Group sections appear below the Application cards and name the Rule that references those Groups. Expand a Group to see its direct members and their membership links. Associated Flows and their previous versions appear in the Rule lane. Detail links also open objects outside the current search results. A recorded previous Flow ID with no history edge is displayed with a history-unavailable message. Amber dashed edges identify unconfirmed composite Flow references. Rule Status reflects the snapshot. **Active** indicates a rule was applied when exported, and **Pending Implementation** indicates it was awaiting implementation. Flow status is displayed as recorded. Live connectivity remains unverified.

Snapshot time is shown only when an explicit, consistent RFC 3339 snapshot/export timestamp is available. The supplied fixture exercises the FW03 node fields described by the Coordinator. Integration with the authorized FW03 export remains unverified.

## Files

- `main.go` starts the service and embeds the browser assets.
- `graph.go` loads, validates, and queries the in-memory graph.
- `api.go` handles HTTP routes and JSON responses.
- `graph_test.go` and `api_test.go` cover the loader, Team and external EONID searches, and API.
- `scale_test.go` generates a fictional 2,624-node, 4,863-edge fixture to check full results, counts, filters, and expansions.
- `web/` holds the English UI and vendored D3.js.
- `testdata/graph/` contains independent, fictional data, including documentation-only IP ranges.

D3.js is pinned to 7.9.0 under the ISC License. `web/js/vendor/d3.min.js` and `web/js/vendor/LICENSE` are copied from the public D3 distribution, with no runtime CDN requests. [D3 7.9.0 release](https://github.com/d3/d3/releases/tag/v7.9.0) · [D3 7.9.0 distribution](https://registry.npmjs.org/d3/-/d3-7.9.0.tgz)

- `d3.min.js` SHA-256 `f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539`
- `LICENSE` SHA-256 `3e6849627f74ff73c257a3ae1efb574015d94fc1035c05ec3c15805165efcbc4`
