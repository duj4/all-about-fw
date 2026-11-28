"use strict";

const byId = (id) => document.getElementById(id);
const form = byId("search-form");
const controls = form.elements;
const filtersPanel = byId("filters");
const details = byId("details");
const detailBody = byId("detail-body");
const view = graphView(byId("relationship-graph"), showDetails, drillDown);
const stackedWorkspace = matchMedia("(max-width: 960px)");
const pageSize = 16;
const detailCache = new Map();

let result = null;
let overview = null;
let relation = null;
let mode = "overview";
let allRules = [];
let matchingRules = new Set();
let page = 0;
let base = { nodes: [], edges: [] };
let visibleNodes = new Set();
let expansionState;
let submitted;
let searchRequest;
let detailRequest;
let selected = "";
let selectedTrigger = null;
let detailHistory = [];
let shownDetail = null;

async function getJSON(path, params, signal) {
  const suffix = params ? `?${new URLSearchParams(params)}` : "";
  const response = await fetch(`/api/v1/${path}${suffix}`, { signal });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error?.message || "The request failed.");
    error.code = data.error?.code;
    throw error;
  }
  return data;
}

async function loadMetadata() {
  try {
    const metadata = await getJSON("metadata");
    const counts = `${metadata.nodeCount.toLocaleString()} nodes · ${metadata.edgeCount.toLocaleString()} edges`;
    const name = metadata.synthetic ? "Synthetic fixture" : "Loaded dataset";
    byId("dataset").textContent = `${name} · ${counts}`;
    if (metadata.snapshotTimestamp) byId("dataset").title = `Exported ${metadata.snapshotTimestamp}`;
    const statusFilter = byId("rule-status");
    metadata.ruleStatuses.forEach((status) => statusFilter.add(new Option(status, status)));
    if (metadata.synthetic && metadata.exampleEonid) {
      const demo = byId("demo");
      demo.hidden = false;
      demo.addEventListener("click", () => {
        form.reset();
        controls.eonid.value = metadata.exampleEonid;
        form.requestSubmit();
      });
    }
  } catch {
    byId("dataset").textContent = "Dataset metadata unavailable";
  }
}

function showMessage(title, text) {
  byId("message-title").textContent = title;
  byId("message-text").textContent = text;
  byId("canvas-message").hidden = false;
}

function validEONID(value) {
  return value !== "" && !/^\p{White_Space}|\p{White_Space}$|\p{Cc}/u.test(value);
}

function submitForm() {
  const fields = new URLSearchParams();
  for (const [key, value] of new FormData(form)) {
    if (value.trim() || (key === "eonid" && value)) fields.set(key, value);
  }
  if (!validEONID(fields.get("eonid") ?? "")) {
    controls.eonid.setCustomValidity("Enter an EONID without surrounding whitespace or control characters.");
    controls.eonid.reportValidity();
    return;
  }
  search(fields);
}

controls.eonid.addEventListener("input", () => controls.eonid.setCustomValidity(""));
form.addEventListener("submit", (event) => {
  event.preventDefault();
  submitForm();
});
for (const name of ["direction", "status"]) {
  controls[name].addEventListener("change", () => {
    const eonid = controls.eonid.value;
    if (!validEONID(eonid) || submitted?.get("eonid") !== eonid) return;
    const fields = new URLSearchParams(submitted);
    if (controls[name].value) fields.set(name, controls[name].value);
    else fields.delete(name);
    search(fields, mode);
  });
}
byId("clear-filters").addEventListener("click", () => {
  controls.direction.value = "all";
  for (const name of ["status", "ruleId", "flowId", "group"]) controls[name].value = "";
  if (validEONID(controls.eonid.value)) submitForm();
});

function toggleFilters(open) {
  filtersPanel.hidden = !open;
  byId("show-filters").hidden = open;
  byId(open ? "hide-filters" : "show-filters").focus({ preventScroll: !open });
}

byId("hide-filters").addEventListener("click", () => toggleFilters(false));
byId("show-filters").addEventListener("click", () => toggleFilters(true));

function queryContext(eonid, { direction, status, ruleId, flowId, group }) {
  const directionLabel = { inbound: "Inbound", outbound: "Outbound" }[direction];
  return [
    `EONID ${eonid}`, directionLabel, status,
    ruleId && `Rule ${ruleId}`, flowId && `Flow ${flowId}`, group && `Group ${group}`,
  ].filter(Boolean).join(" · ");
}

async function search(fields, preferredMode = "overview") {
  searchRequest?.abort();
  const request = new AbortController();
  searchRequest = request;
  submitted = fields;
  const eonid = fields.get("eonid");
  result = null;
  overview = null;
  relation = null;
  allRules = [];
  mode = fields.has("ruleId") ? "rule" : preferredMode;
  page = 0;
  loadPage();
  byId("query-summary").hidden = true;
  byId("query-context").textContent = queryContext(eonid, Object.fromEntries(fields));
  showMessage("Searching the dataset", "Checking direct source and destination rule relationships.");
  try {
    const found = await getJSON("search", fields, request.signal);
    if (searchRequest !== request) return;
    result = found;
    allRules = result.nodes.filter((node) => node.type === "RULE").map((node) => node.id);
    overview = buildOverview(result);
    byId("query-context").textContent = queryContext(result.eonid, result.filters);
    byId("rule-count").textContent = result.ruleCount;
    byId("inbound-count").textContent = result.inbound;
    byId("outbound-count").textContent = result.outbound;
    byId("query-summary").hidden = false;
    if (result.ruleCount === 0) {
      showMessage("No matching rules", "This EONID is present in the loaded dataset. Try clearing filters or changing direction.");
    } else {
      byId("canvas-message").hidden = true;
      loadPage();
    }
  } catch (error) {
    if (searchRequest !== request) return;
    showMessage(error.code === "eonid_not_found" ? "EONID not found" : "Search could not be completed", error.message);
  }
}

function switchView(nextMode) {
  if (!result?.ruleCount || mode === nextMode) return;
  mode = nextMode;
  page = 0;
  loadPage();
}

function drillDown(selectedRelation) {
  relation = selectedRelation;
  switchView("rule");
  byId("rule-view").focus({ preventScroll: true });
}

function loadPage() {
  base = { nodes: [], edges: [] };
  matchingRules = mode === "rule" && relation ? relation.ruleIds : new Set(allRules);
  const hasResults = Boolean(result?.ruleCount);
  const total = matchingRules.size;
  if (mode === "rule" && total > 0) {
    const ruleIds = new Set([...matchingRules].slice(page * pageSize, (page + 1) * pageSize));
    const edges = result.edges.filter((edge) => ruleIds.has(edge.source) || ruleIds.has(edge.target));
    const visibleIds = new Set(ruleIds);
    edges.forEach((edge) => { visibleIds.add(edge.source); visibleIds.add(edge.target); });
    base = { nodes: result.nodes.filter((node) => visibleIds.has(node.id)), edges };
  }
  byId("view-bar").hidden = !hasResults;
  byId("overview-view").setAttribute("aria-pressed", String(mode === "overview"));
  byId("rule-view").setAttribute("aria-pressed", String(mode === "rule"));
  byId("overview-legend").hidden = mode !== "overview" || !hasResults;
  byId("overview-hint").hidden = byId("overview-legend").hidden;
  byId("rule-legend").hidden = mode !== "rule" || !hasResults;
  byId("relation-context").hidden = !(mode === "rule" && relation);
  byId("relation-context").textContent = relation ? `${relationTitle(relation)} · ${total} of ${result.ruleCount} matching rules` : "";
  byId("all-rules").hidden = byId("relation-context").hidden;
  const unresolved = overview?.unresolved.ruleIds.size ?? 0;
  byId("unresolved-rules").hidden = mode !== "overview" || !unresolved;
  byId("unresolved-rules").textContent = `Inspect unresolved endpoints (${unresolved})`;
  byId("canvas-controls").hidden = !hasResults;
  byId("paging").hidden = mode !== "rule" || total <= pageSize;
  byId("previous-page").disabled = page === 0;
  byId("next-page").disabled = (page + 1) * pageSize >= total;
  byId("page-label").textContent = `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, total)} of ${total} rules`;
  resetGraph();
}

function resetGraph() {
  closeDetails();
  for (const { controller } of expansionState?.requests.values() ?? []) controller.abort();
  expansionState = { opened: new Map(), pending: new Map(), data: new Map(), requests: new Map() };
  renderGraph(true);
}

function renderGraph(reset = false) {
  const { opened, pending, data } = expansionState;
  const layout = mode === "overview" && result?.ruleCount
    ? layoutOverview(overview)
    : layoutGraph(base, opened, data);
  visibleNodes = layout.visible;
  for (const state of [opened, pending]) {
    for (const id of state.keys()) {
      if (!visibleNodes.has(id)) state.delete(id);
    }
  }
  view.render(layout, { reset, eonid: result?.eonid });
}

function closeDetails(restoreFocus = false) {
  detailRequest?.abort();
  detailRequest = null;
  details.hidden = true;
  selected = "";
  shownDetail = null;
  detailHistory = [];
  view.closeDetail(restoreFocus);
  if (restoreFocus) {
    const trigger = selectedTrigger?.isConnected ? selectedTrigger : byId("fit-view");
    trigger.focus({ preventScroll: true });
    if (stackedWorkspace.matches) byId("relationship-graph").scrollIntoView({ block: "nearest" });
  }
  selectedTrigger = null;
}

function showDetails(id, trigger, key) {
  detailHistory = [];
  selectedTrigger = trigger;
  openDetail(id, key);
}

function followRelation(id) {
  if (selected === id) return;
  detailHistory.push(selected);
  openDetail(id);
  byId("detail-heading").focus({ preventScroll: true });
}

async function openDetail(id, key) {
  detailRequest?.abort();
  const request = new AbortController();
  detailRequest = request;
  selected = id;
  shownDetail = null;
  const opening = details.hidden;
  if (opening) view.saveViewport();
  details.hidden = false;
  view.focusDetail(id, key, opening);
  byId("back-details").hidden = detailHistory.length === 0;
  details.scrollTop = 0;
  if (opening && stackedWorkspace.matches) details.scrollIntoView({ block: "nearest" });
  const cached = detailCache.get(id);
  if (cached) {
    shownDetail = cached;
    renderDetail(cached);
    return;
  }
  byId("detail-heading").textContent = "Loading details…";
  byId("detail-type").textContent = "";
  byId("detail-id").textContent = "";
  detailBody.replaceChildren();
  try {
    const data = await getJSON("nodes", { id }, request.signal);
    if (detailRequest !== request) return;
    data.related = new Map(data.relatedNodes.map((node) => [node.id, node]));
    detailCache.set(id, data);
    shownDetail = data;
    renderDetail(data);
  } catch (error) {
    if (detailRequest === request) detailBody.textContent = error.message;
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function section(title, ...contents) {
  const box = element("section", "", "detail-section");
  box.append(element("h4", title, "detail-heading"), ...contents.filter(Boolean));
  return box;
}

function fields(entries, showMissing = false) {
  const list = element("dl", "", "detail-fields");
  for (const [label, value] of entries) {
    const text = firstText(value);
    if (text || showMissing) list.append(element("dt", label), element("dd", text || "—"));
  }
  return list.childElementCount ? list : null;
}

function endpoints(edges, data) {
  return edges.map((edge) => ({ edge, node: data.related.get(edge.source === data.node.id ? edge.target : edge.source) }));
}

function relationshipList(items, { describe, keepTypes = false, label = ({ node }) => nodeLabels(node) } = {}) {
  if (!items.length) return null;
  const list = element("ul", "", "detail-relationships");
  const seen = new Set();
  for (const { edge, node } of items) {
    const key = JSON.stringify([node.id, keepTypes && edge.type]);
    if (seen.has(key)) continue;
    seen.add(key);
    const labels = label({ edge, node });
    const li = element("li");
    const button = element("button", "", "relationship-link");
    button.type = "button";
    button.append(element("strong", labels.detailTitle || labels.title),
      ...(labels.sub && !labels.detailTitle ? [element("span", labels.sub, "relationship-meta")] : []));
    button.addEventListener("click", () => followRelation(node.id));
    li.append(button);
    const note = describe?.(edge);
    if (note) li.append(element("p", note, "relationship-meta"));
    if (node.type === "RULE" && !matchingRules.has(node.id)) {
      li.append(element("p", "Outside current results", "relationship-meta outside-results"));
    }
    list.append(li);
  }
  return list;
}

function expansionButton(id, key, label) {
  if (!visibleNodes.has(id)) return null;
  const open = expansionState.opened.get(id)?.has(key) ?? false;
  const busy = expansionState.pending.get(id)?.has(key) ?? false;
  const button = element("button", busy ? `Loading ${label}…` : `${open ? "Collapse" : "Expand"} ${label}`, "detail-action");
  button.type = "button";
  button.dataset.branch = key;
  button.setAttribute("aria-disabled", String(busy));
  button.setAttribute("aria-expanded", String(open));
  button.addEventListener("click", () => toggleExpansion(id, key));
  return button;
}

function ruleDetail(data) {
  const { node, relationships } = data;
  const props = node.properties ?? {};
  const labels = nodeLabels(node);
  const status = firstText(props.status, props.ruleStatus);
  const statusNote = {
    active: "Applied in this snapshot. Live connectivity is unverified.",
    "pending implementation": "Awaiting implementation at export.",
  }[labels.status];
  const business = fields([
    ["Ticket ID", props.ticketId], ["Rule type", props.type],
    ["Business justification", firstText(props.businessJustifications, props.businessJustification)],
    ...[
      ["Environment", props.environment], ["Requestor", firstText(props.requestor, props.requester)],
      ["Source security zone", props.sourceSecurityZone], ["Destination security zone", props.destinationSecurityZone],
    ].filter(([, value]) => firstText(value)),
  ], true);
  const byType = (type) => endpoints(relationships.filter((edge) => edge.type === type), data);
  const sections = ruleBranches.map(({ key, label, types, lane }) => {
    const items = endpoints(relationships.filter((edge) => types.includes(edge.type)), data);
    const action = items.length && expansionButton(node.id, key, label);
    const list = relationshipList(items, {
      keepTypes: lane === 1,
      describe: (edge) => edge.type === candidateFlow ? "Unconfirmed composite flow reference" : "",
    });
    if (lane === 1) {
      return section(label, list || element("p", "No flow reference is recorded.", "detail-empty"), action);
    }
    const source = lane === 0;
    const apps = relationshipList(byType(source ? sourceRule : ruleDestination), {
      label: ({ node: app }) => endpointLabel(app, node, source ? "source" : "destination"),
    });
    return section(source ? "Source" : "Destination",
      apps || element("p", "No application is recorded.", "detail-empty"),
      element("h5", label, "detail-subheading"),
      list || element("p", "No groups are recorded.", "detail-empty"), action);
  });
  return [
    section("Rule Information", fields([["Rule ID", labels.title.slice(5)], ["Status", status],
      ["Service / Port", ruleServices(props)]], true),
    statusNote && element("p", statusNote, "detail-note")),
    ...sections,
    section("Additional Information", business),
  ];
}

function deletedValue(value) {
  if (value === 0 || value === "0") return "No";
  if (value === 1 || value === "1") return "Yes";
  return "Unknown";
}

function groupDetail(data) {
  const { node, relationships } = data;
  const props = node.properties ?? {};
  const members = endpoints(relationships.filter((edge) => edge.source === node.id && memberTypes.includes(edge.type)), data);
  const usage = (type, label) => {
    const items = endpoints(relationships.filter((edge) => edge.target === node.id && edge.type === type), data);
    const count = new Set(items.map(({ node: rule }) => rule.id)).size;
    return [element("h5", `${label} (${count})`, "detail-subheading"), relationshipList(items)];
  };
  const recorded = fields([["Recorded IP addresses", props.ipAddresses], ["Previous IP addresses", props.previousIpAddresses]]);
  const missingAddresses = firstText(props.ipAddresses) && !members.some(({ node }) => node.type !== "GROUP");
  return [
    section("Group Properties", fields([
      ["Group Name", firstText(props.name, props.groupName, props.displayName)],
      ["Group ID", firstText(props.id, node.id.replace(/^group:/, ""))], ["EONID", props.eonid],
      ["Environment", props.environment], ["Region", props.region], ["Domain", firstText(props.userInputDomain, props.domain)],
      ["Zone", firstText(props.userInputZone, props.zone)], ["Status", props.status], ["Type", props.type],
      ["Deleted", deletedValue(props.isDeleted)], ["Ticket ID", props.ticketId],
    ], true)),
    section("Direct Members",
      relationshipList(members, { describe: (edge) => relationLabels[edge.type] }) ||
        element("p", "No direct members are recorded in the loaded graph.", "detail-empty"),
      members.length && expansionButton(node.id, "members", "direct members"),
      missingAddresses && element("p", "The loaded graph has no direct IP, CIDR, or IP range edges for the recorded addresses.", "detail-note detail-warning")),
    section("Referenced by Rules", ...usage(sourceGroup, "Used as Source Group"),
      ...usage(destinationGroup, "Used as Destination Group")),
    ...(recorded ? [section("Recorded Addresses", recorded)] : []),
  ];
}

function otherDetail(data) {
  const { node, relationships } = data;
  const props = node.properties ?? {};
  const body = [];
  if (node.type === "APPLICATION") {
    const eonid = applicationEONID(node);
    const names = applicationNames(props);
    const contextual = mode === "overview" && overview?.apps.get(eonid)?.recorded;
    body.push(fields([["EONID", eonid], ["Observed names", names.join("\n")],
      ["Name conflicts", props.nameConflicts]]));
    if (contextual?.size) body.push(section("Names in matching rules", element("p", [...contextual].sort().join("\n"), "detail-names")));
  }
  if (node.type === "FLOW") {
    const history = relationships.filter((edge) => edge.source === node.id && edge.type === previousFlow);
    const recorded = firstText(props.oldFlowid, props.previousFlowId);
    body.push(section("Flow Information", fields([
      ["Service / Port", nodeLabels(node).sub], ["Status", props.status], ["Ticket ID", props.ticketId],
      ["Previous Flow ID", recorded], ["Business justification", props.businessJustification],
    ])));
    for (const [role, type, title] of [["source", sourceFlow, "Source"], ["destination", flowDestination, "Destination"]]) {
      const apps = endpoints(relationships.filter((edge) => edge.type === type), data);
      const recordedEONID = firstText(props[`${role}Eonid`], props[`${role}EONID`]);
      const eonids = [...new Set(apps.map(({ node: app }) => applicationEONID(app)))];
      const eonid = recordedEONID || eonids.join(", ");
      const names = new Set(apps.filter(({ node: app }) => applicationEONID(app) === eonid)
        .flatMap(({ node: app }) => applicationNames(app.properties ?? {})));
      const fallbackName = names.size > 1 ? "Multiple names" : names.values().next().value;
      body.push(section(title, fields([["EONID", eonid],
        ["Application name", endpointName(node, role) || fallbackName],
        ["Security zone", props[`${role}SecurityZone`]]], true)));
    }
    body.push(section("Flow History",
      relationshipList(endpoints(history, data)) || element("p", recorded
        ? "The graph has no relationship for the recorded previous Flow ID."
        : "No previous version is recorded.", "detail-empty"),
      history.length && expansionButton(node.id, "history", "previous flow")));
  }
  const rest = relationships.filter((edge) => node.type !== "FLOW" || edge.type !== previousFlow || edge.source !== node.id);
  if (rest.length) {
    body.push(section("Direct Relationships", relationshipList(endpoints(rest, data), {
      describe: (edge) => relationLabels[edge.type],
      keepTypes: true,
      label: ({ edge, node: related }) => node.type === "FLOW" && related.type === "APPLICATION"
        ? endpointLabel(related, node, edge.type === sourceFlow ? "source" : "destination") : nodeLabels(related),
    })));
  }
  return body.filter(Boolean);
}

function renderDetail(data, branch, error) {
  const { node } = data;
  const { title, detailTitle = title, sub } = nodeLabels(node);
  byId("detail-heading").textContent = node.type === "APPLICATION" ? `EONID ${applicationEONID(node)}` : detailTitle;
  byId("detail-type").textContent = typeLabels[node.type];
  byId("detail-id").textContent = node.type === "GROUP" ? sub : "";
  const body = node.type === "RULE" ? ruleDetail(data) : node.type === "GROUP" ? groupDetail(data) : otherDetail(data);
  const raw = element("details", "", "detail-section");
  raw.open = detailBody.querySelector(".detail-json")?.parentElement.open && branch !== undefined;
  raw.append(element("summary", "Full Node Record", "detail-heading"),
    element("pre", JSON.stringify(node, null, 2), "detail-json"));
  const focused = detailBody.querySelector(":focus")?.dataset.branch;
  const scroll = details.scrollTop;
  detailBody.replaceChildren(...body, raw);
  const action = branch && detailBody.querySelector(`[data-branch="${branch}"]`);
  if (error && action) {
    const message = element("p", error.message, "detail-note detail-warning");
    message.setAttribute("role", "alert");
    action.after(message);
  }
  if (focused === branch) action?.focus({ preventScroll: true });
  details.scrollTop = scroll;
}

function getExpansion(state, id) {
  const existing = state.requests.get(id);
  if (existing) return existing.done;
  const controller = new AbortController();
  const done = getJSON("expand", { nodeId: id }, controller.signal).then(({ nodes, edges }) => {
    const data = {
      nodes: new Map(nodes.map((node) => [node.id, node])),
      edges: edges.filter((edge) => edge.source === id && edge.type !== ruleDestination),
    };
    state.data.set(id, data);
  }).finally(() => state.requests.delete(id));
  state.requests.set(id, { controller, done });
  return done;
}

async function toggleExpansion(id, key) {
  const state = expansionState;
  let opened = state.opened.get(id);
  if (!opened) state.opened.set(id, opened = new Set());
  if (opened.delete(key)) {
    renderGraph();
    renderDetail(shownDetail, key);
    return;
  }
  let pending = state.pending.get(id);
  if (!pending) state.pending.set(id, pending = new Set());
  if (pending.has(key)) return;
  if (state.data.has(id)) {
    opened.add(key);
    renderGraph();
    renderDetail(shownDetail, key);
    return;
  }

  pending.add(key);
  renderDetail(shownDetail, key);
  let failure;
  try {
    await getExpansion(state, id);
  } catch (error) {
    failure = error;
  }
  if (expansionState !== state || state.pending.get(id) !== pending || !visibleNodes.has(id)) return;
  pending.delete(key);
  if (!failure) {
    opened.add(key);
    renderGraph();
  }
  if (selected === id && shownDetail) renderDetail(shownDetail, key, failure);
}

byId("back-details").addEventListener("click", () => {
  openDetail(detailHistory.pop());
  byId("detail-heading").focus({ preventScroll: true });
});
byId("close-details").addEventListener("click", () => closeDetails(true));
byId("overview-view").addEventListener("click", () => switchView("overview"));
byId("rule-view").addEventListener("click", () => switchView("rule"));
byId("all-rules").addEventListener("click", () => {
  relation = null;
  page = 0;
  loadPage();
  byId("rule-view").focus({ preventScroll: true });
});
byId("unresolved-rules").addEventListener("click", () => drillDown(overview.unresolved));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !details.hidden) closeDetails(true);
});
byId("fit-view").addEventListener("click", () => view.fit());
byId("reset-graph").addEventListener("click", resetGraph);
byId("zoom-in").addEventListener("click", () => view.scale(1.25));
byId("zoom-out").addEventListener("click", () => view.scale(.8));
byId("previous-page").addEventListener("click", () => { page -= 1; loadPage(); });
byId("next-page").addEventListener("click", () => { page += 1; loadPage(); });
loadMetadata();
