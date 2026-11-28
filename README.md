# Firewall Visualizer

A local Demo / PoC for the ESP Team. Search a loaded Firewall Graph snapshot by EONID, Rule ID, Flow ID, or Group and explore its direct relationships. The service uses Go's standard library, `net/http`, and `embed`. The browser uses HTML, CSS, Vanilla JavaScript, and a locally bundled D3.js to draw an interactive SVG graph.

## Run with the synthetic fixture

Go 1.22 or newer is required.

```sh
go run . -graph-dir ./fixtures/overview -listen 127.0.0.1:8080
```

Open http://127.0.0.1:8080 and select **Try demo EONID** or search for **SYN-HUB**. The fixture has 16 matching rules, including 14 inbound and 3 outbound roles. The self-referencing rule counts once in the total and once per role. Two Rules record different names for SYN-HUB, and an associated Flow records its own names. Independent searches include Rule ID **001**, Flow ID **201**, and Group name **Aster Clients**.

## Startup options

| Flag | Default | Purpose |
| --- | --- | --- |
| `-graph-dir` | `./graph` | Directory containing the graph JSON files |
| `-listen` | `0.0.0.0:8080` | Address and port. Use `-listen 127.0.0.1:8080` for local-only access. |
| `-tls_crt` | empty | TLS server certificate file in PEM format |
| `-tls_key` | empty | TLS server private key file in PEM format |
| `-ca` | empty | PEM file of trusted CA certificates for verifying mTLS clients |

Supply both server files to enable HTTPS with TLS 1.2 or later. HTTPS authenticates the server and encrypts the connection. Add `-ca` to require a verified client certificate with mTLS. Clients and browsers need to trust the issuer of the server certificate. The server's `-ca` file establishes trust for client certificates only. Business authorization remains defined by the upstream dataset scope. Startup exits on incomplete flags, unreadable files, invalid certificate material, or a mismatched server key.

```sh
# HTTP
./all-about-fw -listen 0.0.0.0:8080

# HTTPS, with no client certificate required
./all-about-fw \
  -listen 0.0.0.0:8443 \
  -tls_crt /path/to/server.crt \
  -tls_key /path/to/server.key

# mTLS, with a verified client certificate required
./all-about-fw \
  -listen 0.0.0.0:8443 \
  -ca /path/to/ca.crt \
  -tls_crt /path/to/server.crt \
  -tls_key /path/to/server.key
```

Store certificates and private keys outside Git.

## Access from a Windows browser on the homelab LAN

Run the synthetic fixture on the Rocky Linux 9 VM with `-listen <rocky9-ip>:8080` and open `http://<rocky9-ip>:8080` in Windows using the VM's LAN IPv4 address. HTTP and HTTPS log a warning when they listen outside loopback because both allow clients to read the loaded graph without presenting credentials.

## Run with an authorized Graph directory

```sh
go run . -graph-dir /authorized/path/to/graph
```

The service loads `node.json` and `edge.json` using schema version `1.0`, with optional `audit.json`. It checks the declared counts, unique IDs, edge endpoints, and recognized relation types. The loader keeps the original Node and Edge records. It uses the Application's string `eonid` for searches and supports older `application:<EONID>` records without that property. Rule and Flow views use the name recorded for the corresponding endpoint, then fall back to a single observed name. Without a clear name, labels use the EONID and indicate when multiple names are available. Application details use the EONID and show the observed names and the recorded name-conflict flag.

The upstream Filter and Graph Materialization stages define the business data scope of the Graph Dataset. Each connected client can search the EONIDs, Rules, Flows, and Groups in that dataset. Rule selection and visualization follow the recorded Graph edges.

Keep business data out of source control. Restart the process to load another snapshot.

## API

| Method and path | Result |
| --- | --- |
| `GET /healthz` | Health check |
| `GET /api/v1/metadata` | Schema version, counts, supported types, statuses, and available snapshot and audit summary fields |
| `GET /api/v1/search?ruleId=001` | All unique matching Rules, the selected filters, and the directed application graph |
| `GET /api/v1/nodes?id=rule:001` | Full node record, direct edges, and display fields for adjacent objects |
| `GET /api/v1/expand?nodeId=rule:001` | One layer of Rule groups and flows, Group members, or previous Flow for the given node type |

Search requires one or more of `eonid`, `ruleId`, `flowId`, and `group`. It also accepts `direction=all|inbound|outbound` and `status`. Supplied conditions combine with AND after trimming surrounding whitespace. ID filters accept graph node IDs and business IDs in bare or prefixed form. Group also accepts an exact case-sensitive name. Flow and Group match direct Rule references. The optional `matchedReferences` array includes the actual matching Flow or Group edges and preserves their types and semantic status. The browser uses these edges to open the corresponding branches through `/api/v1/expand`.

`inbound` and `outbound` are returned for EONID searches. `inbound` or `outbound` direction requires an EONID, and it restricts the counted roles. Each returned Rule shows its recorded source and destination. An EONID absent from the loaded snapshot returns HTTP 404. For a valid query with zero Rules, the search returns HTTP 200 with empty `nodes` and `edges`, plus `emptyReason` (`entity_not_found`, `no_direct_rules`, or `no_matching_rules`). When the only primary criterion is an existing Flow or Group with zero direct Rule references and no status filter, `detailNodes` contains the matching entity records.

Search returns the complete result in deterministic Graph node ID order. The browser uses the full result for Overview and `ruleCount`, and pages the Rule cards locally.

## Explore the graph

The desktop workspace places **Search & Filters** on the left and opens node details to the right of the graph. Use **Hide Filters** and **Show Filters** to change the available canvas width. The toolbar shows the submitted query and counts while the panel is hidden. Unsubmitted input stays in the form. On narrower screens the panels stack above and below the graph and the page can scroll.

**Overview** is the default for EONID queries with optional Direction and Rule Status filters. It uses the full filtered result to show directed EONID pairs, with separate links for opposite directions and one link for a self-reference. Link width shows unique Rule count only. Select a link to open exactly those Rules, even if they span multiple pages. Switch views to return to the Overview or select **Show all matching rules** to clear the drill-down. Overview displays the names in the matching Rule records and indicates when they differ. Rules without a unique source and destination EONID can be opened from **Inspect unresolved endpoints**. The Overview tab and direction counts are available for queries with a submitted EONID.

**Rule View** opens directly for Rule, Flow, and Group searches, including combinations with an EONID. It displays source, Rule, and destination lanes. The queried Application is highlighted in both roles when present. Flow and Group searches open the branches that contain the matching entities on the current page and highlight their cards. Group members and Flow history remain available on demand. A standalone Flow or Group with no direct Rule references can be inspected in the detail panel.

Select a card to highlight its edges and open its details. The graph adjusts to show a selected Rule's source and destination columns. Closing details keeps expanded branches and adapts the pre-open zoom to the selected card and its current layout. A manual pan or zoom in the graph carries over when the panel closes. Drag the canvas to pan through dense results. **Fit View** fits the current graph, including any dragged or expanded nodes. **Collapse All** closes all expanded branches while retaining the current results, page, zoom, and base node positions. If the selected card disappears, the details return to its visible Rule. **Reset Graph** collapses branches, clears dragged positions, and closes details for the current page. Rule View shows 16 Rules per page.

Submit text fields with **Search** or Enter. Direction and Rule Status refresh the submitted query when the text fields still match it. Direction requires an EONID. **Clear Filters** reruns a basic EONID query if the EONID field is filled, and returns to the initial canvas when it is empty.

Use **+** on a Rule card to open its available Source Groups, Destination Groups, and Associated Flow. The section controls close each branch independently. Group and Flow cards with expandable relationships use the same controls for direct members and previous versions. The detail buttons show the same expansion state. A relationship link in the detail panel opens the relevant branch when needed and selects the card in that branch. If you collapse the selected card's branch, details move to the nearest visible parent. Use **Back** to return to an earlier detail and its selected card. Links to objects outside the current graph can open details without adding cards to the graph.

A recorded previous Flow ID with no history edge is displayed with a history-unavailable message. Amber dashed edges identify unconfirmed composite Flow references. Rule Status reflects the snapshot. **Active** indicates a rule was applied when exported, and **Pending Implementation** indicates it was awaiting implementation. Flow status is displayed as recorded. Live connectivity remains unverified.

Rule details show the requestor, contact group, services, expiry, and business justification. Flow details show the recorded SecDesign case and reviewer account, endpoint information, services, expiry, and business justification. Flow history and direct Rule references have their own sections. **Full Node Record** contains every original property, including the generic ticket ID.

Snapshot time is shown only when an explicit, consistent RFC 3339 snapshot/export timestamp is available. The Owner's initial authorized FW03 integration is partially verified. Validation of this update uses fictional data. The Owner will verify the updated views with the authorized export.

## Files

- `main.go` starts the service and embeds the browser assets.
- `graph.go` loads, validates, and queries the in-memory graph.
- `api.go` handles HTTP routes and JSON responses.
- `search_test.go` covers search validation, results, and direct edge types using fictional records.
- `web/` holds the English UI and vendored D3.js.
- `fixtures/overview/` contains fictional EONIDs, applications, rules, flows, and groups, including a documentation-only IP address.

D3.js is pinned to 7.9.0 under the ISC License. `web/js/vendor/d3.min.js` and `web/js/vendor/LICENSE` are copied from the public D3 distribution, with no runtime CDN requests. [D3 7.9.0 release](https://github.com/d3/d3/releases/tag/v7.9.0) · [D3 7.9.0 distribution](https://registry.npmjs.org/d3/-/d3-7.9.0.tgz)

- `d3.min.js` SHA-256 `f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539`
- `LICENSE` SHA-256 `3e6849627f74ff73c257a3ae1efb574015d94fc1035c05ec3c15805165efcbc4`
