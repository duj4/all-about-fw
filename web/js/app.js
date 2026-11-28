"use strict";

const byId = (id) => document.getElementById(id);
const form = byId("search-form");
const controls = form.elements;
const filtersPanel = byId("filters");
const details = byId("details");
const detailBody = byId("detail-body");
const view = graphView(byId("relationship-graph"), showDetails, drillDown, nodeControl, toggleBranches);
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
let graphLayout;
let visiblePoints = new Map();
let expansionState;
let submitted;
let searchRequest;
let detailRequest = 0;
let navigationVersion = 0;
let selected = null;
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
  expansionState?.controller.abort();
  expansionState = {
    controller: new AbortController(),
    branches: new Map(), data: new Map(), requests: new Map(), detailRequests: new Map(),
  };
  showExpansionError();
  renderGraph({ reset: true });
}

function renderGraph({ reset = false, collapseAll = false, anchorKey } = {}) {
  const state = expansionState;
  const previous = visiblePoints;
  graphLayout = mode === "overview" && result?.ruleCount
    ? layoutOverview(overview)
    : layoutGraph(base, (owner, branch) => state.branches.get(owner)?.get(branch)?.open, state.data);
  visiblePoints = new Map(graphLayout.points.map((point) => [point.key, point]));
  for (const key of state.branches.keys()) {
    if (!visiblePoints.has(key)) state.branches.delete(key);
  }
  byId("collapse-all").disabled = !state.branches.size;
  view.render(graphLayout, { reset, keepScale: collapseAll, anchorKey, eonid: result?.eonid });
  reconcileDetails(previous, collapseAll);

  // Search only returns access edges. Read the direct relationships to discover
  // which cards have expandable branches before offering controls.
  for (const { node } of graphLayout.points) {
    if (expandableBranches[node.type] && !detailCache.has(node.id) && !state.detailRequests.has(node.id)) {
      requestNode(state, node.id).catch(() => {});
    }
  }
}

function reconcileDetails(previous, collapseAll) {
  if (!selected) return;
  const current = (entry) => {
    if (entry.key === undefined) return entry;
    const old = previous.get(entry.key);
    const point = old && replacementPoint(old, visiblePoints, entry.ruleId);
    return point && selectionFor(point, entry.ruleId);
  };
  const visibleParent = (entry) => {
    let point = previous.get(entry.key)?.parent;
    while (point) {
      const visible = visiblePoints.get(point.key);
      if (visible) return selectionFor(visible);
      point = point.parent;
    }
  };
  let target = current(selected);
  if (collapseAll && selected.key === undefined) {
    target = undefined;
    while (detailHistory.length && !target) {
      const entry = detailHistory.pop();
      if (entry.key !== undefined) target = current(entry) || visibleParent(entry);
    }
  } else if (!target) {
    target = visibleParent(selected);
  }
  detailHistory = detailHistory.map(current).filter(Boolean);
  if (!target) {
    closeDetails(true, !collapseAll);
  } else if (!sameSelection(target, selected)) {
    navigationVersion++;
    openDetail(target, false);
  } else {
    selected = target;
    updateBack();
    if (shownDetail) renderDetail(shownDetail, true);
  }
}

function selectionFor(point, ruleId) {
  return { node: point.node, key: point.key, ruleId };
}

function sameSelection(a, b) {
  return a && b && a.node.id === b.node.id && a.key === b.key;
}

function updateBack() {
  while (sameSelection(detailHistory.at(-1), selected)) detailHistory.pop();
  const previous = detailHistory.at(-1);
  const button = byId("back-details");
  button.hidden = !previous;
  if (previous) {
    const { node } = previous;
    const labels = nodeLabels(node);
    const label = node.type === "GROUP" ? labels.sub || labels.title
      : node.type === "APPLICATION" ? `EONID ${applicationEONID(node)}` : labels.detailTitle || labels.title;
    button.textContent = `← Back to ${label}`;
  }
}

function closeDetails(restoreFocus = false, restoreViewport = restoreFocus) {
  const selection = selected;
  detailRequest++;
  navigationVersion++;
  details.hidden = true;
  selected = null;
  shownDetail = null;
  detailHistory = [];
  view.closeDetail(restoreViewport);
  if (restoreFocus) {
    const card = selection?.key !== undefined &&
      byId("relationship-graph").querySelector(`[data-node-key="${CSS.escape(selection.key)}"]`);
    const trigger = card || (selectedTrigger?.isConnected ? selectedTrigger : byId("fit-view"));
    trigger.focus({ preventScroll: true });
    if (stackedWorkspace.matches) byId("relationship-graph").scrollIntoView({ block: "nearest" });
  }
  selectedTrigger = null;
}

function showDetails(point, trigger) {
  selectedTrigger = trigger;
  navigate(selectionFor(point));
}

function navigate(target) {
  navigationVersion++;
  if (sameSelection(selected, target)) return;
  const ancestors = [];
  for (let parent = visiblePoints.get(target.key)?.parent; parent; parent = parent.parent) {
    ancestors.unshift(selectionFor(parent));
  }
  if (selected) {
    detailHistory.push(selected);
    const parentIndex = ancestors.findIndex((entry) => sameSelection(entry, selected));
    if (parentIndex !== -1) detailHistory.push(...ancestors.slice(parentIndex + 1));
  } else {
    detailHistory.push(...ancestors);
  }
  openDetail(target);
}

function branchRoot(point) {
  while (point?.parent) point = point.parent;
  return point;
}

function linkedPoint(owner, node, edge) {
  const connection = owner && graphLayout.links.find(({ edge: link, a, b }) =>
    link.id === edge.id && (a.key === owner.key || b.key === owner.key));
  if (connection) return connection.a.key === owner.key ? connection.b : connection.a;
  if (node.type === "RULE") return visiblePoints.get(node.id);
  if (node.type !== "APPLICATION") return;

  // Flow endpoint records can use applications already drawn for their Rule.
  if (owner && (edge.type === sourceFlow || edge.type === flowDestination)) {
    const rule = branchRoot(owner);
    const endpoint = graphLayout.links.find(({ edge: access, a, b }) => edge.type === sourceFlow
      ? access.type === sourceRule && b === rule && a.node.id === node.id
      : access.type === ruleDestination && a === rule && b.node.id === node.id);
    if (endpoint) return edge.type === sourceFlow ? endpoint.a : endpoint.b;
  }
  const applications = graphLayout.points.filter((point) => point.node.id === node.id);
  if (applications.length === 1) return applications[0];
}

async function followRelation(node, edge) {
  const version = ++navigationVersion;
  const owner = visiblePoints.get(selected.key);
  let target = linkedPoint(owner, node, edge);
  const branch = owner && edge.source === owner.node.id &&
    expandableBranches[owner.node.type]?.find(({ types }) => types.includes(edge.type));
  if (branch && !target) {
    for (let ancestor = owner; ancestor; ancestor = ancestor.parent) {
      if (ancestor.node.id === node.id) {
        target = ancestor;
        break;
      }
    }
    if (!target) {
      await expandBranches(owner, [branch.key], () => navigationVersion === version);
      if (navigationVersion !== version) return;
      target = visiblePoints.get(relatedPointKey(owner, branch.key, node.id));
      if (!target) return;
    }
  }
  const root = branchRoot(owner);
  const ruleId = target?.ruleIds?.has(root?.key) ? root.key : undefined;
  navigate(target ? selectionFor(target, ruleId) : { node });
  byId("detail-heading").focus({ preventScroll: true });
}

function requestNode(state, id) {
  const pending = state.detailRequests.get(id);
  if (pending) return pending;
  const request = getJSON("nodes", { id }, state.controller.signal).then((data) => {
    data.related = new Map(data.relatedNodes.map((node) => [node.id, node]));
    if (expansionState === state) {
      detailCache.set(id, data);
      if (expandableBranches[data.node.type]) view.updateControls();
    }
    return data;
  }).finally(() => state.detailRequests.delete(id));
  state.detailRequests.set(id, request);
  return request;
}

async function openDetail(target, reveal = true) {
  const request = ++detailRequest;
  const { node: { id }, key } = target;
  selected = target;
  shownDetail = null;
  const opening = details.hidden;
  if (opening) view.saveViewport();
  details.hidden = false;
  view.focusDetail(key, target.ruleId, opening, reveal);
  updateBack();
  const scope = byId("detail-scope");
  scope.hidden = key !== undefined;
  scope.textContent = target.node.type === "RULE" && matchingRules.has(id)
    ? "Outside current graph" : "Outside current results";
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
    const data = await requestNode(expansionState, id);
    if (detailRequest !== request) return;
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
    const content = value instanceof Node ? value : firstText(value);
    if (content || showMissing) {
      const entry = element("dd");
      entry.append(content || "—");
      list.append(element("dt", label), entry);
    }
  }
  return list.childElementCount ? list : null;
}

function endpoints(edges, data) {
  return edges.map((edge) => ({ edge, node: data.related.get(edge.source === data.node.id ? edge.target : edge.source) }));
}

function relationshipButton(node, edge, labels) {
  const button = element("button", "", "relationship-link");
  button.type = "button";
  button.dataset.edgeId = edge.id;
  button.append(element("strong", labels.detailTitle || labels.title),
    ...(labels.sub && !labels.detailTitle ? [element("span", labels.sub, "relationship-meta")] : []));
  button.addEventListener("click", () => followRelation(node, edge));
  return button;
}

function relationshipList(items, { describe, keepTypes = false } = {}) {
  if (!items.length) return null;
  const list = element("ul", "", "detail-relationships");
  const seen = new Set();
  for (const { edge, node } of items) {
    const key = JSON.stringify([node.id, keepTypes && edge.type]);
    if (seen.has(key)) continue;
    seen.add(key);
    const li = element("li");
    li.append(relationshipButton(node, edge, nodeLabels(node)));
    const note = describe?.(edge);
    if (note) li.append(element("p", note, "relationship-meta"));
    if (node.type === "RULE" && !matchingRules.has(node.id)) {
      li.append(element("p", "Outside current results", "relationship-meta outside-results"));
    }
    list.append(li);
  }
  return list;
}

function endpointFields(data, role, type) {
  const { node, relationships } = data;
  const props = node.properties ?? {};
  const name = endpointName(node, role);
  const eonid = firstText(props[`${role}Eonid`], props[`${role}EONID`]);
  const apps = new Map(endpoints(relationships.filter((edge) => edge.type === type), data)
    .map((item) => [item.node.id, item]));
  const entries = [];
  const add = (application, id) => {
    const pair = [["Application", application], ["EONID", id]];
    entries.push(...(node.type === "FLOW" ? pair.reverse() : pair));
  };
  if (!apps.size || (eonid && ![...apps.values()].some(({ node: app }) => applicationEONID(app) === eonid))) {
    add(name, eonid);
  }
  for (const { node: app, edge } of apps.values()) {
    const appEonid = applicationEONID(app);
    const labels = !eonid || eonid === appEonid ? endpointLabel(app, node, role) : applicationLabel(app);
    add(relationshipButton(app, edge, { title: labels.title }), appEonid);
  }
  return entries;
}

function expansionButton(key, label) {
  const point = visiblePoints.get(selected.key);
  if (!point || !availableBranches(point).some((branch) => branch.key === key)) return null;
  const entry = expansionState.branches.get(point.key)?.get(key);
  const button = element("button", `${entry ? "Collapse" : "Expand"} ${label}`, "detail-action");
  button.type = "button";
  button.dataset.branch = key;
  button.setAttribute("aria-expanded", String(Boolean(entry?.open)));
  if (entry && !entry.open) button.setAttribute("aria-busy", "true");
  button.addEventListener("click", () => toggleBranches(point, key));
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
  const [source, destination, associatedFlow] = ruleBranches.map(({ key, label, types, lane }) => {
    const items = endpoints(relationships.filter((edge) => types.includes(edge.type)), data);
    const action = items.length && expansionButton(key, label);
    const list = relationshipList(items, {
      keepTypes: lane === 1,
      describe: (edge) => edge.type === candidateFlow ? "Unconfirmed composite flow reference" : "",
    });
    if (lane === 1) {
      return section(label, list || element("p", "No flow reference is recorded.", "detail-empty"), action);
    }
    const source = lane === 0;
    return section(source ? "Source" : "Destination",
      fields(endpointFields(data, source ? "source" : "destination", source ? sourceRule : ruleDestination), true),
      element("h5", label, "detail-subheading"),
      list || element("p", "No groups are recorded.", "detail-empty"), action);
  });
  return [
    section("Common Information", fields([
      ["Rule ID", props.id], ["Status", status],
      ["Requestor", props.requestor], ["Contact Group", props.contactGroup],
    ], true), statusNote && element("p", statusNote, "detail-note")),
    source, destination,
    section("Service", fields([
      ["Service / Port", ruleServices(props)], ["Expiry", props.expiryDate],
      ["Business Justification", props.businessJustifications],
    ], true)),
    associatedFlow,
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
      ["Deleted", deletedValue(props.isDeleted)],
    ], true)),
    section("Direct Members",
      relationshipList(members, { describe: (edge) => relationLabels[edge.type] }) ||
        element("p", "No direct members are recorded in the loaded graph.", "detail-empty"),
      members.length && expansionButton("members", "direct members"),
      missingAddresses && element("p", "The loaded graph has no direct IP, CIDR, or IP range edges for the recorded addresses.", "detail-note detail-warning")),
    section("Referenced by Rules", ...usage(sourceGroup, "Used as Source Group"),
      ...usage(destinationGroup, "Used as Destination Group")),
    ...(recorded ? [section("Recorded Addresses", recorded)] : []),
  ];
}

function flowDetail(data) {
  const { node, relationships } = data;
  const props = node.properties ?? {};
  const history = relationships.filter((edge) => edge.type === previousFlow && edge.source === node.id);
  const later = relationships.filter((edge) => edge.type === previousFlow && edge.target === node.id);
  const recorded = firstText(props.oldFlowid, props.previousFlowId);
  const rules = relationships.filter((edge) => edge.target === node.id &&
    (edge.type === flowReference || edge.type === candidateFlow));
  const endpoint = (title, role, type) => section(title, fields([
    ...endpointFields(data, role, type),
    ["Component Type", props[`${role}Component`]], ["Domain", props[`${role}PlantDomain`]],
    ["Security Zone", props[`${role}SecurityZone`]], ["Subnet Boundary", props[`${role}SubnetBoundary`]],
  ], true));
  return [
    section("Common Information", fields([
      ["Flow ID", props.flowid],
      ["SecDesign Ticket/Case ID", props.secarch_case_id],
      ["SecDesign Reviewer", props.assignedSecdesignReviewer], ["Status", props.status],
    ], true)),
    endpoint("Source", "source", sourceFlow), endpoint("Destination", "destination", flowDestination),
    section("Application Flow", fields([
      ["Service / Port", flowServices(props)], ["Expiry", props.expiryDate],
      ["Business Justification", props.businessJustification],
    ], true)),
    section("Flow History",
      fields([["Previous Flow ID", recorded]]),
      relationshipList(endpoints(history, data), { describe: () => "Previous Flow" }) ||
        element("p", recorded
          ? "The graph has no relationship for the recorded previous Flow ID."
          : "No previous version is recorded.", "detail-empty"),
      history.length && expansionButton("history", "previous flow"),
      later.length && element("h5", "Later versions", "detail-subheading"),
      relationshipList(endpoints(later, data))),
    section("Referenced by Rules", relationshipList(endpoints(rules, data), {
      describe: (edge) => edge.type === candidateFlow ? relationLabels[edge.type] : "",
      keepTypes: true,
    }) || element("p", "No direct Rule references are recorded.", "detail-empty")),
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
  if (relationships.length) {
    body.push(section("Direct Relationships", relationshipList(endpoints(relationships, data), {
      describe: (edge) => relationLabels[edge.type],
      keepTypes: true,
    })));
  }
  return body.filter(Boolean);
}

function renderDetail(data, preserve = false) {
  const { node } = data;
  const { title, detailTitle = title, sub } = nodeLabels(node);
  byId("detail-heading").textContent = node.type === "APPLICATION" ? `EONID ${applicationEONID(node)}` : detailTitle;
  byId("detail-type").textContent = typeLabels[node.type];
  byId("detail-id").textContent = node.type === "GROUP" ? sub : "";
  const renderers = { RULE: ruleDetail, GROUP: groupDetail, FLOW: flowDetail };
  const body = (renderers[node.type] || otherDetail)(data);
  const raw = element("details", "", "detail-section");
  raw.open = preserve && Boolean(detailBody.querySelector(".detail-json")?.parentElement.open);
  raw.append(element("summary", "Full Node Record", "detail-heading"),
    element("pre", JSON.stringify(node, null, 2), "detail-json"));
  const focused = preserve && detailBody.querySelector(":focus")?.dataset;
  const scroll = details.scrollTop;
  detailBody.replaceChildren(...body, raw);
  if (focused?.branch) {
    detailBody.querySelector(`[data-branch="${focused.branch}"]`)?.focus({ preventScroll: true });
  } else if (focused?.edgeId) {
    detailBody.querySelector(`[data-edge-id="${CSS.escape(focused.edgeId)}"]`)?.focus({ preventScroll: true });
  }
  details.scrollTop = scroll;
}

function availableBranches({ node }) {
  const branches = expandableBranches[node.type];
  if (!branches) return [];
  const edges = detailCache.get(node.id)?.relationships ?? expansionState.data.get(node.id)?.edges;
  return branches.filter(({ types }) => edges?.some((edge) => edge.source === node.id && types.includes(edge.type)));
}

function nodeControl(point) {
  const branches = availableBranches(point);
  if (!branches.length) return;
  const entries = expansionState.branches.get(point.key);
  const expanded = Boolean(entries && [...entries.values()].some(({ open }) => open));
  const pending = Boolean(entries && [...entries.values()].some(({ open }) => !open));
  const { title, sub } = nodeLabels(point.node);
  const name = point.node.type === "GROUP" ? sub || title : title;
  const label = point.node.type === "RULE" ? `branches for ${name}` : `${branches[0].label} for ${name}`;
  return { expanded, pending, label: `${expanded || pending ? "Collapse" : "Expand"} ${label}` };
}

function showExpansionError(message = "") {
  const status = byId("graph-action-status");
  status.textContent = message;
  status.hidden = !message;
}

function getExpansion(state, id) {
  const existing = state.requests.get(id);
  if (existing) return existing;
  const done = getJSON("expand", { nodeId: id }, state.controller.signal).then(({ nodes, edges }) => {
    const data = {
      nodes: new Map(nodes.map((node) => [node.id, node])),
      edges: edges.filter((edge) => edge.source === id && edge.type !== ruleDestination),
    };
    state.data.set(id, data);
  }).finally(() => state.requests.delete(id));
  state.requests.set(id, done);
  return done;
}

function removeBranch(state, ownerKey, key) {
  const entries = state.branches.get(ownerKey);
  entries.delete(key);
  if (!entries.size) state.branches.delete(ownerKey);
}

function toggleBranches(point, branch) {
  const state = expansionState;
  const entries = state.branches.get(point.key);
  showExpansionError();
  if (branch ? entries?.has(branch) : entries?.size) {
    if (branch) removeBranch(state, point.key, branch);
    else state.branches.delete(point.key);
    renderGraph({ anchorKey: point.key });
    return;
  }
  const keys = availableBranches(point).map(({ key }) => key);
  if (keys.length) expandBranches(point, branch ? [branch] : keys);
}

async function expandBranches(point, keys, isCurrent) {
  const state = expansionState;
  const { key, node: { id } } = point;
  let entries = state.branches.get(key);
  if (!entries) state.branches.set(key, entries = new Map());
  const additions = new Map();
  const ready = state.data.has(id) && !state.requests.has(id);
  for (const branch of keys) {
    const entry = entries.get(branch);
    if (entry) {
      if (entry.isCurrent) entry.isCurrent = isCurrent;
    } else {
      const intent = { open: ready, isCurrent };
      entries.set(branch, intent);
      additions.set(branch, intent);
    }
  }
  if (additions.size) renderGraph({ anchorKey: key });
  if (ready) return;

  let failure;
  try {
    await getExpansion(state, id);
  } catch (error) {
    failure = error;
  }
  if (expansionState !== state || state.branches.get(key) !== entries) return;
  let changed = false;
  let reportFailure = false;
  for (const [branch, intent] of additions) {
    if (entries.get(branch) !== intent) continue;
    const current = !intent.isCurrent || intent.isCurrent();
    if (failure || !current) {
      removeBranch(state, key, branch);
      reportFailure ||= Boolean(failure && current);
    } else {
      intent.open = true;
    }
    changed = true;
  }
  if (changed) {
    renderGraph({ anchorKey: key });
    if (reportFailure) showExpansionError(failure.message);
  }
}

byId("back-details").addEventListener("click", () => {
  if (!detailHistory.length) return;
  navigationVersion++;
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
byId("collapse-all").addEventListener("click", () => {
  if (!expansionState.branches.size) return;
  navigationVersion++;
  expansionState.branches.clear();
  showExpansionError();
  renderGraph({ collapseAll: true });
});
byId("reset-graph").addEventListener("click", resetGraph);
byId("zoom-in").addEventListener("click", () => view.scale(1.25));
byId("zoom-out").addEventListener("click", () => view.scale(.8));
byId("previous-page").addEventListener("click", () => { page -= 1; loadPage(); });
byId("next-page").addEventListener("click", () => { page += 1; loadPage(); });
loadMetadata();
