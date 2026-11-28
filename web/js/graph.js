"use strict";

const sourceRule = "APPLICATION_SOURCE_OF_RULE";
const ruleDestination = "RULE_TARGETS_APPLICATION";
const sourceFlow = "APPLICATION_SOURCE_OF_FLOW";
const flowDestination = "FLOW_TARGETS_APPLICATION";
const previousFlow = "FLOW_PREVIOUS_VERSION";
const candidateFlow = "RULE_CANDIDATE_FLOW_REFERENCE";
const sourceGroup = "RULE_USES_SOURCE_GROUP";
const destinationGroup = "RULE_USES_DESTINATION_GROUP";
const flowReference = "RULE_REFERENCES_FLOW";
const ruleBranches = [
  { key: "source-groups", label: "Source Groups", types: [sourceGroup], lane: 0 },
  { key: "destination-groups", label: "Destination Groups", types: [destinationGroup], lane: 2 },
  { key: "associated-flow", label: "Associated Flow", types: [flowReference, candidateFlow], lane: 1 },
];
const memberTypes = ["GROUP_CONTAINS_IP", "GROUP_CONTAINS_CIDR", "GROUP_CONTAINS_IP_RANGE", "GROUP_CONTAINS_GROUP"];
const expandableBranches = {
  RULE: ruleBranches,
  GROUP: [{ key: "members", label: "direct members", types: memberTypes }],
  FLOW: [{ key: "history", label: "previous flow", types: [previousFlow] }],
};
const graphLayoutWidth = 960;
const applicationLaneInset = 156;
const nodeWidth = 212;
const nodeHeight = 76;
const nodeGap = 100;
const flowOffset = 108;
const groupIndent = 48;
const groupOuterPadding = 27;
const groupInnerPadding = 11;

const typeLabels = {
  APPLICATION: "Application", RULE: "Rule", FLOW: "Flow", GROUP: "Group",
  IP: "IP", CIDR: "CIDR", IP_RANGE: "IP range",
};

const relationLabels = {
  [sourceRule]: "Source application",
  [ruleDestination]: "Destination application",
  [flowReference]: "Associated flow reference",
  [candidateFlow]: "Unconfirmed composite flow reference",
  [sourceGroup]: "Source group",
  [destinationGroup]: "Destination group",
  [sourceFlow]: "Application recorded as flow source",
  [flowDestination]: "Application recorded as flow destination",
  [previousFlow]: "Previous flow version",
  GROUP_CONTAINS_GROUP: "Nested group",
  GROUP_CONTAINS_IP: "IP member",
  GROUP_CONTAINS_CIDR: "CIDR member",
  GROUP_CONTAINS_IP_RANGE: "IP range member",
};

function edgeStyle(edge) {
  switch (edge.type) {
    case sourceRule:
    case ruleDestination: return "access";
    case candidateFlow: return "candidate";
    case flowReference: return "reference";
    case previousFlow: return "history";
    default: return "membership";
  }
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) {
      const text = value.map((entry) => firstText(entry)).filter(Boolean).join(", ");
      if (text) return text;
    }
  }
  return "";
}

function applicationNames(props) {
  const names = props.names ?? props.observedNames ?? props.observedApplicationNames;
  const observed = Array.isArray(names) ? names : [props.name, props.applicationName, props.displayName];
  return [...new Set(observed.filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim()))];
}

function applicationEONID(node) {
  const eonid = node.properties?.eonid;
  return firstText(typeof eonid === "string" ? eonid : "", node.id.replace(/^application:/, ""));
}

function endpointName(record, role) {
  return firstText(record.properties?.[`${role}ApplicationName`]).trim();
}

function applicationLabel(node, names = applicationNames(node.properties ?? {})) {
  const eonid = `EONID ${applicationEONID(node)}`;
  const title = names.length > 1 ? "Multiple names" : names[0] || eonid;
  return { title, sub: title === eonid ? "" : eonid, tag: "APPLICATION",
    nameList: names.length > 1 ? names.join(" / ") : "" };
}

function endpointLabel(node, record, role) {
  const name = endpointName(record, role);
  return applicationLabel(node, name ? [name] : undefined);
}

function ruleServices(props) {
  const service = firstText(props.service, props.serviceName);
  const protocol = firstText(props.protocol, props.transportProtocol);
  const port = firstText(props.port, props.ports, props.destinationPort, props.destinationPorts);
  return firstText(props.services) || [service, [protocol, port].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
}

function flowServices(props) {
  return firstText(props.servicesAndPorts, props.service, props.name, props.protocol);
}

function nodeLabels(node) {
  const props = node.properties ?? {};
  const id = node.id.slice(node.id.indexOf(":") + 1);
  switch (node.type) {
    case "APPLICATION":
      return applicationLabel(node);
    case "RULE": {
      const status = firstText(props.status, props.ruleStatus);
      return { title: `Rule ${firstText(props.id, id)}`, sub: ruleServices(props),
        tag: status || "Status unavailable", status: status.toLowerCase() };
    }
    case "GROUP": {
      const label = `Group ${firstText(props.id, id)}`;
      const name = firstText(props.name, props.groupName, props.displayName);
      return { title: name || label, sub: name ? label : "", tag: "GROUP" };
    }
    case "FLOW":
      return { title: `Flow ${firstText(props.flowid, id)}`, sub: flowServices(props), tag: "FLOW" };
    case "IP":
      return { title: firstText(props.address, id), sub: "", tag: "IP" };
    case "CIDR":
      return { title: firstText(props.network, props.cidr, id), sub: "", tag: "CIDR" };
    case "IP_RANGE": {
      const start = firstText(props.start);
      const end = firstText(props.end);
      const title = start || end || id;
      const sub = start && end ? `to ${end}` : "";
      return { title, sub, detailTitle: sub ? `${start} – ${end}` : title, tag: "IP range" };
    }
  }
}

function relatedPointKey(parent, branch, id) {
  return JSON.stringify(parent.path ? [...parent.path, id] : [parent.key, branch, id]);
}

function replacementPoint(point, currentPoints, ruleId) {
  const exact = currentPoints.get(point.key);
  if (exact && (!ruleId || exact.ruleIds?.has(ruleId))) return exact;
  if (point.applicationKey) {
    return [...currentPoints.values()].find((candidate) => candidate.applicationKey === point.applicationKey &&
      (ruleId ? candidate.ruleIds.has(ruleId) : [...point.ruleIds].some((id) => candidate.ruleIds.has(id))));
  }
}

function layoutGraph(base, opened, expansionData) {
  const lanes = [applicationLaneInset, graphLayoutWidth / 2, graphLayoutWidth - applicationLaneInset];
  const nodes = new Map(base.nodes.map((node) => [node.id, node]));
  const points = [];
  const links = [];
  const headings = [];
  const groupSections = [];
  const accessRows = [];
  const rules = base.nodes.filter((node) => node.type === "RULE");
  const rulePositions = new Map();
  const accessLanes = [
    [sourceRule, 0, "source", "source", "target"],
    [ruleDestination, 2, "destination", "target", "source"],
  ].map(([type, lane, role, appEnd, ruleEnd]) => {
    const edges = base.edges.filter((edge) => edge.type === type);
    const labels = (id, ruleID) => endpointLabel(nodes.get(id), nodes.get(ruleID), role);
    const cardKey = (edge) => JSON.stringify([role, edge[appEnd], labels(edge[appEnd], edge[ruleEnd])]);
    return {
      lane, role, appEnd, ruleEnd, labels, cardKey,
      byRule: d3.group(edges, (edge) => edge[ruleEnd], (edge) => edge[appEnd]),
      byCard: d3.group(edges, cardKey, (edge) => edge[ruleEnd]),
    };
  });
  const laneTitles = ["Source applications", "Firewall rules", "Destination applications"];
  if (rules.length) laneTitles.forEach((name, i) => headings.push({ key: name, name, x: lanes[i], y: 30 }));

  function addPoint(node, key, x, y, label = "") {
    const point = { node, key, x, y, label };
    points.push(point);
    return point;
  }

  function addLink(edge, a, b, { lane, branchPoints } = {}) {
    // The section represents these references visually; highlighting still uses the original endpoints.
    const sectionLink = edge.type === sourceGroup || edge.type === destinationGroup;
    links.push({
      edge, a, b, key: JSON.stringify([a.key, b.key, edge.id]), lane, railX: lanes[lane],
      sectionLink, branchPoints, sourcePort: 0, targetPort: 0,
    });
  }

  function addApplicationCard(id, ruleID, key, applicationKey, lane, y, role, labels) {
    const app = addPoint(nodes.get(id), key, lanes[lane], y, `${role === "source" ? "Source" : "Destination"} application`);
    app.labels = labels(id, ruleID);
    app.applicationKey = applicationKey;
    app.ruleIds = new Set();
    return app;
  }

  function connectAccess(app, edges, lane, ruleEnd) {
    for (const edge of edges) {
      const rule = rulePositions.get(edge[ruleEnd]);
      app.ruleIds.add(rule.key);
      if (lane === 0) addLink(edge, app, rule);
      else addLink(edge, rule, app);
    }
  }

  let nextRow = 102;
  for (const rule of rules) {
    const root = addPoint(rule, rule.id, lanes[1], nextRow);
    rulePositions.set(rule.id, root);
    accessRows.push(nextRow);
    let bandBottom = nextRow;
    const branchStarts = new Map();
    if (ruleBranches.some(({ key }) => opened(root.key, key))) {
      for (const { lane, role, ruleEnd, byRule, byCard, cardKey, labels } of accessLanes) {
        let y = root.y;
        for (const [id, edges] of byRule.get(rule.id) ?? []) {
          const sharedKey = cardKey(edges[0]);
          const key = byCard.get(sharedKey).size === 1 ? sharedKey : JSON.stringify([sharedKey, rule.id]);
          connectAccess(addApplicationCard(id, rule.id, key, sharedKey, lane, y, role, labels), edges, lane, ruleEnd);
          branchStarts.set(lane, y);
          bandBottom = Math.max(bandBottom, y);
          y += nodeGap;
        }
      }
    }
    const data = expansionData.get(rule.id);
    for (const branch of ruleBranches) {
      if (!opened(root.key, branch.key)) continue;
      const direct = data.edges.filter((edge) => branch.types.includes(edge.type));
      if (!direct.length) continue;
      const confirmedFlows = new Set(direct.filter((edge) => edge.type === flowReference).map((edge) => edge.target));
      const scope = JSON.stringify([rule.id, branch.key]);
      const isGroup = branch.lane !== 1;
      const laneX = lanes[branch.lane];
      const start = branchStarts.get(branch.lane) ?? root.y;
      const related = new Map();
      const branchLinks = [];
      const context = `${branch.label} · ${nodeLabels(rule).title}`;
      let y = start + (isGroup ? 128 : flowOffset);

      // Each card belongs to the exact sequence of parents that revealed it.
      const stack = direct.slice().reverse().map((edge) => ({ edge, depth: 0, data, parent: root, branchKey: branch.key }));
      while (stack.length) {
        const { edge, depth, data: records, parent, branchKey } = stack.pop();
        let ancestor = parent;
        while (ancestor && ancestor.node.id !== edge.target) ancestor = ancestor.parent;
        const key = relatedPointKey(parent, branchKey, edge.target);
        const existing = ancestor || related.get(key);
        if (existing) {
          branchLinks.push({ edge, a: parent, b: existing });
          continue;
        }
        const node = records.nodes.get(edge.target);
        const indent = isGroup ? groupIndent * (1 - .62 ** depth) * (branch.lane === 0 ? 1 : -1) : 0;
        let label = "";
        if (edge.type === previousFlow) label = "Previous flow";
        if (edge.type === "GROUP_CONTAINS_GROUP") label = "Nested group";
        if (edge.type === candidateFlow && !confirmedFlows.has(node.id)) label = "Unconfirmed flow";
        const point = addPoint(node, key, laneX + indent, y, label);
        point.parent = parent;
        point.path = parent.path ? [...parent.path, node.id] : [root.key, branch.key, node.id];
        point.context = context;
        related.set(key, point);
        branchLinks.push({ edge, a: parent, b: point });
        y += nodeGap;
        const childBranch = expandableBranches[node.type]?.[0];
        if (childBranch && opened(point.key, childBranch.key)) {
          const children = expansionData.get(node.id);
          for (const child of children.edges.slice().reverse()) {
            if (childBranch.types.includes(child.type)) {
              stack.push({ edge: child, depth: depth + 1, data: children, parent: point, branchKey: childBranch.key });
            }
          }
        }
      }
      const branchPoints = isGroup ? undefined : [root, ...related.values()];
      for (const { edge, a, b } of branchLinks) {
        addLink(edge, a, b, { lane: branch.lane, branchPoints });
      }
      const last = y - nodeGap;
      if (isGroup) {
        const x = laneX - nodeWidth / 2 - (branch.lane === 0 ? groupOuterPadding : groupIndent + groupInnerPadding);
        const top = start + 50;
        const width = nodeWidth + groupIndent + groupOuterPadding + groupInnerPadding;
        groupSections.push({ key: scope, name: context, x, y: top, width, height: last + nodeHeight / 2 + 10 - top,
          owner: root, branch, pointKeys: new Set([root.key, ...related.keys()]) });
      } else {
        headings.push({ key: scope, name: context, x: laneX - nodeWidth / 2 + 8, y: start + 57, owner: root, branch });
      }
      bandBottom = Math.max(bandBottom, last);
    }
    nextRow = bandBottom + nodeGap;
  }

  const ruleIndex = new Map(rules.map((node, index) => [node.id, index]));
  for (const { lane, role, appEnd, ruleEnd, byRule, cardKey, labels } of accessLanes) {
    const reserved = new Set();
    const remaining = [];
    for (const [ruleID, apps] of byRule) {
      if (ruleBranches.some(({ key }) => opened(ruleID, key))) {
        reserved.add(ruleIndex.get(ruleID));
      } else {
        for (const edges of apps.values()) remaining.push(...edges);
      }
    }
    const freeRows = [...rules.keys()].filter((row) => !reserved.has(row));
    const apps = Array.from(d3.group(remaining, cardKey), ([key, edges]) => ({
      key, edges, preferred: d3.mean(edges, (edge) => ruleIndex.get(edge[ruleEnd])),
    }));
    apps.sort((a, b) => a.preferred - b.preferred);
    let last = -1;
    apps.forEach(({ key, edges, preferred }, i) => {
      const lastUsable = Math.max(freeRows.length, apps.length) - (apps.length - i);
      const row = Math.max(last + 1, Math.min(d3.bisectCenter(freeRows, preferred), lastUsable));
      last = row;
      const y = accessRows[freeRows[row]] ?? nextRow + (row - freeRows.length) * nodeGap;
      const app = addApplicationCard(edges[0][appEnd], edges[0][ruleEnd], key, key, lane, y, role, labels);
      connectAccess(app, edges, lane, ruleEnd);
    });
  }

  const traffic = links.filter((link) => link.lane === undefined);
  for (const [port, here, there] of [["sourcePort", "a", "b"], ["targetPort", "b", "a"]]) {
    for (const items of d3.group(traffic, (link) => link[here].key).values()) {
      items.sort((a, b) => a[there].y - b[there].y);
      setPorts(items, port, 12);
    }
  }
  const membership = links.filter((link) => memberTypes.includes(link.edge.type));
  for (const items of d3.group(membership, (link) => link.b.key).values()) setPorts(items, "targetPort", 9);
  const flows = links.filter((link) => link.lane === 1);
  for (const targets of d3.group(flows, (link) => link.a.key, (link) => link.b.key).values()) {
    for (const items of targets.values()) {
      setPorts(items, "sourcePort", 8);
      setPorts(items, "targetPort", 8);
    }
  }

  return { points, links, headings, groupSections };
}

function setPorts(links, property, spacing) {
  links.forEach((link, i) => {
    link[property] = (i - (links.length - 1) / 2) * Math.min(spacing, 48 / links.length);
  });
}

function horizontalPath({ a, b, sourcePort, targetPort }, arrow = false) {
  const side = a.x <= b.x ? 1 : -1;
  const x1 = a.x + side * (nodeWidth / 2 + (arrow ? 1 : 0));
  const x2 = b.x - side * (nodeWidth / 2 + (arrow ? 3 : 0));
  const y1 = a.y + sourcePort;
  const y2 = b.y + targetPort;
  const middle = (x1 + x2) / 2;
  return `M${x1},${y1} C${middle},${y1} ${middle},${y2} ${x2},${y2}`;
}

function sidePath(a, b, side, limit, padding, sourcePort, targetPort) {
  const x1 = a.x + side * nodeWidth / 2;
  const x2 = b.x + side * nodeWidth / 2;
  const corridor = side * (Math.max(side * x1, side * x2, side * limit) + padding);
  return `M${x1},${a.y + sourcePort} H${corridor} V${b.y + targetPort} H${x2}`;
}

function flowPath(link) {
  const { a, b, branchPoints, sourcePort, targetPort } = link;
  const halfWidth = nodeWidth / 2;
  const halfHeight = nodeHeight / 2;
  if (Math.abs(b.y - a.y) > nodeHeight) {
    const direction = a.y < b.y ? 1 : -1;
    const x1 = a.x + sourcePort;
    const x2 = b.x + targetPort;
    const y1 = a.y + direction * halfHeight;
    const y2 = b.y - direction * halfHeight;
    const between = branchPoints.filter((point) => point !== a && point !== b
      && point.y + halfHeight > Math.min(y1, y2) && point.y - halfHeight < Math.max(y1, y2)
      && point.x + halfWidth > Math.min(x1, x2) && point.x - halfWidth < Math.max(x1, x2));
    if (between.length) {
      const corridor = Math.max(a.x, b.x, d3.max(between, (point) => point.x)) + halfWidth + 16;
      const inset = Math.min(12, Math.abs(y2 - y1) / 3);
      return `M${x1},${y1} V${y1 + direction * inset} H${corridor} V${y2 - direction * inset} H${x2} V${y2}`;
    }
    if (x1 === x2) return `M${x1},${y1} V${y2}`;
    const middle = (y1 + y2) / 2;
    return `M${x1},${y1} C${x1},${middle} ${x2},${middle} ${x2},${y2}`;
  }
  if (Math.abs(b.x - a.x) >= nodeWidth) return horizontalPath(link);
  return sidePath(a, b, 1, a.x + halfWidth, 16, sourcePort, targetPort);
}

function edgePath(link) {
  const { a, b, lane, railX, targetPort } = link;
  if (lane === undefined) return horizontalPath(link, true);
  const side = lane === 2 ? 1 : -1;
  const halfWidth = nodeWidth / 2;
  if (a === b) {
    const x = a.x + side * halfWidth;
    const bend = x + side * 20;
    return `M${x},${a.y - 13} C${bend},${a.y - 36} ${bend},${a.y + 36} ${x},${a.y + 13}`;
  }
  if (lane === 1) return flowPath(link);
  // Parent-to-child links share the parent's rail. Other references stay outside the whole column.
  const treeLink = b.parent === a;
  const limit = (treeLink ? a.x : railX) + side * halfWidth;
  return sidePath(a, b, side, limit, treeLink ? 12 : 22, 0, targetPort);
}

function graphView(element, selectNode, selectRelation, nodeControl, toggleBranches) {
  const svg = d3.select(element);
  const defs = svg.append("defs");
  for (const kind of ["rule", "inbound", "outbound", "self"]) {
    const size = kind === "rule" ? 8 : 18;
    defs.append("marker")
      .attr("id", `${kind}-arrow`).attr("viewBox", "0 -4 8 8").attr("refX", 7.5)
      .attr("markerWidth", size).attr("markerHeight", size).attr("markerUnits", "userSpaceOnUse").attr("orient", "auto")
      .append("path").attr("class", `arrow-${kind}`).attr("d", "M0,-4 L8,0 L0,4 Z");
  }
  const world = svg.append("g");
  const sectionLayer = world.append("g").attr("aria-hidden", "true");
  const headings = world.append("g").attr("aria-hidden", "true");
  const edgeLayer = world.append("g");
  const overviewLayer = world.append("g");
  const nodeLayer = world.append("g");
  const controlLayer = world.append("g");
  const offsets = new Map();
  let points = [];
  let links = [];
  let selectedKey;
  let pointIndex = new Map();
  let sectionControls = [];
  let branchControls = controlLayer.selectAll(".graph-branch-control");
  let activeDrag = false;
  let fitMode = "default";
  let detailViewport;
  let programmaticZoom = false;
  let linkSelection = edgeLayer.selectAll("path");

  const minScale = .02;
  const zoom = d3.zoom().scaleExtent([minScale, 3])
    .extent(() => [[0, 0], [element.clientWidth, element.clientHeight]])
    .filter((event) => points.length > 0 && !event.button && !event.target.closest(".graph-branch-control")
      && (event.type === "wheel" || !event.ctrlKey))
    .on("zoom", (event) => {
      world.attr("transform", event.transform);
      document.getElementById("zoom-level").textContent = `${Math.round(event.transform.k * 100)}%`;
      if (event.sourceEvent && !programmaticZoom) recordManualView();
    });
  svg.call(zoom).on("dblclick.zoom", null);

  const measure = () => ({ width: element.clientWidth, height: element.clientHeight });
  let size = measure();

  function transformTo(x, y, k) {
    const before = d3.zoomTransform(element);
    if (before.x === x && before.y === y && before.k === k) return;
    // A synchronous zoom transform can share an in-progress D3 gesture's source event.
    programmaticZoom = true;
    try {
      svg.call(zoom.transform, d3.zoomIdentity.translate(x, y).scale(k));
    } finally {
      programmaticZoom = false;
    }
  }

  function recordManualView() {
    fitMode = null;
    if (detailViewport) detailViewport.manual = true;
  }

  function fitScale(bounds) {
    const widthScale = (size.width - 32) / bounds.width;
    const heightScale = (size.height - 32) / bounds.height;
    return Math.max(minScale, fitMode === "full"
      ? Math.min(1.2, widthScale, heightScale)
      : Math.min(1, widthScale));
  }

  function fitGraph() {
    if (!points.length || !size.width || !size.height) return;
    const bounds = world.node().getBBox();
    const k = fitScale(bounds);
    transformTo((size.width - bounds.width * k) / 2 - bounds.x * k,
      Math.max(16, (size.height - bounds.height * k) / 2) - bounds.y * k, k);
  }

  function onCanvas(point, transform) {
    if (!point) return false;
    const halfWidth = nodeWidth * transform.k / 2;
    const halfHeight = nodeHeight * transform.k / 2;
    const x = transform.applyX(point.x);
    const y = transform.applyY(point.y);
    return x >= -halfWidth && x <= size.width + halfWidth && y >= -halfHeight && y <= size.height + halfHeight;
  }

  function nearestVisiblePoint(transform) {
    let best;
    let distance = Infinity;
    for (const point of points) {
      if (!onCanvas(point, transform)) continue;
      const x = transform.applyX(point.x);
      const y = transform.applyY(point.y);
      const next = (x - size.width / 2) ** 2 + (y - size.height / 2) ** 2;
      if (next < distance) {
        best = point;
        distance = next;
      }
    }
    return best;
  }

  function captureViewport() {
    return { transform: d3.zoomTransform(element), size };
  }

  function survivingAnchor(point, ruleId) {
    // Compare the same instance on both layouts, including when the selected child disappears.
    for (let ancestor = point; ancestor; ancestor = ancestor.parent) {
      const current = replacementPoint(ancestor, pointIndex, ruleId);
      if (current) return [ancestor, current];
    }
    return [];
  }

  function restoreViewport({ transform, size: before }, k, [anchor, current] = []) {
    const dx = current ? current.x - anchor.x : 0;
    const dy = current ? current.y - anchor.y : 0;
    const ratio = k / transform.k;
    transformTo(size.width / 2 + (transform.x - before.width / 2) * ratio - dx * k,
      size.height / 2 + (transform.y - before.height / 2) * ratio - dy * k, k);
  }

  function detailAnchor() {
    const focus = detailViewport?.focus;
    return focus && survivingAnchor(focus.point, focus.ruleId)[1];
  }

  function keepVisible(translation, center, halfCard, low, high, length, padding, k) {
    const pathPadding = Math.min(padding, Math.max(0, (length - (high - low) * k) / 2));
    const start = pathPadding - low * k;
    const end = length - pathPadding - high * k;
    if (start <= end) return Math.max(start, Math.min(translation, end));
    const position = Math.max(end, Math.min(translation, start));
    const first = padding - (center - halfCard) * k;
    const last = length - padding - (center + halfCard) * k;
    return first <= last ? Math.max(first, Math.min(position, last)) : length / 2 - center * k;
  }

  function revealDetail(point, preferredScale, { includeOverview = false, keepScale = false } = {}) {
    if (!point || !size.width || !size.height) return;
    const transform = d3.zoomTransform(element);
    const path = [point];
    if (point.node.type === "RULE") {
      for (const { edge, a, b } of links) {
        if (edge.type === sourceRule && b === point) path.push(a);
        if (edge.type === ruleDestination && a === point) path.push(b);
      }
    }
    const columns = includeOverview && point.fixed ? points : path;
    const left = d3.min(columns, ({ x }) => x) - nodeWidth / 2;
    const right = d3.max(columns, ({ x }) => x) + nodeWidth / 2;
    const top = d3.min(path, ({ y }) => y) - nodeHeight / 2;
    const bottom = d3.max(path, ({ y }) => y) + nodeHeight / 2;
    const padding = Math.min(18, size.width / 10, size.height / 10);
    const widthScale = (size.width - 2 * padding) / (right - left);
    const heightScale = (size.height - 2 * padding) / (bottom - top);
    const cardScale = Math.min((size.width - 2 * padding) / nodeWidth, (size.height - 2 * padding) / nodeHeight);
    const laneScale = (size.width - 2 * padding) / (graphLayoutWidth - 2 * applicationLaneInset + nodeWidth);
    // Keep the active card readable when remote or dragged endpoints cannot fit together.
    const k = keepScale ? preferredScale : Math.max(minScale, Math.min(preferredScale, cardScale,
      Math.max(Math.min(preferredScale, laneScale) * .7, Math.min(widthScale, heightScale))));
    // Keep the selected card near its current screen position when the path needs a new scale.
    transformTo(keepVisible(transform.applyX(point.x) - point.x * k, point.x, nodeWidth / 2, left, right, size.width, padding, k),
      keepVisible(transform.applyY(point.y) - point.y * k, point.y, nodeHeight / 2, top, bottom, size.height, padding, k), k);
  }

  function keepGraphInView() {
    const transform = d3.zoomTransform(element);
    if (!points.length || nearestVisiblePoint(transform)) return;
    const bounds = world.node().getBBox();
    const center = (translation, length, start, span) =>
      length / 2 - Math.max(start, Math.min((length / 2 - translation) / transform.k, start + span)) * transform.k;
    transformTo(center(transform.x, size.width, bounds.x, bounds.width),
      center(transform.y, size.height, bounds.y, bounds.height), transform.k);
  }

  function syncViewport() {
    const next = measure();
    if (next.width === size.width && next.height === size.height) return false;
    const snapshot = captureViewport();
    size = next;
    if (!points.length) return true;
    if (fitMode === "full") {
      fitGraph();
    } else {
      const k = fitMode === "default" ? fitScale(world.node().getBBox()) : snapshot.transform.k;
      restoreViewport(snapshot, k);
      if (detailViewport && !detailViewport.manual) {
        revealDetail(detailAnchor(), detailViewport.transform.k, { includeOverview: true });
      }
    }
    return true;
  }

  // Read current dimensions so a queued notification cannot replay an earlier sidebar state.
  new ResizeObserver(syncViewport).observe(element);

  const drag = d3.drag().container(world.node()).clickDistance(4)
    .filter((event, p) => !p.fixed && !event.ctrlKey && !event.button)
    .subject((_, p) => p)
    .on("start", () => { activeDrag = false; })
    .on("drag", function (event, p) {
      if (!points.includes(p)) return;
      activeDrag = true;
      fitMode = null;
      if (detailViewport) detailViewport.layoutChanged = true;
      p.x = event.x;
      p.y = event.y;
      offsets.set(p.key, { x: p.x - p.layoutX, y: p.y - p.layoutY });
      d3.select(this).attr("transform", `translate(${p.x},${p.y})`);
      branchControls.filter((control) => control.key === p.key).attr("transform", controlPosition);
      linkSelection.attr("d", edgePath);
    })
    .on("end", () => { if (activeDrag) setTimeout(() => { activeDrag = false; }, 0); });

  function highlight() {
    const active = pointIndex.has(selectedKey) ? selectedKey : undefined;
    const related = new Set([active]);
    const touchesActive = ({ a, b }) => a.key === active || b.key === active;
    for (const link of links) {
      if (touchesActive(link)) {
        const { a, b } = link;
        related.add(a.key);
        related.add(b.key);
      }
    }
    sectionLayer.selectAll(".group-section").classed("is-highlight", (section) => section.pointKeys.has(active));
    linkSelection
      .classed("is-highlight", touchesActive)
      .classed("is-muted", (link) => active && !touchesActive(link));
    nodeLayer.selectAll(".graph-node")
      .classed("is-selected", (p) => p.key === active)
      .classed("is-muted", (p) => links.length && active && !related.has(p.key))
      .attr("aria-pressed", (p) => String(p.key === active));
  }

  function focusDetail(key, ruleId, opening, reveal) {
    selectedKey = key;
    highlight();
    const point = pointIndex.get(key);
    if (point) detailViewport.focus = { point, ruleId };
    if (reveal && point) {
      detailViewport.manual = false;
      fitMode = null;
    }
    if (!syncViewport() && (reveal || !detailViewport.manual)) {
      revealDetail(point, d3.zoomTransform(element).k, { includeOverview: opening, keepScale: !reveal });
    }
  }

  function saveViewport() {
    syncViewport();
    detailViewport = { ...captureViewport(), fitMode };
  }

  function closeDetail(restore) {
    const snapshot = detailViewport;
    const current = captureViewport();
    const anchor = detailAnchor();
    detailViewport = undefined;
    selectedKey = undefined;
    highlight();
    if (!restore || !snapshot) return;
    size = measure();
    if (snapshot.manual || snapshot.layoutChanged) {
      fitMode = null;
      restoreViewport(current, snapshot.manual ? current.transform.k : snapshot.transform.k);
      if (!snapshot.manual) revealDetail(anchor, snapshot.transform.k);
    } else {
      fitMode = snapshot.fitMode;
      restoreViewport(snapshot, snapshot.transform.k);
      revealDetail(anchor, snapshot.transform.k, { keepScale: true });
    }
    if (!snapshot.manual && !anchor) keepGraphInView();
  }

  function render(layout, { reset = false, keepScale = false, anchorKey, fitDefault = false, eonid = "", matchingPoints } = {}) {
    const snapshot = reset ? null : captureViewport();
    const focus = !detailViewport?.manual && detailViewport?.focus;
    const previousAnchor = focus ? detailAnchor() : undefined;
    const branchOwner = !detailViewport?.manual && pointIndex.get(anchorKey);
    const nearbyAnchor = snapshot && (onCanvas(branchOwner, snapshot.transform)
      ? branchOwner : nearestVisiblePoint(snapshot.transform));
    const previousPoints = points;
    if (reset) offsets.clear();
    if (keepScale) fitMode = null;
    points = layout.points;
    pointIndex = new Map(points.map((point) => [point.key, point]));
    links = layout.links;
    if (!reset) {
      for (const point of previousPoints) {
        if (!point.applicationKey || !offsets.has(point.key) || pointIndex.has(point.key)) continue;
        const replacement = replacementPoint(point, pointIndex);
        if (replacement && !offsets.has(replacement.key)) offsets.set(replacement.key, offsets.get(point.key));
      }
    }
    for (const p of points) {
      p.layoutX = p.x;
      p.layoutY = p.y;
      const offset = offsets.get(p.key);
      if (offset) {
        p.x += offset.x;
        p.y += offset.y;
      }
    }
    const layoutChanged = points.length !== previousPoints.length || previousPoints.some((before) => {
      const after = pointIndex.get(before.key);
      return !after || before.x !== after.x || before.y !== after.y;
    });
    if (detailViewport && layoutChanged) {
      detailViewport.layoutChanged = true;
    }
    const sections = sectionLayer.selectAll(".group-section").data(layout.groupSections, (d) => d.key).join((enter) => {
      const section = enter.append("g").attr("class", "group-section");
      section.append("rect").attr("rx", 11);
      section.append("text").attr("class", "lane-heading branch-heading");
      return section;
    });
    sections.attr("transform", (d) => `translate(${d.x},${d.y})`);
    sections.select("rect").attr("width", (d) => d.width).attr("height", (d) => d.height);
    sections.select("text").attr("x", 12).attr("y", 24).each(function (d) {
      writeLabel(d3.select(this), d.name, d.width - 54);
    });

    headings.selectAll("text").data(layout.headings, (d) => d.key).join("text")
      .attr("class", (d) => d.branch ? `lane-heading branch-heading ${d.branch.key}` : "lane-heading")
      .attr("text-anchor", (d) => d.branch ? "start" : "middle").attr("x", (d) => d.x).attr("y", (d) => d.y)
      .text((d) => d.branch?.label ?? d.name);
    sectionControls = [
      ...layout.groupSections.map((d) => ({ ...d, x: d.x + d.width - 23, y: d.y + 19 })),
      ...layout.headings.filter((d) => d.branch).map((d) => ({ ...d, x: d.x + nodeWidth - 29, y: d.y - 4 })),
    ];

    linkSelection = edgeLayer.selectAll("path").data(links.filter((link) => !link.sectionLink), (d) => d.key).join("path")
      .attr("class", (d) => `graph-edge ${edgeStyle(d.edge)}`)
      .attr("data-edge-id", (d) => d.edge.id)
      .attr("data-edge-type", (d) => d.edge.type)
      .attr("data-edge-source", (d) => d.edge.source)
      .attr("data-edge-target", (d) => d.edge.target)
      .attr("marker-end", (d) => edgeStyle(d.edge) === "access" ? "url(#rule-arrow)" : null)
      .attr("d", edgePath);
    linkSelection.selectAll("title").data((d) => [d]).join("title")
      .text(({ edge, a, b }) => `${relationLabels[edge.type]} · ${(a.labels || nodeLabels(a.node)).title} → ${(b.labels || nodeLabels(b.node)).title}`);

    const connections = overviewLayer.selectAll(".overview-connection").data(layout.connections ?? [], (d) => d.relation.key)
      .join((enter) => {
        const connection = enter.append("g").attr("role", "button").attr("tabindex", 0);
        connection.append("title");
        connection.append("path").attr("class", "overview-path");
        connection.append("path").attr("class", "overview-hit");
        const badge = connection.append("g").attr("class", "overview-count");
        badge.append("rect").attr("rx", 11).attr("x", -27).attr("y", -11).attr("width", 54).attr("height", 22);
        badge.append("text").attr("text-anchor", "middle").attr("y", 4);
        return connection;
      })
      .attr("class", (d) => `overview-connection ${d.relation.direction}`)
      .attr("aria-label", ({ relation }) => `${relationTitle(relation)} · ${relation.ruleIds.size} ${relation.ruleIds.size === 1 ? "rule" : "rules"}`)
      .on("mousedown", (event) => event.stopPropagation())
      .on("touchstart", (event) => event.stopPropagation())
      .on("click", (_, d) => selectRelation(d.relation))
      .on("keydown", (event, d) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectRelation(d.relation);
        }
      });
    connections.select("title").text(function () { return this.parentNode.getAttribute("aria-label"); });
    connections.select(".overview-path").attr("d", (d) => d.path)
      .attr("marker-end", (d) => `url(#${d.relation.direction}-arrow)`)
      .attr("stroke-width", (d) => 2 + 13 * (1 - Math.exp(-Math.sqrt(d.relation.ruleIds.size) / 7.5)));
    connections.select(".overview-hit").attr("d", (d) => d.path);
    connections.select(".overview-count").attr("transform", (d) => `translate(${d.x},${d.y})`)
      .select("text").text((d) => d.relation.ruleIds.size);

    const cards = nodeLayer.selectAll("g.graph-node").data(points, (d) => d.key).join((enter) => {
      const card = enter.append("g").attr("tabindex", 0).attr("role", "button");
      card.append("title");
      card.append("rect").attr("class", "node-box").attr("x", -nodeWidth / 2).attr("y", -nodeHeight / 2)
        .attr("width", nodeWidth).attr("height", nodeHeight).attr("rx", 9);
      card.append("rect").attr("class", "node-accent").attr("x", -nodeWidth / 2 + 9).attr("y", -nodeHeight / 2 + 13)
        .attr("width", 3).attr("height", nodeHeight - 26).attr("rx", 1.5);
      card.append("text").attr("class", "node-tag").attr("x", -nodeWidth / 2 + 20).attr("y", -17);
      card.append("text").attr("class", "node-label").attr("x", -nodeWidth / 2 + 20).attr("y", 5);
      card.append("text").attr("class", "node-secondary").attr("x", -nodeWidth / 2 + 20).attr("y", 25);
      return card;
    });
    cards.each(function (p) {
      const card = d3.select(this);
      const labels = p.labels || nodeLabels(p.node);
      const tag = p.node.type === "APPLICATION" && !p.fixed ? labels.tag : (p.label || labels.tag);
      const label = [p.node.type === "APPLICATION" && !p.fixed && p.label, labels.title, labels.sub,
        tag, labels.nameList, p.context].filter(Boolean).join(" · ");
      const kind = ["APPLICATION", "RULE", "FLOW", "GROUP"].includes(p.node.type) ? p.node.type.toLowerCase() : "address";
      const searchFocus = matchingPoints?.has(p.key) ||
        (eonid && p.node.type === "APPLICATION" && applicationEONID(p.node) === eonid);
      card.attr("class", `graph-node ${kind}`).attr("data-node-id", p.node.id).attr("data-node-key", p.key)
        .classed("is-query-focus", searchFocus)
        .attr("aria-label", label).attr("transform", `translate(${p.x},${p.y})`);
      card.select("title").text(label);
      const statusStyle = { active: "active", "pending implementation": "pending", removed: "removed" }[labels.status];
      card.classed("is-unconfirmed", p.label === "Unconfirmed flow");
      const tagText = card.select(".node-tag").attr("class", `node-tag ${statusStyle || ""}`).attr("textLength", null);
      writeLabel(tagText, tag);
      const tagWidth = nodeWidth - 58;
      if (expandableBranches[p.node.type] && tagText.node().getComputedTextLength() > tagWidth) {
        tagText.attr("textLength", tagWidth).attr("lengthAdjust", "spacingAndGlyphs");
      }
      writeLabel(card.select(".node-label"), labels.title);
      writeLabel(card.select(".node-secondary"), labels.sub);
    });
    cards.on("click", (event, p) => {
      event.stopPropagation();
      if (!activeDrag) selectNode(p, event.currentTarget);
    }).on("keydown", (event, p) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectNode(p, event.currentTarget);
        document.getElementById("detail-heading").focus({ preventScroll: true });
      }
    }).call(drag);

    updateControls();
    highlight();
    if (reset) fitMode = "default";
    if (reset || (fitDefault && !detailViewport && fitMode === "default")) {
      size = measure();
      fitGraph();
    } else {
      const anchors = survivingAnchor(previousAnchor, focus?.ruleId);
      restoreViewport(snapshot, snapshot.transform.k, anchors.length ? anchors : survivingAnchor(nearbyAnchor));
      const resized = syncViewport();
      if (!resized && layoutChanged && focus) {
        const anchor = detailAnchor();
        revealDetail(anchor, snapshot.transform.k, { keepScale: true });
      }
    }
  }

  function controlPosition({ point, x, y }) {
    if (point) {
      x = point.x + nodeWidth / 2 - 20;
      y = point.y - nodeHeight / 2 + 17;
    }
    return `translate(${x},${y})`;
  }

  function updateControls() {
    const controls = [...sectionControls.map(({ key, x, y, owner, branch, name }) => ({
      key, x, y, owner, branch: branch.key, label: `Collapse ${name}`, expanded: true,
    }))];
    for (const point of points) {
      const control = nodeControl(point);
      if (control) controls.push({ key: point.key, owner: point, point, ...control });
    }
    branchControls = controlLayer.selectAll(".graph-branch-control").data(controls, (d) => d.key)
      .join((enter) => {
        const button = enter.append("g").attr("class", "graph-branch-control").attr("role", "button").attr("tabindex", 0);
        button.append("title");
        button.append("rect").attr("x", -15).attr("y", -14).attr("width", 30).attr("height", 28).attr("rx", 5);
        button.append("text").attr("text-anchor", "middle").attr("y", 5);
        return button;
      })
      .attr("transform", controlPosition)
      .attr("aria-label", (d) => d.label)
      .attr("aria-expanded", (d) => String(d.expanded))
      .attr("aria-busy", (d) => d.pending ? "true" : null)
      .attr("data-owner-key", (d) => d.owner.key)
      .attr("data-branch", (d) => d.branch ?? "all")
      .on("mousedown touchstart dblclick", (event) => event.stopPropagation())
      .on("click", (event, d) => {
        event.stopPropagation();
        activateControl(event, d);
      })
      .on("keydown", (event, d) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) activateControl(event, d);
      });
    branchControls.select("title").text((d) => d.label);
    branchControls.select("text").text((d) => d.expanded || d.pending ? "−" : "+");
  }

  function activateControl(event, { owner, branch, point }) {
    const focused = event.currentTarget === document.activeElement;
    toggleBranches(owner, branch);
    if (focused && !point) {
      branchControls.filter((control) => control.point?.key === owner.key).node()?.focus({ preventScroll: true });
    }
  }

  function writeLabel(selection, value, width = nodeWidth - 33) {
    selection.text(value);
    const text = selection.node();
    if (text.getComputedTextLength() > width) {
      let chars = Array.from(value);
      do {
        chars.pop();
        selection.text(chars.join("") + "…");
      } while (chars.length && text.getComputedTextLength() > width);
    }
  }

  return {
    render,
    updateControls,
    saveViewport,
    focusDetail,
    closeDetail,
    fit() {
      size = measure();
      if (detailViewport) detailViewport.manual = false;
      fitMode = "full";
      fitGraph();
    },
    scale(factor) {
      syncViewport();
      const before = d3.zoomTransform(element);
      svg.call(zoom.scaleBy, factor);
      if (d3.zoomTransform(element).k !== before.k) recordManualView();
    },
  };
}
