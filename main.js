"use strict";
const { Plugin, Modal, parseLinktext, ItemView, PluginSettingTab, Setting, TFile, TFolder, normalizePath, setIcon, getIcon, Notice } = require("obsidian");

const VIEW = "my-stack-gallery-view";
const DEFAULTS = { folder: "everything", recursive: true, iconSize: 76, alwaysLabels: false };
const SAMPLE_ICONS = { notion: "notion.png", obsidian: "obsidian.png", freeform: "freeform.png" };
const IMAGE_EXT = /^(png|jpe?g|gif|svg|webp|avif|ico|bmp)$/i;

function folderPath(value) {
  const clean = String(value ?? "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return clean ? normalizePath(clean) : "";
}
function propertyText(value) {
  if (Array.isArray(value)) return propertyText(value.find(v => typeof v === "string" && v.trim()));
  return typeof value === "string" ? value.trim() : "";
}
function iconLink(value) {
  return value.replace(/^!?(?:\[\[)(.+?)(?:\]\])$/, "$1")
    .replace(/^!?\[[^\]]*\]\((.+)\)$/, "$1").split("|")[0].trim().replace(/^<|>$/g, "");
}
function inFolder(file, folder, recursive) {
  const parent = file.parent?.path === "/" ? "" : (file.parent?.path || "");
  return parent === folder || (recursive && (!folder || parent.startsWith(folder + "/")));
}
const FILTER_PRIORITY = ["categories", "platforms", "type", "status", "cost", "tags", "open-source", "self-host", "using-paid", "community", "plugins"];
const FILTER_EXCLUDED = new Set(["position", "icon", "thumbnail", "cssclasses"]);
const FILTER_MISSING = "missing:";
function filterValues(value) {
  const values = Array.isArray(value) ? value.flat(Infinity) : [value];
  return values.filter(v => (typeof v === "string" && v.trim() !== "") || typeof v === "boolean" || typeof v === "number");
}
function valueKey(value) {
  return typeof value + ":" + String(value).trim().toLowerCase();
}
function valueLabel(value) {
  return typeof value === "boolean" ? (value ? "Yes" : "No") : String(value).trim();
}
function propertyLabel(key) {
  const labels = { "open-source": "Open source", "self-host": "Self-hosted", "using-paid": "Using paid", "full-name": "Full name", url: "URL", github: "GitHub" };
  return labels[key] || key.replace(/[-_]/g, " ").replace(/^./, c => c.toUpperCase());
}
function propertyMatches(frontmatter, property, selected) {
  const values = filterValues(frontmatter[property]);
  return values.length ? values.some(v => selected.has(valueKey(v))) : selected.has(FILTER_MISSING);
}
function metadataText(frontmatter, file) {
  return [file.basename, file.path, ...Object.entries(frontmatter)
    .filter(([key]) => !FILTER_EXCLUDED.has(key))
    .flatMap(([key, value]) => filterValues(value).map(v => typeof v === "boolean" ? key + ": " + valueLabel(v) : String(v)))]
    .join(" ").toLowerCase();
}
function initial(name) {
  return (Array.from(name.trim())[0] || "?").toLocaleUpperCase();
}

// Fit the visible artwork, rather than the entire (possibly padded) image.
const ICON_SAMPLE_EDGE = 256;
const ICON_ALPHA_THRESHOLD = 24;
const ICON_MIME = { svg: "image/svg+xml", jpg: "image/jpeg", jpeg: "image/jpeg",
  png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  bmp: "image/bmp", ico: "image/x-icon" };

function iconBounds(pixels, width, height) {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < ICON_ALPHA_THRESHOLD) continue;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  return right === -1 ? null : { left, top, right: right + 1, bottom: bottom + 1 };
}

function measureIcon(image) {
  const w = image.naturalWidth, h = image.naturalHeight;
  if (!w || !h) return null;
  const sample = Math.min(1, ICON_SAMPLE_EDGE / Math.max(w, h));
  const canvas = image.ownerDocument.createElement("canvas");
  const width = canvas.width = Math.max(1, Math.round(w * sample));
  const height = canvas.height = Math.max(1, Math.round(h * sample));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, width, height);
  const bounds = iconBounds(context.getImageData(0, 0, width, height).data, width, height);
  if (!bounds) return null;
  const x = bounds.left / width, y = bounds.top / height;
  const visibleWidth = w * (bounds.right - bounds.left) / width;
  const visibleHeight = h * (bounds.bottom - bounds.top) / height;
  // Ignore tiny isolated pixels that would otherwise make an enormous image.
  const extent = Math.max(visibleWidth, visibleHeight, Math.max(w, h) / 12);
  return { width: w / extent, height: h / extent,
    x: ((bounds.right - bounds.left) / width / 2 + x) * w / extent,
    y: ((bounds.bottom - bounds.top) / height / 2 + y) * h / extent };
}

function probeIcon(doc, src, anonymous) {
  const image = doc.createElement("img");
  if (anonymous) image.crossOrigin = "anonymous";
  image.referrerPolicy = "no-referrer";
  return new Promise(resolve => {
    image.onload = () => { try { resolve(measureIcon(image)); } catch { resolve(null); } };
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

async function findIconFit(image, src, local) {
  try { return measureIcon(image); } catch (error) {
    if (error.name !== "SecurityError") return null;
  }
  const doc = image.ownerDocument;
  if (!local) return /^https?:[/][/]/i.test(src) ? probeIcon(doc, src, true) : null;
  const urls = doc.defaultView.URL;
  const type = ICON_MIME[local.ext] || "application/octet-stream";
  const blob = new doc.defaultView.Blob([await local.read()], { type });
  const url = urls.createObjectURL(blob);
  try { return await probeIcon(doc, url, false); }
  finally { urls.revokeObjectURL(url); }
}

function applyIconFit(img, fit) {
  if (!fit || !img.parentElement) return;
  img.classList.add("msg-icon-normalized");
  img.style.width = (fit.width * 100) + "%";
  img.style.height = (fit.height * 100) + "%";
  img.style.left = (50 - fit.x * 100) + "%";
  img.style.top = (50 - fit.y * 100) + "%";
}

// Use resolved Markdown links only. Ignore self-links, attachments, and links
// to notes that are outside the current search/filter result.
function graphModel(records, resolvedLinks) {
  const nodes = new Map(records.map(record => [record.file.path, record]));
  const neighbors = new Map(records.map(({ file }) => [file.path, new Set()]));
  const edges = [];
  for (const source of nodes.keys()) {
    for (const target of Object.keys(resolvedLinks[source] || {})) {
      if (target === source || !nodes.has(target) || neighbors.get(source).has(target)) continue;
      edges.push([source, target]);
      neighbors.get(source).add(target);
      neighbors.get(target).add(source);
    }
  }
  const connected = [], isolated = [];
  const visited = new Set();
  for (const start of nodes.keys()) {
    if (visited.has(start)) continue;
    visited.add(start);
    if (!neighbors.get(start).size) { isolated.push(start); continue; }
    const component = [start];
    for (let i = 0; i < component.length; i++) {
      for (const target of neighbors.get(component[i])) {
        if (visited.has(target)) continue;
        visited.add(target);
        component.push(target);
      }
    }
    connected.push(component);
  }
  return { nodes, neighbors, edges, connected, isolated };
}

function graphLayout(model, viewportWidth) {
  const cellW = 108, cellH = 92, gap = 20, pad = 12;
  const inner = Math.max(cellW, viewportWidth - 2 * pad);
  const tiles = [];
  const groups = !model.connected.length && model.isolated.length >= 3 && model.isolated.length <= 8 ? [model.isolated] : model.connected;
  for (const component of groups) {
    const n = component.length;
    if (n <= 8 && n >= 3) {
      const radius = Math.max(62, 112 / (2 * Math.sin(Math.PI / n)));
      const w = Math.ceil(radius * 2 + cellW);
      const h = Math.ceil(radius * 2 + cellH);
      tiles.push({ w, h, points: component.map((path, i) => {
        const angle = i * 2 * Math.PI / n - Math.PI / 2;
        return [path, w / 2 + Math.cos(angle) * radius, h / 2 + Math.sin(angle) * radius];
      }) });
    } else {
      const cols = n === 2 ? 2 : Math.max(2, Math.min(Math.ceil(Math.sqrt(n)), Math.floor(inner / cellW)));
      tiles.push({ w: cols * cellW, h: Math.ceil(n / cols) * cellH,
        points: component.map((path, i) => [path, (i % cols + 0.5) * cellW, (Math.floor(i / cols) + 0.5) * cellH]) });
    }
  }
  if (groups === model.connected) for (const path of model.isolated) tiles.push({ w: cellW, h: cellH, points: [[path, cellW / 2, cellH / 2]] });
  const usable = tiles.reduce((width, tile) => Math.max(width, tile.w), inner);
  const positions = new Map();
  let x = 0, y = 0, rowHeight = 0;
  for (const tile of tiles) {
    if (x > 0 && x + tile.w > usable) { y += rowHeight + gap; x = 0; rowHeight = 0; }
    for (const [path, localX, localY] of tile.points) positions.set(path, [localX + x + pad, localY + y + pad]);
    x += tile.w + gap;
    rowHeight = Math.max(rowHeight, tile.h);
  }
  return { positions, width: usable + 2 * pad, height: y + rowHeight + 2 * pad };
}

class GalleryView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.query = "";
    this.filters = new Map();
    this.activeProperty = "";
    this.mode = "grid";
    this.graphZoom = 1;
  }
  getViewType() { return VIEW; }
  getDisplayText() { return "My Stack"; }
  getIcon() { return "layout-grid"; }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("msg-view");

    const header = root.createDiv({ cls: "msg-header" });
    const search = header.createDiv({ cls: "msg-search" });
    setIcon(search.createSpan({ cls: "msg-search-icon" }), "search");
    this.searchInput = search.createEl("input", { type: "search", placeholder: "Find an app…" });
    this.searchInput.setAttribute("aria-label", "Search apps");
    this.searchInput.value = this.query;
    this.searchInput.addEventListener("input", () => {
      this.query = this.searchInput.value;
      this.renderGrid();
    });
    this.searchInput.addEventListener("keydown", event => {
      if (event.key === "Escape" && this.query) {
        event.stopPropagation();
        this.query = "";
        this.searchInput.value = "";
        this.renderGrid();
      }
    });
    const controls = header.createDiv({ cls: "msg-filter-controls" });
    this.filterButton = controls.createEl("button", { cls: "msg-filter-button", attr: { type: "button", "aria-expanded": "false", "aria-label": "Filter by properties" } });
    setIcon(this.filterButton.createSpan({ cls: "msg-filter-icon" }), "sliders-horizontal");
    this.filterButton.createSpan({ text: "Filters" });
    this.filterCount = this.filterButton.createSpan({ cls: "msg-filter-count" });
    this.filterCount.hidden = true;
    this.filterPanel = controls.createDiv({ cls: "msg-filter-panel" });
    this.filterPanel.hidden = true;
    this.filterPanel.setAttribute("role", "region");
    this.filterPanel.setAttribute("aria-label", "Property filters");
    this.filterButton.addEventListener("click", () => this.toggleFilters(this.filterPanel.hidden));
    this.outsideFilter = event => {
      if (!controls.contains(event.target)) this.toggleFilters(false);
    };
    this.filterEscape = event => {
      if (event.key === "Escape" && !this.filterPanel.hidden) {
        event.stopPropagation();
        this.toggleFilters(false);
        this.filterButton.focus();
      }
    };
    root.ownerDocument.addEventListener("pointerdown", this.outsideFilter);
    controls.addEventListener("keydown", this.filterEscape);
    this.filterControls = controls;
    const addButton = header.createEl("button", { cls: "msg-filter-button", text: "New app",
      attr: { type: "button", title: "Create an app note from the template" } });
    addButton.addEventListener("click", async () => {
      addButton.disabled = true;
      try {
        await this.createAppNote();
      } catch (error) {
        new Notice(error.message || "Could not create the app note.");
      } finally {
        addButton.disabled = false;
      }
    });
    this.modeButton = header.createEl("button", { cls: "msg-filter-button msg-mode-button",
      attr: { type: "button", "aria-label": "Toggle graph view", "aria-pressed": "false", title: "Show graph" } });
    this.modeIcon = this.modeButton.createSpan({ cls: "msg-filter-icon" });
    this.modeButton.addEventListener("click", () => this.setMode(this.mode === "graph" ? "grid" : "graph"));
    this.graph = root.createDiv({ cls: "msg-graph" });
    this.graph.hidden = true;
    this.graphToolbar = this.graph.createDiv({ cls: "msg-graph-toolbar" });
    this.graphStatus = this.graphToolbar.createSpan({ cls: "msg-graph-status" });
    this.graphStatus.setAttribute("aria-live", "polite");
    const zoom = this.graphToolbar.createDiv({ cls: "msg-graph-zoom" });
    for (const [label, icon, transform] of [
      ["Zoom out", "minus", value => Math.max(0.7, value - 0.15)],
      ["Reset zoom", "maximize", () => 1],
      ["Zoom in", "plus", value => Math.min(1.75, value + 0.15)]
    ]) {
      const control = zoom.createEl("button", { attr: { type: "button", "aria-label": label, title: label } });
      setIcon(control, icon);
      control.addEventListener("click", () => {
        this.graphZoom = +transform(this.graphZoom).toFixed(2);
        this.graphStage.style.zoom = String(this.graphZoom);
      });
    }
    this.graphViewport = this.graph.createDiv({ cls: "msg-graph-viewport" });
    this.graphViewport.setAttribute("tabindex", "0");
    this.graphViewport.setAttribute("aria-label", "Scrollable app note graph");
    this.graphStage = this.graphViewport.createDiv({ cls: "msg-graph-stage" });
    const Resize = root.ownerDocument.defaultView?.ResizeObserver;
    if (Resize) {
      this.graphObserver = new Resize(() => {
        const width = this.graphViewport?.clientWidth;
        if (this.mode === "graph" && width && width !== this.graphWidth) this.renderGraph(this.visibleRecords || []);
      });
      this.graphObserver.observe(this.graphViewport);
    }
    this.grid = root.createDiv({ cls: "msg-grid" });
    this.grid.setAttribute("aria-label", "App library");
    this.emptyState = root.createDiv({ cls: "msg-empty" });
    this.emptyState.setAttribute("role", "status");
    this.setMode(this.mode);
  }

  async onClose() {
    this.graphObserver?.disconnect();
    this.graphObserver = null;
    this.graphViewport = null;
    this.graphStage = null;
    this.graphWidth = undefined;
    this.grid = null;
    if (this.outsideFilter) this.contentEl.ownerDocument.removeEventListener("pointerdown", this.outsideFilter);
    if (this.filterControls && this.filterEscape) this.filterControls.removeEventListener("keydown", this.filterEscape);
    this.filterPanel = null;
    this.filterButton = null;
    this.filterControls = null;
    this.filterCount = null;
    this.searchInput = null;
    this.emptyState = null;
    this.contentEl.empty();
    this.contentEl.removeClass("msg-view");
  }

  async createAppNote() {
    const vault = this.app.vault;
    const folder = folderPath(this.plugin.settings.folder);
    if (folder && !(vault.getAbstractFileByPath(folder) instanceof TFolder)) {
      throw new Error("Choose a valid source folder in My Stack Gallery settings.");
    }
    const templatePath = "_vault/templates/+ new item.md";
    const template = vault.getAbstractFileByPath(templatePath);
    if (!(template instanceof TFile)) throw new Error("Missing app template: " + templatePath);
    const content = await vault.read(template);
    const prefix = (folder ? folder + "/" : "") + "Untitled app";
    let path = prefix + ".md";
    let suffix = 2;
    while (vault.getAbstractFileByPath(path)) path = prefix + " " + suffix++ + ".md";
    const file = await vault.create(path, content);
    await this.app.workspace.getLeaf("tab").openFile(file, { active: true });
  }
  toggleFilters(open) {
    if (!this.filterPanel) return;
    this.filterPanel.hidden = !open;
    this.filterButton.setAttribute("aria-expanded", String(open));
    if (open) this.renderFilters();
  }

  getFacets(records) {
    const facets = new Map();
    const add = (key, value) => {
      if (FILTER_EXCLUDED.has(key) || key.startsWith("_")) return;
      const raw = filterValues(value);
      if (value != null && !Array.isArray(value) && typeof value === "object") return;
      if (!facets.has(key)) facets.set(key, new Map());
      const options = facets.get(key);
      for (const v of raw) {
        options.set(valueKey(v), valueLabel(v));
        if (typeof v === "boolean") {
          options.set(valueKey(true), "Yes");
          options.set(valueKey(false), "No");
        }
      }
    };
    // The vault's own manifest/template define available choices, even before notes use them.
    for (const path of ["_vault/properties.manifest.md", "_vault/templates/+ new item.md"]) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) {
        const schema = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
        for (const [key, value] of Object.entries(schema)) add(key, value);
      }
    }
    for (const { fm } of records) for (const [key, value] of Object.entries(fm)) add(key, value);
    for (const [key, selected] of this.filters) {
      if (!facets.has(key)) facets.set(key, new Map());
      for (const value of selected) if (value !== FILTER_MISSING && !facets.get(key).has(value)) {
        facets.get(key).set(value, value.slice(value.indexOf(":") + 1));
      }
    }
    for (const [key, options] of facets) {
      if (records.some(({ fm }) => !filterValues(fm[key]).length) || this.filters.get(key)?.has(FILTER_MISSING)) {
        options.set(FILTER_MISSING, "Not set");
      }
      if (!options.size) facets.delete(key);
    }
    return [...facets.entries()].sort(([a], [b]) => {
      const rank = key => FILTER_PRIORITY.includes(key) ? FILTER_PRIORITY.indexOf(key) : FILTER_PRIORITY.length;
      return rank(a) - rank(b) || a.localeCompare(b);
    });
  }

  renderFilters() {
    if (!this.filterPanel || this.filterPanel.hidden) return;
    const panel = this.filterPanel;
    const records = this.records || [];
    const facets = this.getFacets(records);
    const previous = panel.ownerDocument.activeElement;
    const scrollTop = panel.querySelector(".msg-filter-options")?.scrollTop || 0;
    const focusKey = panel.contains(previous) ? previous.dataset?.filterKey : null;
    panel.empty();
    const top = panel.createDiv({ cls: "msg-filter-top" });
    top.createSpan({ text: "Filter by property", cls: "msg-filter-title" });
    const reset = top.createEl("button", { cls: "msg-filter-reset", text: "Clear all", attr: { type: "button" } });
    reset.disabled = this.filters.size === 0;
    reset.addEventListener("click", () => { this.filters.clear(); this.renderGrid(); this.filterButton.focus(); });
    if (!facets.length) {
      panel.createDiv({ cls: "msg-filter-note", text: "Add properties to your app notes to filter them here." });
      return;
    }
    if (!facets.some(([key]) => key === this.activeProperty)) this.activeProperty = facets[0][0];
    const property = panel.createEl("select", { cls: "msg-property-select", attr: { "aria-label": "Property to filter by" } });
    property.dataset.filterKey = "property";
    for (const [key] of facets) {
      const count = this.filters.get(key)?.size || 0;
      property.createEl("option", { text: propertyLabel(key) + (count ? " (" + count + ")" : ""), attr: { value: key } });
    }
    property.value = this.activeProperty;
    property.addEventListener("change", () => {
      this.activeProperty = property.value;
      this.renderFilters();
      this.filterPanel.querySelector("select")?.focus();
    });
    const options = facets.find(([key]) => key === this.activeProperty)[1];
    const key = this.activeProperty;
    const list = panel.createDiv({ cls: "msg-filter-options" });
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", propertyLabel(key) + " values");
    const selected = this.filters.get(key) || new Set();
    for (const [value, label] of options) {
      const row = list.createEl("label", { cls: "msg-filter-option" });
      const checkbox = row.createEl("input", { type: "checkbox" });
      checkbox.dataset.filterKey = "value:" + value;
      checkbox.checked = selected.has(value);
      const text = row.createSpan({ text: label, cls: "msg-filter-value" });
      text.title = label;
      const count = records.filter(({ fm }) => propertyMatches(fm, key, new Set([value]))).length;
      row.createSpan({ text: String(count), cls: "msg-filter-option-count" });
      checkbox.addEventListener("change", () => {
        const next = this.filters.get(key) || new Set();
        if (checkbox.checked) next.add(value); else next.delete(value);
        if (next.size) this.filters.set(key, next); else this.filters.delete(key);
        this.renderGrid();
      });
    }
    if (this.filters.size) {
      const active = panel.createDiv({ cls: "msg-active-filters" });
      active.createDiv({ text: "Active filters", cls: "msg-filter-note" });
      const chips = active.createDiv({ cls: "msg-filter-chips" });
      for (const [key, values] of this.filters) {
        const choices = facets.find(([name]) => name === key)?.[1];
        for (const value of values) {
          const label = propertyLabel(key) + ": " + (choices?.get(value) || "Not set");
          const chip = chips.createEl("button", { cls: "msg-filter-chip", attr: { type: "button", "aria-label": "Remove " + label } });
          chip.createSpan({ text: label });
          setIcon(chip.createSpan(), "x");
          chip.addEventListener("click", () => {
            values.delete(value);
            if (!values.size) this.filters.delete(key);
            this.renderGrid();
            this.filterPanel.querySelector("select")?.focus();
          });
        }
      }
    }
    const footer = panel.createDiv({ cls: "msg-filter-footer" });
    footer.createSpan({ text: this.resultCount + " of " + records.length + " apps" });
    const done = footer.createEl("button", { text: "Done", cls: "msg-filter-done", attr: { type: "button" } });
    done.addEventListener("click", () => { this.toggleFilters(false); this.filterButton.focus(); });
    list.scrollTop = scrollTop;
    if (focusKey) Array.from(panel.querySelectorAll("[data-filter-key]")).find(el => el.dataset.filterKey === focusKey)?.focus({ preventScroll: true });
  }

  setMode(mode) {
    this.mode = mode;
    if (!this.grid) return;
    const active = mode === "graph";
    this.modeButton.setAttribute("aria-pressed", String(active));
    this.modeButton.title = active ? "Show grid" : "Show graph";
    setIcon(this.modeIcon, active ? "layout-grid" : "git-fork");
    this.renderGrid();
  }

  async openNote(file) {
    try {
      const current = this.app.vault.getAbstractFileByPath(file.path);
      if (!(current instanceof TFile)) { new Notice("This app note no longer exists."); this.renderGrid(); return; }
      await this.app.workspace.getLeaf("tab").openFile(current, { active: true });
    } catch (error) {
      console.error("My Stack Gallery: could not open note", error);
      new Notice("Could not open " + file.basename);
    }
  }

  renderGraph(records) {
    const stage = this.graphStage;
    if (!stage || this.graph.hidden || !records.length) return;
    const width = this.graphViewport.clientWidth || 320;
    this.graphWidth = width;
    const doc = stage.ownerDocument;
    const activePath = stage.contains(doc.activeElement) ? doc.activeElement.dataset?.notePath : null;
    const model = graphModel(records, this.app.metadataCache.resolvedLinks || {});
    const layout = graphLayout(model, width);
    stage.empty();
    stage.style.width = layout.width + "px";
    stage.style.height = layout.height + "px";
    stage.style.zoom = String(this.graphZoom);
    this.graphStatus.setText(model.edges.length
      ? model.edges.length + (model.edges.length === 1 ? " connection" : " connections")
      : "No links between these notes");
    const ns = "http://www.w3.org/2000/svg";
    const ink = doc.createElementNS(ns, "svg");
    ink.setAttribute("class", "msg-graph-lines");
    ink.setAttribute("aria-hidden", "true");
    ink.setAttribute("viewBox", "0 0 " + layout.width + " " + layout.height);
    stage.appendChild(ink);
    const lines = model.edges.map(([a,b]) => {
      const line = doc.createElementNS(ns, "line");
      const [ax,ay] = layout.positions.get(a), [bx,by] = layout.positions.get(b);
      for (const [key,value] of Object.entries({x1:ax,y1:ay,x2:bx,y2:by})) line.setAttribute(key, value);
      ink.appendChild(line);
      return { a,b,line };
    });
    const buttons = new Map();
    const highlight = path => {
      const related = model.neighbors.get(path);
      for (const [key,button] of buttons) button.classList.toggle("msg-graph-muted",
        !!related?.size && key !== path && !related.has(key));
      for (const {a,b,line} of lines) line.classList.toggle("msg-graph-edge-active", !!path && (a === path || b === path));
    };
    for (const [path, {file, fm}] of model.nodes) {
      const [x,y] = layout.positions.get(path);
      const count = model.neighbors.get(path).size;
      const button = stage.createEl("button", { cls: "msg-graph-node", attr: { type: "button",
        "aria-label": "Open " + file.basename + ", " + count + (count === 1 ? " connection" : " connections") } });
      buttons.set(path, button);
      button.dataset.notePath = path;
      button.style.left = x + "px";
      button.style.top = y + "px";
      button.title = file.basename;
      this.renderIcon(button.createDiv({ cls: "msg-art" }), file, propertyText(fm.icon));
      button.createSpan({ cls: "msg-graph-name", text: file.basename });
      button.addEventListener("click", () => this.openNote(file));
      button.addEventListener("pointerenter", () => highlight(path));
      button.addEventListener("pointerleave", () => highlight(stage.contains(doc.activeElement) ? doc.activeElement.dataset.notePath : null));
      button.addEventListener("focus", () => highlight(path));
      button.addEventListener("blur", () => highlight(null));
    }
    if (activePath) buttons.get(activePath)?.focus({ preventScroll: true });
  }

  renderGrid() {
    if (!this.grid) return;
    const { folder, recursive, iconSize, alwaysLabels } = this.plugin.settings;
    this.contentEl.style.setProperty("--msg-icon-size", iconSize + "px");
    this.contentEl.classList.toggle("msg-always-labels", alwaysLabels);
    const source = folderPath(folder);
    const exists = !source || this.app.vault.getAbstractFileByPath(source) instanceof TFolder;
    const all = exists ? this.app.vault.getMarkdownFiles().filter(file => inFolder(file, source, recursive)) : [];
    const query = this.query.trim().toLowerCase();
    const records = all.map(file => ({ file, fm: this.app.metadataCache.getFileCache(file)?.frontmatter || {} }));
    this.records = records;
    const results = records
      .filter(({ file, fm }) => (!query || query.split(/\s+/).every(term => metadataText(fm, file).includes(term)))
        && [...this.filters].every(([key, selected]) => propertyMatches(fm, key, selected)))
      .sort((a,b) => a.file.basename.localeCompare(b.file.basename, undefined, { sensitivity: "base", numeric: true }) || a.file.path.localeCompare(b.file.path));

    const focused = this.grid.contains(this.grid.ownerDocument.activeElement) ? this.grid.ownerDocument.activeElement.dataset?.notePath : null;
    this.grid.empty();
    this.resultCount = results.length;
    const filterCount = [...this.filters.values()].reduce((sum, values) => sum + values.size, 0);
    this.filterCount.setText(String(filterCount));
    this.filterCount.hidden = filterCount === 0;
    this.filterButton.classList.toggle("msg-filter-active", filterCount > 0);
    this.renderFilters();
    const constrained = !!query || filterCount > 0;
    this.emptyState.empty();
    this.emptyState.hidden = results.length > 0;
    this.visibleRecords = results;
    this.grid.hidden = this.mode === "graph";
    this.graph.hidden = this.mode !== "graph" || !results.length;
    if (!results.length) {
      const mark = this.emptyState.createDiv({ cls: "msg-empty-mark" });
      setIcon(mark, !exists ? "folder-x" : constrained ? "search" : "layout-grid");
      this.emptyState.createEl("h3", { text: !exists ? "Folder not found" : constrained ? "No matching apps" : "Your library is empty" });
      this.emptyState.createEl("p", { text: !exists ? "Choose a valid source folder in My Stack Gallery settings." :
        constrained ? "Try a different search or adjust the property filters." : "Add Markdown notes to the selected folder to see them here." });
      if (constrained) {
        const clear = this.emptyState.createEl("button", { text: "Clear search and filters" });
        clear.addEventListener("click", () => {
          this.query = ""; this.filters.clear(); this.searchInput.value = ""; this.renderGrid(); this.searchInput.focus();
        });
      }
    }

    if (this.mode === "graph") { this.renderGraph(results); return; }
    for (const { file, fm } of results) {
      const button = this.grid.createEl("button", { cls: "msg-tile", attr: { type: "button", "aria-label": "Open " + file.basename } });
      button.dataset.notePath = file.path;
      const art = button.createDiv({ cls: "msg-art" });
      const label = button.createSpan({ cls: "msg-name", text: file.basename });
      label.title = file.basename;
      this.renderIcon(art, file, propertyText(fm.icon));
      button.addEventListener("click", () => this.openNote(file));
      if (focused === file.path) button.focus({ preventScroll: true });
    }
  }

  renderIcon(art, file, value) {
    const fallback = () => {
      art.empty();
      art.addClass("msg-placeholder");
      art.createSpan({ text: initial(file.basename), cls: "msg-initial" });
    };
    const sample = () => {
      const name = file.basename.toLowerCase();
      const resource = Object.prototype.hasOwnProperty.call(SAMPLE_ICONS, name) ? SAMPLE_ICONS[name] : null;
      if (!resource) { fallback(); return; }
      const path = normalizePath((this.plugin.manifest.dir || this.app.vault.configDir + "/plugins/my-stack-gallery") + "/assets/" + resource);
      showImage(this.app.vault.adapter.getResourcePath(path), fallback, {
        key: path, ext: "png", read: () => this.app.vault.adapter.readBinary(path)
      });
    };
    const showImage = (src, onFailure, local) => {
      art.empty();
      art.removeClass("msg-placeholder");
      const frame = art.createDiv({ cls: "msg-icon-frame" });
      const img = frame.createEl("img", { attr: { alt: "", draggable: "false", loading: "lazy", referrerpolicy: "no-referrer" } });
      const cache = this.plugin.iconFitCache;
      const key = local ? local.key + "|" + src : src;
      const normalize = async () => {
        let fit = cache.get(key);
        if (!fit) {
          fit = findIconFit(img, src, local).catch(() => null);
          if (cache.size >= 384) cache.delete(cache.keys().next().value);
          cache.set(key, fit);
        }
        applyIconFit(img, await fit);
      };
      img.addEventListener("load", normalize, { once: true });
      img.addEventListener("error", onFailure, { once: true });
      img.src = src;
    };
    if (!value) { sample(); return; }
    const link = iconLink(value);
    if (/^https?:\/\//i.test(link)) { showImage(link, sample); return; }
    const direct = this.app.vault.getAbstractFileByPath(normalizePath(link));
    const target = direct instanceof TFile ? direct : this.app.metadataCache.getFirstLinkpathDest(link, file.path);
    if (target instanceof TFile && IMAGE_EXT.test(target.extension)) {
      showImage(this.app.vault.getResourcePath(target), sample, {
        key: target.path + "|" + target.stat.mtime + "|" + target.stat.size,
        ext: target.extension.toLowerCase(), read: () => this.app.vault.readBinary(target)
      }); return;
    }
    const lucide = link.replace(/^lucide[:-]/, "");
    if (getIcon(lucide)) {
      art.addClass("msg-placeholder");
      const span = art.createSpan({ cls: "msg-symbol" });
      setIcon(span, lucide);
      return;
    }
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(link) && Array.from(link).length <= 12) {
      art.addClass("msg-placeholder");
      art.createSpan({ text: link, cls: "msg-emoji" });
      return;
    }
    sample();
  }
}

function isKit(file) {
  return file instanceof TFile && file.extension === "md" && file.path.startsWith("kits/");
}

function kitMentions(app, kit, file) {
  const cache = app.metadataCache.getFileCache(kit);
  return [...(cache?.links || []), ...(cache?.embeds || []), ...(cache?.frontmatterLinks || [])]
    .some(ref => {
      const path = parseLinktext(ref.link).path.trim();
      return path && app.metadataCache.getFirstLinkpathDest(path, kit.path)?.path === file.path;
    });
}

class KitPicker extends Modal {
  constructor(plugin, file) {
    super(plugin.app);
    this.plugin = plugin;
    this.file = file;
  }
  onOpen() {
    this.setTitle("Add " + this.file.basename + " to kits");
    const kits = this.plugin.kitFiles();
    if (!kits.length) this.contentEl.createEl("p", { text: "Create a note in the kits folder to start a kit." });
    for (const kit of kits) {
      const row = this.contentEl.createEl("p");
      const button = row.createEl("button", { text: kit.path.slice(5, -3) });
      const markAdded = () => {
        button.disabled = true;
        button.textContent = "✓ " + kit.path.slice(5, -3);
      };
      if (kitMentions(this.app, kit, this.file)) markAdded();
      button.onclick = async () => {
        button.disabled = true;
        try {
          if (!isKit(kit) || this.app.vault.getAbstractFileByPath(this.file.path) !== this.file)
            throw new Error("The kit or app has moved. Reopen the picker.");
          const link = this.app.fileManager.generateMarkdownLink(this.file, kit.path);
          const line = "- " + link;
          await this.app.vault.process(kit, body => {
            if (kitMentions(this.app, kit, this.file) || body.split(/\r?\n/).includes(line)) return body;
            const newline = body.includes("\r\n") ? "\r\n" : "\n";
            return body + (body && !body.endsWith("\n") ? newline : "") + line + newline;
          });
          markAdded();
        } catch (error) {
          button.disabled = false;
          new Notice(error.message || "Could not add this app.");
        }
      };
    }
    this.contentEl.createEl("button", { text: "Done" }).onclick = () => this.close();
  }
  onClose() { this.contentEl.empty(); }
}

class GallerySettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    this.containerEl.empty();
    this.containerEl.createEl("h2", { text: "My Stack Gallery" });
    new Setting(this.containerEl).setName("Source folder").setDesc("Vault-relative folder. Leave empty to use the vault root.")
      .addText(text => text.setPlaceholder("everything").setValue(this.plugin.settings.folder)
        .onChange(async value => { this.plugin.settings.folder = folderPath(value); await this.plugin.saveSettings(); }));
    new Setting(this.containerEl).setName("Include subfolders").setDesc("Display nested Markdown notes as apps too.")
      .addToggle(toggle => toggle.setValue(this.plugin.settings.recursive).onChange(async value => {
        this.plugin.settings.recursive = value; await this.plugin.saveSettings();
      }));
    new Setting(this.containerEl).setName("Icon size").setDesc("Adjust how compact or spacious your library feels.")
      .addSlider(slider => slider.setLimits(44, 116, 4).setValue(this.plugin.settings.iconSize).setDynamicTooltip().onChange(async value => {
        this.plugin.settings.iconSize = value; await this.plugin.saveSettings();
      }));
    new Setting(this.containerEl).setName("Always show names").setDesc("By default, names appear on hover or keyboard focus. Touch devices always show names.")
      .addToggle(toggle => toggle.setValue(this.plugin.settings.alwaysLabels).onChange(async value => {
        this.plugin.settings.alwaysLabels = value; await this.plugin.saveSettings();
      }));
    this.containerEl.createEl("p", { text: "Use each note’s icon property for a vault image path, wiki-linked image, image URL, emoji, or Lucide icon name. Unassigned icons use a local sample icon or the note’s initial." });
  }
}

module.exports = class MyStackGallery extends Plugin {
  async onload() {
    this.iconFitCache = new Map();
    const stored = await this.loadData() || {};
    this.settings = { ...DEFAULTS, ...stored };
    this.settings.folder = folderPath(this.settings.folder);
    this.settings.iconSize = Math.max(44, Math.min(116, Number(this.settings.iconSize) || DEFAULTS.iconSize));
    this.registerView(VIEW, leaf => new GalleryView(leaf, this));
    this.addRibbonIcon("layout-grid", "Open My Stack gallery", () => this.openGallery());
    this.addCommand({ id: "open-gallery", name: "Open gallery", callback: () => this.openGallery() });
    this.addCommand({ id: "open-icon-graph", name: "Open icon graph", callback: () => this.openGallery("graph") });
    this.addSettingTab(new GallerySettings(this.app, this));
    const schedule = () => {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.refreshViews(), 100);
    };
    this.app.workspace.onLayoutReady(schedule);
    for (const event of ["file-open", "layout-change"]) this.registerEvent(this.app.workspace.on(event, schedule));
    for (const event of ["create", "delete", "rename", "modify"]) this.registerEvent(this.app.vault.on(event, schedule));
    this.registerEvent(this.app.metadataCache.on("changed", schedule));
    this.registerEvent(this.app.metadataCache.on("resolved", schedule));
  }
  kitFiles() {
    return this.app.vault.getMarkdownFiles().filter(isKit).sort((a, b) => a.path.localeCompare(b.path));
  }
  refreshKitFields() {
    const kits = this.kitFiles();
    for (const { view } of this.app.workspace.getLeavesOfType("markdown")) {
      const host = view.contentEl;
      if (!host) continue;
      const field = host.querySelector(":scope > .msg-kit-field");
      const file = view.file;
      if (!file || isKit(file) || !inFolder(file, this.settings.folder, this.settings.recursive)) {
        field?.remove();
        continue;
      }
      const names = kits.filter(kit => kitMentions(this.app, kit, file)).map(kit => kit.path.slice(5, -3));
      const button = field || host.createEl("button", { cls: "msg-kit-field", attr: { type: "button" } });
      if (!field) host.prepend(button);
      button.textContent = "Kits · " + (names.join(", ") || "Add to kit…");
      button.onclick = () => new KitPicker(this, file).open();
    }
  }
  async openGallery(mode) {
    const existing = this.app.workspace.getLeavesOfType(VIEW)[0];
    const leaf = existing || this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: VIEW, active: true });
    await this.app.workspace.revealLeaf(leaf);
    if (mode && leaf.view instanceof GalleryView) leaf.view.setMode(mode);
  }
  refreshViews() {
    this.refreshKitFields();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) {
      if (leaf.view instanceof GalleryView) leaf.view.renderGrid();
    }
  }
  async saveSettings() {
    await this.saveData(this.settings);
    this.refreshViews();
  }
  onunload() {
    clearTimeout(this.refreshTimer);
    for (const { view } of this.app.workspace.getLeavesOfType("markdown"))
      view.contentEl?.querySelector(":scope > .msg-kit-field")?.remove();
  }
};
