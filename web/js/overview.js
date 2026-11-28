"use strict";

function buildOverview({ eonid, nodes, edges }) {
  const applications = new Map(nodes.filter((node) => node.type === "APPLICATION").map((node) => [node.id, node]));
  const rules = new Map(nodes.filter((node) => node.type === "RULE").map((node) => [node.id, {
    node, source: new Map(), destination: new Map(),
  }]));
  const apps = new Map();
  const relations = new Map();
  const unresolved = { ruleIds: new Set() };

  for (const edge of edges) {
    if (edge.type !== sourceRule && edge.type !== ruleDestination) continue;
    const source = edge.type === sourceRule;
    const rule = rules.get(source ? edge.target : edge.source);
    const app = applications.get(source ? edge.source : edge.target);
    if (!rule || !app) continue;
    const role = source ? "source" : "destination";
    const id = applicationEONID(app);
    if (!rule[role].has(id)) rule[role].set(id, new Set());
    rule[role].get(id).add(app);
  }

  for (const { node, source, destination } of rules.values()) {
    for (const [role, endpoints] of [["source", source], ["destination", destination]]) {
      for (const [id, aliases] of endpoints) {
        if (!apps.has(id)) apps.set(id, { node: aliases.values().next().value, recorded: new Set(), observed: new Set() });
        const { recorded, observed } = apps.get(id);
        const name = endpointName(node, role);
        if (name) recorded.add(name);
        for (const app of aliases) {
          for (const observedName of applicationNames(app.properties ?? {})) observed.add(observedName);
        }
      }
    }
    // Older snapshots can contain a partial or ambiguous endpoint pair.
    // Keep the Rule available for inspection without inventing a directed pair.
    if (source.size !== 1 || destination.size !== 1) {
      unresolved.ruleIds.add(node.id);
      continue;
    }
    const from = source.keys().next().value;
    const to = destination.keys().next().value;
    const key = JSON.stringify([from, to]);
    const direction = from === to ? "self" : to === eonid ? "inbound" : "outbound";
    if (!relations.has(key)) relations.set(key, { key, from, to, direction, ruleIds: new Set() });
    relations.get(key).ruleIds.add(node.id);
  }
  return { eonid, apps, relations: [...relations.values()], unresolved };
}

function relationTitle(relation) {
  return relation.direction ? `${relation.from} → ${relation.to}` : "Unresolved endpoints";
}

function layoutOverview(overview) {
  const { apps, eonid, relations } = overview;
  const width = graphLayoutWidth;
  const peers = new Map();
  for (const relation of relations) {
    if (relation.direction === "self") continue;
    const peer = relation.direction === "inbound" ? relation.from : relation.to;
    if (!peers.has(peer)) peers.set(peer, []);
    peers.get(peer).push(relation);
  }
  const left = [];
  const right = [];
  const both = [];
  for (const [peer, pair] of [...peers].sort(([a], [b]) => d3.ascending(a, b))) {
    if (pair.length > 1) both.push(peer);
    else (pair[0].direction === "inbound" ? left : right).push(peer);
  }
  for (const peer of both) (left.length <= right.length ? left : right).push(peer);

  const pointByID = new Map();
  const points = [];
  function card(id, x, y) {
    const { node, recorded, observed } = apps.get(id);
    const labels = applicationLabel(node, [...(recorded.size ? recorded : observed)].sort());
    const point = { node, labels, key: id, x, y, fixed: true, label: id === eonid ? "Searched application" : "" };
    pointByID.set(id, point);
    points.push(point);
  }

  const columnInset = 156;
  const maxPeers = Math.max(left.length, right.length);
  const hubX = left.length && right.length ? width / 2
    : left.length ? width - columnInset : right.length ? columnInset : width / 2;
  const hubY = Math.min(300, 110 + Math.max(0, maxPeers - 1) * 51);
  card(eonid, hubX, hubY);
  const hubPorts = new Map();
  for (const [column, x] of [[left, columnInset], [right, width - columnInset]]) {
    const start = Math.max(110, hubY - (column.length - 1) * 51);
    column.forEach((id, index) => card(id, x, start + index * 102));
    const ordered = column.flatMap((id) => peers.get(id).slice()
      .sort((a, b) => d3.ascending(a.direction, b.direction)));
    const spacing = Math.min(18, 54 / Math.max(1, ordered.length - 1));
    ordered.forEach(({ key }, index) => hubPorts.set(key, hubY + (index - (ordered.length - 1) / 2) * spacing));
  }

  const connections = relations.map((relation) => {
    const { from, to, direction } = relation;
    const source = pointByID.get(from);
    const dest = pointByID.get(to);
    if (direction === "self") {
      const x = source.x;
      const y = source.y - nodeHeight / 2;
      return { relation, path: `M${x - 36},${y - 3} C${x - 122},${y - 90} ${x + 122},${y - 90} ${x + 36},${y - 5}`,
        x, y: y - 68 };
    }
    const inbound = direction === "inbound";
    const peer = inbound ? source : dest;
    const hub = inbound ? dest : source;
    const side = Math.sign(hub.x - peer.x);
    const offset = inbound ? -15 : 15;
    const peerX = peer.x + side * (nodeWidth / 2 + 4);
    const hubX = hub.x - side * (nodeWidth / 2 + 4);
    const peerY = peer.y + offset;
    const endY = hubPorts.get(relation.key);
    const bendX = (peerX + hubX) / 2;
    const path = inbound
      ? `M${peerX},${peerY} C${bendX},${peerY} ${bendX},${endY} ${hubX},${endY}`
      : `M${hubX},${endY} C${bendX},${endY} ${bendX},${peerY} ${peerX},${peerY}`;
    // Position the count one quarter of the way along the curve from its peer.
    return { relation, path, x: peerX + (hubX - peerX) * .296875, y: peerY + (endY - peerY) * .15625 };
  });
  return { points, connections, links: [], headings: [], groupSections: [], visible: new Set(points.map(({ node }) => node.id)) };
}
