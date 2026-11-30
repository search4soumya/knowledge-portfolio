(function () {
  "use strict";

  const NODE_W = Math.round(198 * 0.75);
  const NODE_MIN_H = 102;
  const NODE_FONT = "600 16px Segoe UI, Arial";
  const NODE_FONT_SIZE = 16;
  const NODE_LINE_GAP = 22;
  const H_GAP = 118;
  const V_GAP = 156;
  const FOREST_GAP = 180;
  const TAG_FONT = "700 13px Segoe UI, Arial";
  const TAG_H = 20;
  const TAG_MIN_W = 86;
  const TAG_START_INSET = 10;
  const TAG_TEXT_PAD = 18;
  const PAD = 90;
  const TAG_EDGE_PAD = 40;
  const EXPORT_PAD = 28;
  const REL_COLOR = "#c62828";
  const PROD_REL_COLOR = "#1565c0";
  const HIER_COLOR = "#2b2b2b";
  const SKIP_PROD_REL_TYPES = new Set(["bundled", "subscriptionRelation"]);
  const TYPE_RANK = {
    mobileOffer: 0,
    mobilePlan: 1,
    sim: 2,
    mobileAddon: 3,
  };

  function sortChildren(node) {
    node.children.sort((a, b) => {
      const rankA = TYPE_RANK[a.offeringType];
      const rankB = TYPE_RANK[b.offeringType];
      return (rankA == null ? 50 : rankA) - (rankB == null ? 50 : rankB);
    });
    node.children.forEach(sortChildren);
  }

  const measureCanvas = document.createElement("canvas");
  const measureCtx = measureCanvas.getContext("2d");

  const svg = document.getElementById("stage");
  const metaEl = document.getElementById("meta");
  const detailsEl = document.getElementById("detailsBody");
  const parseErrorEl = document.getElementById("parseError");
  const jsonTreeEl = document.getElementById("jsonTree");
  const jsonPasteEl = document.getElementById("jsonPaste");
  const tooltipEl = document.getElementById("relTooltip");

  const state = {
    model: null,
    jsonSource: null,
    selectedId: null,
    view: { x: 40, y: 40, k: 1 },
    dragging: false,
    last: { x: 0, y: 0 },
    suppressBackgroundClick: false,
    showItemRel: true,
    showProdRel: false,
    showActions: true,
    showRealItemId: false,
    showProductId: false,
    minimalJson: false,
    jsonCollapsed: false,
    detailsCollapsed: false,
  };

  const MINIMAL_KEYS = {
    order: ["id", "state", "productOrderRelationship", "productOrderItemRelationship", "productOrderItem"],
    item: ["id", "action", "state", "productOffering", "product", "productOrderItem", "productOrderItemRelationship", "productOrderRelationship"],
    offering: ["id", "productOfferingTypeGroup", "primary"],
    product: ["id", "referenceId", "status", "productCharacteristic", "productCharacteristics", "productRelationship"],
    "prod-rel": ["relationshipType", "@type", "product"],
  };

  function inferJsonKind(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return "any";
    if (Array.isArray(value.productOrderItem) && (value.orderDate || value.state || value.id)) return "order";
    if (value.productOffering || value.productOrderItemRelationship || Object.prototype.hasOwnProperty.call(value, "action")) return "item";
    if (value.productOfferingTypeGroup != null || value.productOfferingClassification != null) return "offering";
    if (value.productRelationship || value.productCharacteristic || value.referenceId) return "product";
    if (value.relationshipType && value.product) return "prod-rel";
    return "any";
  }

  function nextJsonKind(parentKind, key, childValue) {
    if (Array.isArray(childValue)) {
      if (key === "productOrderItem") return "item-array";
      if (key === "productRelationship") return "prod-rel-array";
      if (key === "productOrderItemRelationship" || key === "productOrderRelationship") return "rel-array";
      if (key === "productCharacteristic" || key === "productCharacteristics") return "char-array";
      return "array";
    }
    if (parentKind === "item-array") return "item";
    if (parentKind === "prod-rel-array") return "prod-rel";
    if (parentKind === "rel-array") return "rel";
    if (parentKind === "char-array") return "char";
    if (key === "productOffering") return "offering";
    if (key === "product") return "product";
    return inferJsonKind(childValue);
  }

  function visibleJsonKeys(kind, obj) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [];
    const all = Object.keys(obj);
    if (!state.minimalJson) return all;
    const allowed = MINIMAL_KEYS[kind];
    if (!allowed) return all;
    return allowed.filter((key) => Object.prototype.hasOwnProperty.call(obj, key));
  }

  function projectMinimalJson(value, kind) {
    if (value == null || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      const itemKind = nextJsonKind(kind, 0, value[0]);
      const childKind = kind === "item-array" ? "item"
        : kind === "prod-rel-array" ? "prod-rel"
        : kind === "rel-array" ? "rel"
        : kind === "char-array" ? "char"
        : itemKind;
      return value.map((entry) => projectMinimalJson(entry, childKind));
    }
    const keys = visibleJsonKeys(kind, value);
    const out = {};
    keys.forEach((key) => {
      out[key] = projectMinimalJson(value[key], nextJsonKind(kind, key, value[key]));
    });
    return out;
  }

  function measure(text, font) {
    measureCtx.font = font;
    return measureCtx.measureText(text).width;
  }

  function wrapText(text, maxWidth, font) {
    const words = String(text || "").split(/\s+/).filter(Boolean);
    if (!words.length) return ["Untitled"];
    const lines = [];
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const trial = current + " " + words[i];
      if (measure(trial, font) <= maxWidth) current = trial;
      else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
    if (lines.length <= 2) return lines;
    const rest = lines.slice(1).join(" ");
    let clipped = rest;
    while (clipped.length > 4 && measure(clipped + "…", font) > maxWidth) {
      clipped = clipped.slice(0, -1);
    }
    return [lines[0], clipped + "…"];
  }

  function shortAction(action) {
    if (!action) return "";
    return String(action)
      .replace(/^replace offer from$/i, "replace from")
      .replace(/^replace offer to$/i, "replace to");
  }

  function lastItemIdDigits(id) {
    const text = String(id || "");
    const digits = text.replace(/\D/g, "");
    const source = digits || text;
    return source.slice(-4);
  }

  function nodeLabelLines(node) {
    const name = node.offeringName || "Untitled";
    const nameLines = wrapText(name, NODE_W - 14, NODE_FONT);
    let idLabel = "";
    if (state.showRealItemId) {
      const last4 = lastItemIdDigits(node.id);
      if (last4) idLabel = "(" + last4 + ")";
    } else {
      idLabel = "(OI" + (node.oiIndex || "1") + ")";
    }
    return idLabel ? nameLines.concat(idLabel) : nameLines;
  }

  function tagSpecs(node) {
    const tags = [];
    if (state.showActions && node.action) {
      tags.push({ text: shortAction(node.action), fill: "#ffffff", color: "#1a2332", stroke: "#94a3b8" });
    }
    if (node.classification) {
      tags.push({ text: node.classification, fill: "#ffe9a3", color: "#1a2332", stroke: "#e0c36a" });
    }
    if (node.offeringType) {
      tags.push({ text: node.offeringType, fill: "#3f6f8f" });
    }
    if (state.showProductId && node.productId) {
      tags.push({ text: String(node.productId), fill: "#0f5f5b" });
    }
    return tags;
  }

  function tagWidthFor(text) {
    return Math.max(TAG_MIN_W, measure(text, TAG_FONT) + TAG_TEXT_PAD);
  }

  function widestTagWidth(node) {
    const tags = tagSpecs(node);
    if (!tags.length) return 0;
    return tags.reduce((max, tag) => Math.max(max, tagWidthFor(tag.text)), 0);
  }

  function tagOverflow(node) {
    const width = widestTagWidth(node);
    return width ? width - TAG_START_INSET : 10;
  }

  function tagRightEdge(node) {
    const tagW = widestTagWidth(node);
    const nodeRight = node.x + node.w / 2;
    return tagW ? nodeRight - TAG_START_INSET + tagW : nodeRight;
  }

  function assignOiIndexes(nodes, prefix) {
    nodes.forEach((node, index) => {
      node.oiIndex = prefix ? prefix + "." + (index + 1) : String(index + 1);
      assignOiIndexes(node.children, node.oiIndex);
    });
  }

  function relationshipLabel(types) {
    const unique = [];
    (types || []).forEach((type) => {
      const value = String(type || "").trim();
      if (value && unique.indexOf(value) === -1) unique.push(value);
    });
    return unique.join("/") || "relationship";
  }

  function isKeep(type) {
    return /keep/i.test(type || "");
  }

  function pairKey(a, b) {
    return a < b ? a + "||" + b : b + "||" + a;
  }

  function walkItems(order) {
    const nodes = [];
    const byId = new Map();
    const byProductId = new Map();

    function visit(item, parentId, depth) {
      const offering = item.productOffering || {};
      const product = item.product || {};
      const lines = wrapText(
        offering.name || product.name || "Untitled",
        NODE_W - 14,
        NODE_FONT
      );
      const node = {
        id: item.id,
        parentId,
        depth,
        action: item.action || "",
        state: item.state || "",
        quantity: item.quantity,
        offeringName: offering.name || product.name || "Untitled",
        offeringType: offering.productOfferingTypeGroup || offering["@type"] || "",
        classification: offering.productOfferingClassification || "",
        productId: product.id || "",
        productName: product.name || "",
        itemRelationships: item.productOrderItemRelationship || [],
        productRelationships: product.productRelationship || [],
        children: [],
        dangling: [],
        lines,
        w: NODE_W,
        h: NODE_MIN_H,
        x: 0,
        y: 0,
        raw: item,
      };
      nodes.push(node);
      byId.set(node.id, node);
      if (node.productId) byProductId.set(String(node.productId), node);
      for (const child of item.productOrderItem || []) {
        node.children.push(visit(child, item.id, depth + 1));
      }
      return node;
    }

    const roots = (order.productOrderItem || []).map((item) => visit(item, null, 0));
    return { nodes, byId, byProductId, roots, order };
  }

  function layout(model) {
    function measureSubtree(node) {
      if (!node.children.length) {
        node.subtreeW = node.w + tagOverflow(node);
        return;
      }
      node.children.forEach(measureSubtree);
      const childrenW =
        node.children.reduce((sum, child) => sum + child.subtreeW, 0) +
        H_GAP * (node.children.length - 1);
      node.subtreeW = Math.max(node.w + tagOverflow(node), childrenW);
    }

    function place(node, left, top) {
      node.x = left + node.subtreeW / 2;
      node.y = top;
      if (!node.children.length) return;
      const childrenW =
        node.children.reduce((sum, child) => sum + child.subtreeW, 0) +
        H_GAP * (node.children.length - 1);
      let cursor = left + (node.subtreeW - childrenW) / 2;
      for (const child of node.children) {
        place(child, cursor, top + node.h + V_GAP);
        cursor += child.subtreeW + H_GAP;
      }
    }

    model.roots.forEach(sortChildren);
    assignOiIndexes(model.roots, "");
    model.roots.forEach(measureSubtree);
    let x = 0;
    let maxBottom = 0;
    let maxRight = 0;
    for (const root of model.roots) {
      place(root, x, 168);
      x += root.subtreeW + FOREST_GAP;
    }
    for (const node of model.nodes) {
      maxRight = Math.max(maxRight, tagRightEdge(node));
      maxBottom = Math.max(maxBottom, node.y + node.h);
    }
    model.width = maxRight + PAD + TAG_EDGE_PAD;
    model.height = maxBottom + 230;
  }

  function ancestorSet(node, byId) {
    const ids = new Set();
    let cur = node;
    while (cur && cur.parentId) {
      ids.add(cur.parentId);
      cur = byId.get(cur.parentId);
    }
    return ids;
  }

  function descendantSet(node) {
    const ids = new Set();
    (function walk(n) {
      for (const child of n.children) {
        ids.add(child.id);
        walk(child);
      }
    })(node);
    return ids;
  }

  function collectRelationships(model) {
    const itemRels = [];
    const seenPairs = new Map();
    const danglingByNode = new Map();

    function addItemRel(from, to, type, raw) {
      if (!from) return;
      if (!to) {
        if (!danglingByNode.has(from.id)) danglingByNode.set(from.id, []);
        danglingByNode.get(from.id).push(raw);
        from.dangling = danglingByNode.get(from.id);
        return;
      }
      if (from.id === to.id) return;
      const key = pairKey(from.id, to.id);
      let rel = seenPairs.get(key);
      if (!rel) {
        rel = {
          a: from,
          b: to,
          types: [],
          kind: "orderItem",
          arrows: { atA: false, atB: false },
        };
        seenPairs.set(key, rel);
        itemRels.push(rel);
      }
      if (type && rel.types.indexOf(type) === -1) rel.types.push(type);
      if (to.id === rel.a.id) rel.arrows.atA = true;
      if (to.id === rel.b.id) rel.arrows.atB = true;
      if (isKeep(type)) {
        rel.arrows.atA = true;
        rel.arrows.atB = true;
      }
    }

    model.nodes.forEach((node) => {
      node.dangling = [];
    });

    for (const node of model.nodes) {
      for (const rel of node.itemRelationships) {
        addItemRel(
          node,
          model.byId.get(rel.id),
          rel.relationshipType || rel["@type"] || "related",
          rel
        );
      }
    }

    const prodRels = [];
    const prodSeen = new Set();
    for (const node of model.nodes) {
      const ancestors = ancestorSet(node, model.byId);
      const descendants = descendantSet(node);
      for (const rel of node.productRelationships) {
        const type = rel.relationshipType || "related";
        if (SKIP_PROD_REL_TYPES.has(type)) continue;
        const targetProductId = rel.product && rel.product.id;
        if (!targetProductId) continue;
        const target = model.byProductId.get(String(targetProductId));
        if (!target || target.id === node.id) continue;
        if (ancestors.has(target.id) || descendants.has(target.id)) continue;
        const key = pairKey(node.id, target.id) + "||" + type;
        if (prodSeen.has(key)) continue;
        prodSeen.add(key);
        prodRels.push({
          a: node,
          b: target,
          types: [type],
          kind: "product",
          arrows: { atA: false, atB: true },
        });
      }
    }

    return { itemRels, prodRels };
  }

  function relPath(a, b, lane, laneCount, goAbove, startBias, endBias) {
    const x1 = a.x + a.w * (startBias || 0);
    const x2 = b.x + b.w * (endBias || 0);
    const frac = (lane + 1) / ((laneCount || 1) + 1);
    const labelX = x1 + (x2 - x1) * frac;
    if (goAbove) {
      const y1 = a.y;
      const y2 = b.y;
      const midY = Math.min(y1, y2) - 108 - lane * 28;
      return {
        d: `M ${x1} ${y1} L ${x1} ${midY} L ${x2} ${midY} L ${x2} ${y2}`,
        labelX,
        labelY: midY - 8,
      };
    }
    const y1 = a.y + a.h;
    const y2 = b.y + b.h;
    const midY = Math.max(y1, y2) + 58 + lane * 30;
    return {
      d: `M ${x1} ${y1} L ${x1} ${midY} L ${x2} ${midY} L ${x2} ${y2}`,
      labelX,
      labelY: midY - 8,
    };
  }

  function el(name, attrs, children) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== false) {
        node.setAttribute(key, String(value));
      }
    });
    (children || []).forEach((child) => {
      if (typeof child === "string") node.appendChild(document.createTextNode(child));
      else if (child) node.appendChild(child);
    });
    return node;
  }

  function clearSvg() {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
  }

  function showRelTooltip(event, payload) {
    tooltipEl.textContent = payload;
    tooltipEl.style.display = "block";
    moveRelTooltip(event);
  }

  function moveRelTooltip(event) {
    const pad = 14;
    let left = event.clientX + 14;
    let top = event.clientY + 14;
    const width = 420;
    const height = 320;
    if (left + width > window.innerWidth - pad) left = event.clientX - width - 8;
    if (top + 160 > window.innerHeight - pad) top = event.clientY - 170;
    tooltipEl.style.left = Math.max(8, left) + "px";
    tooltipEl.style.top = Math.max(8, top) + "px";
  }

  function hideRelTooltip() {
    tooltipEl.style.display = "none";
  }

  function render() {
    clearSvg();
    const model = state.model;
    if (!model) return;

    const defs = el("defs", {}, [
      el("filter", { id: "nodeShadow", x: "-20%", y: "-20%", width: "140%", height: "160%" }, [
        el("feDropShadow", {
          dx: "2.2",
          dy: "3",
          stdDeviation: "1.6",
          "flood-color": "#000",
          "flood-opacity": "0.35",
        }),
      ]),
      el("linearGradient", { id: "nodeFill", x1: "0", y1: "0", x2: "0", y2: "1" }, [
        el("stop", { offset: "0%", "stop-color": "#c5def3" }),
        el("stop", { offset: "100%", "stop-color": "#9ec4e4" }),
      ]),
      el("marker", {
        id: "arrowRel",
        viewBox: "0 0 10 8",
        markerWidth: "11",
        markerHeight: "9",
        refX: "9",
        refY: "4",
        orient: "auto-start-reverse",
        markerUnits: "userSpaceOnUse",
      }, [el("polygon", { points: "0 0, 10 4, 0 8", fill: REL_COLOR })]),
      el("marker", {
        id: "arrowProd",
        viewBox: "0 0 10 8",
        markerWidth: "11",
        markerHeight: "9",
        refX: "9",
        refY: "4",
        orient: "auto-start-reverse",
        markerUnits: "userSpaceOnUse",
      }, [el("polygon", { points: "0 0, 10 4, 0 8", fill: PROD_REL_COLOR })]),
    ]);

    const root = el("g", { id: "viewport" });
    const frame = el("g", { class: "frame" });
    const relLayer = el("g", { class: "rels" });
    const hierLayer = el("g", { class: "hierarchy" });
    const nodeLayer = el("g", { class: "nodes" });

    const frameW = Math.max(640, model.width);
    const frameH = Math.max(360, model.height);
    frame.appendChild(
      el("rect", {
        x: 8,
        y: 8,
        width: frameW,
        height: frameH,
        rx: "6",
        fill: "#fff",
        stroke: "#222",
        "stroke-width": "1.6",
      })
    );
    frame.appendChild(
      el("text", {
        x: frameW / 2,
        y: frameH - 22,
        "text-anchor": "middle",
        "font-size": "45",
        "font-family": "Segoe UI, Arial",
        fill: "#222",
      }, [model.order["@type"] || "ProductOrder"])
    );

    for (const parent of model.nodes) {
      if (!parent.children.length) continue;
      const px = parent.x;
      const py = parent.y + parent.h;
      const midY = py + V_GAP / 2 - 8;
      const first = parent.children[0];
      const last = parent.children[parent.children.length - 1];
      hierLayer.appendChild(
        el("path", {
          d: `M ${px} ${py} L ${px} ${midY}`,
          fill: "none",
          stroke: HIER_COLOR,
          "stroke-width": "1.6",
        })
      );
      if (parent.children.length > 1) {
        hierLayer.appendChild(
          el("path", {
            d: `M ${first.x} ${midY} L ${last.x} ${midY}`,
            fill: "none",
            stroke: HIER_COLOR,
            "stroke-width": "1.6",
          })
        );
      }
      for (const child of parent.children) {
        hierLayer.appendChild(
          el("path", {
            d: `M ${child.x} ${midY} L ${child.x} ${child.y}`,
            fill: "none",
            stroke: HIER_COLOR,
            "stroke-width": "1.6",
          })
        );
      }
    }

    const rels = collectRelationships(model);
    const laneGroups = new Map();
    function groupKey(rel) {
      const goAbove = rel.kind === "product" || Math.min(rel.a.depth, rel.b.depth) === 0;
      return (goAbove ? "up" : "down") + ":" + Math.min(rel.a.depth, rel.b.depth) + ":" + rel.kind;
    }
    const visibleRels = []
      .concat(state.showItemRel ? rels.itemRels : [])
      .concat(state.showProdRel ? rels.prodRels : []);
    visibleRels.forEach((rel) => {
      const key = groupKey(rel);
      if (!laneGroups.has(key)) laneGroups.set(key, []);
      laneGroups.get(key).push(rel);
    });
    function laneInfo(rel) {
      const group = laneGroups.get(groupKey(rel)) || [rel];
      return { lane: Math.max(0, group.indexOf(rel)), count: group.length };
    }

    function drawRel(rel, color, markerId) {
      const goAbove = rel.kind === "product" || Math.min(rel.a.depth, rel.b.depth) === 0;
      const info = laneInfo(rel);
      const startBias = rel.kind === "product" ? 0.30 : 0;
      const endBias = rel.kind === "product" ? -0.10 : 0;
      const path = relPath(rel.a, rel.b, info.lane, info.count, goAbove, startBias, endBias);
      const pathEl = el("path", {
        d: path.d,
        fill: "none",
        stroke: color,
        "stroke-width": "1.7",
        "stroke-dasharray": "5 4",
        "marker-start": rel.arrows.atA ? markerId : null,
        "marker-end": rel.arrows.atB ? markerId : null,
      });
      const label = relationshipLabel(rel.types);
      pathEl.appendChild(el("title", {}, [label]));
      relLayer.appendChild(pathEl);
      const font = "italic 16px Segoe UI";
      const slash = label.indexOf("/");
      const lines = slash > 0 && measure(label, font) > 220
        ? [label.slice(0, slash), label.slice(slash)]
        : [label];
      const labelWidth = Math.min(320, Math.max(...lines.map((line) => measure(line, font))) + 14);
      const labelHeight = 18 * lines.length + 4;
      relLayer.appendChild(
        el("rect", {
          x: path.labelX - labelWidth / 2,
          y: path.labelY - (lines.length === 1 ? 14 : 26),
          width: labelWidth,
          height: labelHeight,
          rx: "2",
          fill: "#fff",
          opacity: "0.94",
        })
      );
      lines.forEach((line, idx) => {
        relLayer.appendChild(
          el("text", {
            x: path.labelX,
            y: path.labelY + idx * 18 - (lines.length === 1 ? 0 : 10),
            "text-anchor": "middle",
            "font-size": "16",
            "font-style": "italic",
            "font-family": "Segoe UI, Arial",
            fill: color,
          }, [line])
        );
      });
    }

    if (state.showItemRel) {
      rels.itemRels.forEach((rel) => drawRel(rel, REL_COLOR, "url(#arrowRel)"));
    }
    if (state.showProdRel) {
      rels.prodRels.forEach((rel) => drawRel(rel, PROD_REL_COLOR, "url(#arrowProd)"));
    }

    for (const node of model.nodes) {
      const g = el("g", {
        class: "poi-node",
        transform: `translate(${node.x - node.w / 2}, ${node.y})`,
        "data-id": node.id,
        style: "cursor:pointer",
      });
      const selected = state.selectedId === node.id;
      g.appendChild(
        el("rect", {
          x: 0,
          y: 0,
          width: node.w,
          height: node.h,
          rx: "8",
          fill: "url(#nodeFill)",
          stroke: selected ? "#1d4e89" : "#5b8eb8",
          "stroke-width": selected ? "2.4" : "1.3",
          filter: "url(#nodeShadow)",
        })
      );
      const labelLines = nodeLabelLines(node);
      labelLines.forEach((line, idx) => {
        g.appendChild(
          el("text", {
            x: node.w / 2,
            y: node.h / 2 - ((labelLines.length - 1) * (NODE_LINE_GAP / 2)) + idx * NODE_LINE_GAP,
            "text-anchor": "middle",
            "dominant-baseline": "middle",
            "font-size": String(NODE_FONT_SIZE),
            "font-weight": "600",
            "font-family": "Segoe UI, Arial",
            fill: "#1a365d",
          }, [line])
        );
      });
      const tags = tagSpecs(node);
      let tagY = node.h - TAG_H + 2;
      tags.forEach((tag) => {
        const tagW = tagWidthFor(tag.text);
        const tx = node.w - TAG_START_INSET;
        g.appendChild(
          el("path", {
            d: `M ${tx} ${tagY} L ${tx + tagW - 7} ${tagY} L ${tx + tagW} ${tagY + TAG_H / 2} L ${tx + tagW - 7} ${tagY + TAG_H} L ${tx} ${tagY + TAG_H} Z`,
            fill: tag.fill,
            stroke: tag.stroke || "#1a1a1a",
            "stroke-width": "0.8",
          })
        );
        g.appendChild(
          el("text", {
            x: tx + tagW / 2 - 2,
            y: tagY + TAG_H / 2 + 1,
            "text-anchor": "middle",
            "dominant-baseline": "middle",
            "font-size": "13",
            "font-weight": "700",
            "font-family": "Segoe UI, Arial",
            fill: tag.color || "#fff",
          }, [tag.text])
        );
        tagY -= TAG_H + 4;
      });
      if (node.dangling && node.dangling.length) {
        const bang = el("g", {
          class: "missing-rel",
          transform: "translate(-7,-8)",
          style: "cursor:help",
        });
        bang.appendChild(el("circle", { cx: "8", cy: "8", r: "8", fill: "#dc2626", stroke: "#fff", "stroke-width": "1.4" }));
        bang.appendChild(
          el("text", {
            x: "8",
            y: "9",
            "text-anchor": "middle",
            "dominant-baseline": "middle",
            "font-size": "12",
            "font-weight": "800",
            "font-family": "Segoe UI, Arial",
            fill: "#fff",
          }, [node.dangling.length > 1 ? String(node.dangling.length) : "!"])
        );
        const payload = node.dangling.length === 1
          ? JSON.stringify(node.dangling[0], null, 2)
          : node.dangling.map((rel, idx) => "// " + (idx + 1) + "\n" + JSON.stringify(rel, null, 2)).join("\n\n");
        bang.addEventListener("pointerenter", (event) => {
          event.stopPropagation();
          showRelTooltip(event, payload);
        });
        bang.addEventListener("pointermove", (event) => {
          event.stopPropagation();
          moveRelTooltip(event);
        });
        bang.addEventListener("pointerleave", hideRelTooltip);
        bang.addEventListener("pointerdown", (event) => event.stopPropagation());
        g.appendChild(bang);
      }
      g.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
      });
      g.addEventListener("click", (event) => {
        event.stopPropagation();
        event.stopImmediatePropagation();
        state.suppressBackgroundClick = true;
        selectNode(node.id);
        setTimeout(() => {
          state.suppressBackgroundClick = false;
        }, 0);
      });
      nodeLayer.appendChild(g);
    }

    root.appendChild(frame);
    root.appendChild(relLayer);
    root.appendChild(hierLayer);
    root.appendChild(nodeLayer);
    svg.appendChild(defs);
    svg.appendChild(root);
    applyView();
  }

  function applyView() {
    const viewport = svg.querySelector("#viewport");
    if (!viewport) return;
    const { x, y, k } = state.view;
    viewport.setAttribute("transform", `translate(${x},${y}) scale(${k})`);
  }

  function refreshDiagram() {
    if (!state.model) return;
    layout(state.model);
    if (state.selectedId) selectNode(state.selectedId);
    else render();
    requestAnimationFrame(fitView);
  }

  function fitView() {
    if (!state.model) return;
    const wrap = svg.getBoundingClientRect();
    const width = Math.max(200, wrap.width);
    const height = Math.max(200, wrap.height);
    const contentW = state.model.width + 20;
    const contentH = state.model.height + 20;
    const k = Math.min(1.15, width / contentW, height / contentH);
    state.view.k = k;
    state.view.x = (width - contentW * k) / 2;
    state.view.y = 6;
    applyView();
  }

  function exportFileName(ext) {
    const id = (state.model && state.model.order && state.model.order.id) || "product-order";
    const safe = String(id).replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
    return (safe || "product-order") + "-tree." + ext;
  }

  function buildExportSvg() {
    const clone = svg.cloneNode(true);
    clone.removeAttribute("class");
    clone.removeAttribute("style");
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
    const viewport = clone.querySelector("#viewport");
    if (viewport) viewport.setAttribute("transform", "translate(" + EXPORT_PAD + "," + EXPORT_PAD + ")");
    const frameW = Math.max(640, state.model.width);
    const frameH = Math.max(360, state.model.height);
    const width = Math.ceil(frameW + 16 + EXPORT_PAD * 2);
    const height = Math.ceil(frameH + 16 + EXPORT_PAD * 2);
    clone.setAttribute("width", String(width));
    clone.setAttribute("height", String(height));
    clone.setAttribute("viewBox", "0 0 " + width + " " + height);
    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("width", String(width));
    bg.setAttribute("height", String(height));
    bg.setAttribute("fill", "#ffffff");
    clone.insertBefore(bg, clone.firstChild);
    return { node: clone, width: width, height: height };
  }

  function loadSvgImage(svgNode) {
    const xml = new XMLSerializer().serializeToString(svgNode);
    const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    return new Promise((resolve, reject) => {
      const img = new Image();
      const failOver = () => {
        URL.revokeObjectURL(blobUrl);
        const dataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
        const fallback = new Image();
        fallback.onload = () => resolve(fallback);
        fallback.onerror = () => reject(new Error("Could not rasterize the product order tree."));
        fallback.src = dataUrl;
      };
      img.onload = () => {
        URL.revokeObjectURL(blobUrl);
        resolve(img);
      };
      img.onerror = failOver;
      img.src = blobUrl;
    });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function exportTreeImage(format) {
    if (!state.model) {
      setError("Load a product order before exporting an image.");
      return;
    }
    setError("");
    const jpeg = format === "jpeg";
    const mime = jpeg ? "image/jpeg" : "image/png";
    const ext = jpeg ? "jpg" : "png";
    const btn = document.getElementById("btnExport");
    const previous = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Exporting…";
    try {
      const prepared = buildExportSvg();
      const image = await loadSvgImage(prepared.node);
      const maxSide = 8192;
      const scale = Math.min(2, maxSide / prepared.width, maxSide / prepared.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(prepared.width * scale));
      canvas.height = Math.max(1, Math.round(prepared.height * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((out) => {
          if (out) resolve(out);
          else reject(new Error("Browser could not encode the " + ext.toUpperCase() + " image."));
        }, mime, jpeg ? 0.92 : undefined);
      });
      downloadBlob(blob, exportFileName(ext));
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      btn.disabled = false;
      btn.textContent = previous;
    }
  }

  function closeExportMenu() {
    const menu = document.getElementById("exportMenu");
    const btn = document.getElementById("btnExport");
    if (!menu || !btn) return;
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
  }

  function syncPanelLayout() {
    const workspace = document.querySelector(".workspace") || document.body;
    workspace.classList.toggle("json-collapsed", state.jsonCollapsed);
    workspace.classList.toggle("details-collapsed", state.detailsCollapsed);
    const showJson = document.getElementById("btnShowJson");
    const showDetails = document.getElementById("btnShowDetails");
    const maxBtn = document.getElementById("btnMaxView");
    if (showJson) showJson.hidden = !state.jsonCollapsed;
    if (showDetails) showDetails.hidden = !state.detailsCollapsed;
    if (maxBtn) {
      const bothHidden = state.jsonCollapsed && state.detailsCollapsed;
      maxBtn.textContent = bothHidden ? "Show panels" : "Max view";
      maxBtn.title = bothHidden ? "Show JSON and details panels" : "Collapse side panels for a larger tree";
    }
    requestAnimationFrame(() => {
      if (state.model) fitView();
    });
  }

  function setPanelCollapsed(side, collapsed) {
    if (side === "json") state.jsonCollapsed = collapsed;
    else state.detailsCollapsed = collapsed;
    syncPanelLayout();
  }

  function handlePanelAction(action) {
    if (action === "hide-json") setPanelCollapsed("json", true);
    else if (action === "show-json") setPanelCollapsed("json", false);
    else if (action === "hide-details") setPanelCollapsed("details", true);
    else if (action === "show-details") setPanelCollapsed("details", false);
    else if (action === "max-view") {
      const expand = state.jsonCollapsed && state.detailsCollapsed;
      state.jsonCollapsed = !expand;
      state.detailsCollapsed = !expand;
      syncPanelLayout();
    }
  }

  function selectNode(id) {
    state.selectedId = id;
    render();
    const node = state.model && state.model.byId.get(id);
    if (!node) return;
    const rels = collectRelationships(state.model);
    const related = []
      .concat(rels.itemRels, rels.prodRels)
      .filter((rel) => rel.a.id === id || rel.b.id === id);
    const missing = (node.dangling || [])
      .map((rel) => `<li><strong>${escapeHtml(rel.relationshipType || rel["@type"] || "related")}</strong> → missing ${escapeHtml(rel.id || "")}</li>`)
      .join("");

    detailsEl.className = "";
    detailsEl.innerHTML = `
      <div class="pill">${escapeHtml(node.offeringType || "item")}</div>
      <div class="kv">
        <dt>Offering</dt><dd>${escapeHtml(node.offeringName)}</dd>
        <dt>Action</dt><dd>${escapeHtml(node.action || "—")}</dd>
        <dt>State</dt><dd>${escapeHtml(node.state || "—")}</dd>
        <dt>Quantity</dt><dd>${escapeHtml(node.quantity == null ? "—" : String(node.quantity))}</dd>
        <dt>OI label</dt><dd>OI${escapeHtml(node.oiIndex || "—")}</dd>
        <dt>Item id</dt><dd>${escapeHtml(node.id)}${lastItemIdDigits(node.id) ? " (" + escapeHtml(lastItemIdDigits(node.id)) + ")" : ""}</dd>
        <dt>Product id</dt><dd>${escapeHtml(node.productId || "—")}</dd>
        <dt>Class</dt><dd>${escapeHtml(node.classification || "—")}</dd>
        <dt>Type group</dt><dd>${escapeHtml(node.offeringType || "—")}</dd>
      </div>
      <ul class="rel-list">${
        related.length || missing
          ? related
              .map((rel) => {
                const other = rel.a.id === id ? rel.b : rel.a;
                const dir = rel.b.id === other.id ? "→" : "←";
                return `<li><strong>${escapeHtml(relationshipLabel(rel.types))}</strong> ${dir} ${escapeHtml(other.offeringName)}</li>`;
              })
              .join("") + missing
          : "<li>No cross-item relationships</li>"
      }</ul>
    `;
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function jsonPrimitiveClass(value) {
    if (value === null) return "j-null";
    if (typeof value === "number") return "j-num";
    if (typeof value === "boolean") return "j-bool";
    return "j-str";
  }

  function makeKeyLabel(key) {
    if (key === null || key === undefined) return null;
    const span = document.createElement("span");
    span.className = "j-key";
    span.textContent = String(key);
    return span;
  }

  function parseEditedJsonValue(text) {
    const raw = String(text || "").trim();
    if (raw === "") return "";
    try {
      return JSON.parse(raw);
    } catch (err) {
      if ((raw.startsWith("\"") && raw.endsWith("\"")) || (raw.startsWith("'") && raw.endsWith("'"))) {
        return raw.slice(1, -1);
      }
      return raw;
    }
  }

  function displayJsonValue(value) {
    if (value === undefined) return "undefined";
    if (typeof value === "string") return value;
    return JSON.stringify(value);
  }

  function commitJsonEdit(parent, key, valEl) {
    if (!parent || key === null || key === undefined) return;
    const next = parseEditedJsonValue(valEl.textContent);
    parent[key] = next;
    valEl.className = "j-val " + jsonPrimitiveClass(next);
    valEl.textContent = displayJsonValue(next);
    setError("");
    applyJsonToDiagram();
  }

  function buildJsonLeaf(key, value, parent) {
    const row = document.createElement("div");
    row.className = "j-leaf";
    const keyEl = makeKeyLabel(key);
    if (keyEl) {
      row.appendChild(keyEl);
      row.appendChild(document.createTextNode(": "));
    }
    const val = document.createElement("span");
    val.className = "j-val " + jsonPrimitiveClass(value);
    val.textContent = displayJsonValue(value);
    if (parent != null && key != null) {
      val.contentEditable = "true";
      val.spellcheck = false;
      val.title = "Click to edit";
      val.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          val.blur();
        }
        if (event.key === "Escape") {
          event.preventDefault();
          val.textContent = displayJsonValue(parent[key]);
          val.blur();
        }
      });
      val.addEventListener("blur", () => commitJsonEdit(parent, key, val));
      val.addEventListener("click", (event) => event.stopPropagation());
    }
    row.appendChild(val);
    return row;
  }

  function fillJsonChildren(container, parentObj, parentKind) {
    container.innerHTML = "";
    const isArr = Array.isArray(parentObj);
    const keys = isArr ? parentObj.map((_, idx) => idx) : visibleJsonKeys(parentKind, parentObj);
    keys.forEach((childKey) => {
      const childVal = parentObj[childKey];
      const childKind = nextJsonKind(parentKind, childKey, childVal);
      container.appendChild(buildJsonNode(childKey, childVal, false, parentObj, childKind));
    });
  }

  function buildJsonNode(key, value, startOpen, parent, kind) {
    kind = kind || inferJsonKind(value);
    if (value === null || typeof value !== "object") return buildJsonLeaf(key, value, parent);
    const isArr = Array.isArray(value);
    const count = isArr ? value.length : visibleJsonKeys(kind, value).length;
    const details = document.createElement("details");
    details.className = "j-node";
    details.dataset.filled = "false";
    details.dataset.kind = kind;
    const summary = document.createElement("summary");
    const keyEl = makeKeyLabel(key);
    if (keyEl) {
      summary.appendChild(keyEl);
      summary.appendChild(document.createTextNode(": "));
    }
    const preview = document.createElement("span");
    preview.className = "j-preview";
    preview.textContent = isArr ? "[" + count + "]" : "{" + count + "}";
    summary.appendChild(preview);
    const children = document.createElement("div");
    children.className = "j-children";
    details.appendChild(summary);
    details.appendChild(children);
    details.addEventListener("toggle", () => {
      if (details.open && details.dataset.filled !== "true") {
        fillJsonChildren(children, value, kind);
        details.dataset.filled = "true";
      }
    });
    if (startOpen) {
      details.open = true;
      fillJsonChildren(children, value, kind);
      details.dataset.filled = "true";
    }
    return details;
  }

  function openJsonToDepth(el, depth) {
    if (!el || depth < 0) return;
    const nodes = el.matches && el.matches("details.j-node") ? [el] : [];
    el.querySelectorAll && el.querySelectorAll("details.j-node").forEach((node) => nodes.push(node));
    nodes.forEach((node) => {
      node.open = true;
    });
  }

  function renderJsonTree(obj, openDepth) {
    jsonTreeEl.innerHTML = "";
    if (!obj) {
      jsonTreeEl.textContent = "No JSON loaded.";
      return;
    }
    const root = buildJsonNode(null, obj, true, null, inferJsonKind(obj));
    jsonTreeEl.appendChild(root);
    const depth = openDepth == null ? 2 : openDepth;
    function expand(detailsEl, remaining) {
      if (!detailsEl || remaining < 0) return;
      detailsEl.open = true;
      if (detailsEl.dataset.filled !== "true") detailsEl.dispatchEvent(new Event("toggle"));
      if (remaining === 0) return;
      detailsEl.querySelectorAll(":scope > .j-children > details.j-node").forEach((child) => {
        expand(child, remaining - 1);
      });
    }
    expand(root, Math.max(0, depth - 1));
  }

  function setError(message) {
    parseErrorEl.textContent = message || "";
  }

  function resolveOrder(order) {
    if (!order || typeof order !== "object") throw new Error("JSON must be an object.");
    let resolved = order;
    if (!Array.isArray(resolved.productOrderItem) && resolved.productOrder && Array.isArray(resolved.productOrder.productOrderItem)) {
      resolved = resolved.productOrder;
    }
    if (!Array.isArray(resolved.productOrderItem)) {
      throw new Error("JSON does not contain productOrderItem[].");
    }
    return resolved;
  }

  function applyJsonToDiagram() {
    const resolved = resolveOrder(state.jsonSource);
    const keepId = state.selectedId;
    state.model = walkItems(resolved);
    layout(state.model);
    metaEl.textContent = `${resolved.id || "ProductOrder"}  ·  ${resolved.state || "unknown"}  ·  ${state.model.nodes.length} items`;
    if (keepId && state.model.byId.has(keepId)) {
      selectNode(keepId);
    } else {
      state.selectedId = null;
      detailsEl.className = "empty";
      detailsEl.textContent = "Click a node to inspect the product order item, its action, and relationships.";
      render();
    }
    requestAnimationFrame(fitView);
  }

  function loadOrder(order) {
    const resolved = resolveOrder(order);
    state.jsonSource = order;
    state.selectedId = null;
    detailsEl.className = "empty";
    detailsEl.textContent = "Click a node to inspect the product order item, its action, and relationships.";
    renderJsonTree(order, 2);
    applyJsonToDiagram();
  }

  function loadFromText(text) {
    setError("");
    try {
      loadOrder(JSON.parse(text));
    } catch (err) {
      setError(err.message || String(err));
    }
  }

  svg.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    state.dragging = true;
    state.last = { x: event.clientX, y: event.clientY };
    svg.classList.add("dragging");
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener("pointermove", (event) => {
    if (!state.dragging) return;
    state.view.x += event.clientX - state.last.x;
    state.view.y += event.clientY - state.last.y;
    state.last = { x: event.clientX, y: event.clientY };
    applyView();
  });
  svg.addEventListener("pointerup", () => {
    state.dragging = false;
    svg.classList.remove("dragging");
  });
  svg.addEventListener("pointerleave", () => {
    state.dragging = false;
    svg.classList.remove("dragging");
  });
  svg.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = svg.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    const next = Math.min(2.8, Math.max(0.25, state.view.k * factor));
    const wx = (mx - state.view.x) / state.view.k;
    const wy = (my - state.view.y) / state.view.k;
    state.view.k = next;
    state.view.x = mx - wx * next;
    state.view.y = my - wy * next;
    applyView();
  }, { passive: false });
  svg.addEventListener("click", (event) => {
    if (!state.model || !state.selectedId || state.suppressBackgroundClick) return;
    const hit = event.target && event.target.closest && event.target.closest(".poi-node");
    if (hit) return;
    state.selectedId = null;
    render();
    detailsEl.className = "empty";
    detailsEl.textContent = "Click a node to inspect the product order item, its action, and relationships.";
  });

  document.getElementById("btnSample").addEventListener("click", () => {
    setError("");
    if (!window.SAMPLE_PRODUCT_ORDER) {
      setError("Sample data was not found. Import a JSON file or paste instead.");
      return;
    }
    try {
      loadOrder(JSON.parse(JSON.stringify(window.SAMPLE_PRODUCT_ORDER)));
    } catch (err) {
      setError(err.message || String(err));
    }
  });
  document.getElementById("fileInput").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadFromText(String(reader.result || ""));
    reader.readAsText(file);
    event.target.value = "";
  });
  document.getElementById("btnPaste").addEventListener("click", () => {
    loadFromText(jsonPasteEl.value);
  });
  document.getElementById("btnPretty").addEventListener("click", () => {
    if (state.jsonSource) renderJsonTree(state.jsonSource, 4);
  });
  document.getElementById("btnCollapse").addEventListener("click", () => {
    if (state.jsonSource) renderJsonTree(state.jsonSource, 1);
  });
  document.getElementById("btnCopy").addEventListener("click", async () => {
    if (!state.jsonSource) return;
    const payload = state.minimalJson
      ? projectMinimalJson(state.jsonSource, inferJsonKind(state.jsonSource))
      : state.jsonSource;
    const text = JSON.stringify(payload, null, 2);
    try {
      await navigator.clipboard.writeText(text);
    } catch (err) {
      jsonPasteEl.focus();
      jsonPasteEl.select();
    }
  });
  document.getElementById("btnFit").addEventListener("click", fitView);
  document.getElementById("btnZoomIn").addEventListener("click", () => {
    state.view.k = Math.min(2.8, state.view.k * 1.15);
    applyView();
  });
  document.getElementById("btnZoomOut").addEventListener("click", () => {
    state.view.k = Math.max(0.25, state.view.k / 1.15);
    applyView();
  });
  document.getElementById("btnExport").addEventListener("click", (event) => {
    event.stopPropagation();
    const menu = document.getElementById("exportMenu");
    const btn = event.currentTarget;
    const open = menu.hidden;
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
  });
  document.getElementById("exportMenu").addEventListener("click", (event) => {
    const format = event.target && event.target.getAttribute("data-format");
    if (!format) return;
    closeExportMenu();
    exportTreeImage(format);
  });
  document.addEventListener("click", (event) => {
    const actionEl = event.target && event.target.closest && event.target.closest("[data-panel-action]");
    if (actionEl) {
      event.preventDefault();
      event.stopPropagation();
      handlePanelAction(actionEl.getAttribute("data-panel-action"));
      return;
    }
    if (event.target && event.target.closest && event.target.closest(".export-wrap")) return;
    closeExportMenu();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeExportMenu();
  });
  document.getElementById("chkItemRel").addEventListener("change", (event) => {
    state.showItemRel = event.target.checked;
    render();
  });
  document.getElementById("chkProdRel").addEventListener("change", (event) => {
    state.showProdRel = event.target.checked;
    render();
  });
  document.getElementById("chkActions").addEventListener("change", (event) => {
    state.showActions = event.target.checked;
    refreshDiagram();
  });
  document.getElementById("chkRealItemId").addEventListener("change", (event) => {
    state.showRealItemId = event.target.checked;
    refreshDiagram();
  });
  document.getElementById("chkProductId").addEventListener("change", (event) => {
    state.showProductId = event.target.checked;
    refreshDiagram();
  });
  document.getElementById("jsonViewFull").addEventListener("change", () => {
    state.minimalJson = false;
    if (state.jsonSource) renderJsonTree(state.jsonSource, 2);
  });
  document.getElementById("jsonViewMinimal").addEventListener("change", () => {
    state.minimalJson = true;
    if (state.jsonSource) renderJsonTree(state.jsonSource, 2);
  });

  window.addEventListener("resize", () => {
    if (state.model) fitView();
  });

  const jsonPanel = document.querySelector(".json-panel");
  ["dragover", "dragenter"].forEach((type) => {
    jsonPanel.addEventListener(type, (event) => {
      event.preventDefault();
    });
  });
  jsonPanel.addEventListener("drop", (event) => {
    event.preventDefault();
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadFromText(String(reader.result || ""));
    reader.readAsText(file);
  });

  if (window.SAMPLE_PRODUCT_ORDER) {
    try {
      loadOrder(JSON.parse(JSON.stringify(window.SAMPLE_PRODUCT_ORDER)));
    } catch (err) {
      setError(err.message || String(err));
    }
  }
})();
