(() => {
  "use strict";

  const catalog = window.ZF_CATALOG;
  const titles = {
    markers: ["Explore marker expression", "Choose a marker and reported site to read the source passage."],
    regions: ["Browse anatomical sites", "Find markers by the locations reported in the papers."],
    papers: ["Browse the source papers", "Choose a paper and marker to see observations reported in that paper."],
    about: ["About the evidence atlas", "A literature index for zebrafish marker expression."],
  };
  const labels = { markers: "Markers", regions: "Regions", papers: "Papers" };
  const placeholders = {
    markers: "Search marker or alias",
    regions: "Search location",
    papers: "Search title, DOI or PMID",
  };
  const by = (id) => document.getElementById(id);
  const title = by("page-title");
  const description = by("page-description");
  const search = by("search");
  const sidebar = by("sidebar");
  const main = by("main-view");
  const evidence = by("evidence");
  const status = by("status");
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const fold = (value) => String(value ?? "").normalize("NFKC").toLowerCase().trim();
  const number = (value) => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString("en") : "—";
  const plural = (value, word) => number(value) + " " + word + (value === 1 ? "" : "s");
  const idPattern = /^[a-z0-9][a-z0-9_-]*$/;

  if (catalog?.version !== 1 || !Array.isArray(catalog.markers)) {
    sidebar.hidden = true;
    main.innerHTML = message("Evidence catalog unavailable", "Check that data/catalog.js was included with the site.");
    return;
  }

  window.ZF_INDEXES ||= Object.create(null);
  window.ZF_SHARDS ||= Object.create(null);
  const markers = new Map(catalog.markers.map((row) => [row.id, row]));
  const snapshot = catalog.snapshot || {};
  const listCache = new Map();
  const scriptCache = new Map();
  const pagers = new Map();
  const savedSearch = {};
  let listContext = null;
  let detail = null;
  let generation = 0;
  let pendingFocus = null;
  let activeView = null;

  by("counts").innerHTML = [
    ["markers", snapshot.markers ?? markers.size], ["sites", snapshot.regions], ["papers", snapshot.papers],
  ].map(([label, count]) => "<span><strong>" + number(count) + "</strong>" + label + "</span>").join("");

  function message(heading, text) {
    return '<div class="panel text-panel"><h2>' + escape(heading) + "</h2><p>" + escape(text) + "</p></div>";
  }

  function displayEvidence(html) {
    evidence.hidden = false;
    evidence.innerHTML = '<header class="evidence-top"><h2>Source evidence</h2></header>' + html;
  }

  function evidenceNote(text) {
    displayEvidence('<p class="evidence-note">' + escape(text) + "</p>");
  }

  function routeFromHash() {
    const params = new URLSearchParams(location.hash.slice(1));
    const requestedView = params.get("view");
    return {
      view: Object.hasOwn(titles, requestedView) ? requestedView : "markers",
      marker: params.get("marker"),
      region: params.get("region"),
      paper: params.get("paper"),
      observation: params.get("observation"),
    };
  }

  function routeHash(state) {
    const params = new URLSearchParams();
    for (const key of ["view", "marker", "region", "paper", "observation"]) {
      if (state[key]) params.set(key, state[key]);
    }
    return "#" + params.toString();
  }

  function link(href, classes, body, selected, jumpTo) {
    const selectedAttr = selected ? ' aria-current="true"' : "";
    const jumpAttr = jumpTo ? ' data-jump="' + jumpTo + '"' : "";
    return '<a class="' + classes + '" href="' + escape(href) + '"' +
      selectedAttr + jumpAttr + ">" + body + "</a>";
  }

  function loadScript(relative, get) {
    const ready = get();
    if (ready !== undefined) return Promise.resolve(ready);
    if (!scriptCache.has(relative)) {
      const job = new Promise((resolve, reject) => {
        const node = document.createElement("script");
        node.src = new URL(relative, document.baseURI).href;
        node.onload = () => {
          node.remove();
          const published = get();
          if (published === undefined) reject(new Error("Missing registered data"));
          else resolve(published);
        };
        node.onerror = () => {
          node.remove();
          reject(new Error("Data script could not be loaded"));
        };
        document.head.append(node);
      });
      scriptCache.set(relative, job);
      job.catch(() => scriptCache.delete(relative));
    }
    return scriptCache.get(relative);
  }

  async function loadList(view) {
    if (listCache.has(view)) return listCache.get(view);
    const rows = view === "markers" ? catalog.markers :
      await loadScript("./data/" + view + ".js", () => window.ZF_INDEXES[view]);
    if (!Array.isArray(rows)) throw new Error("Missing navigation index");
    const result = rows.map((row) => {
      const terms = view === "markers" ? [row.name, ...(row.aliases || []), row.id] :
        view === "regions" ? [row.name, row.group, row.atlasId] :
        [row.title, row.label, row.doi, row.pmid];
      return { row, terms: terms.map(fold).join("\n") };
    });
    const data = { rows: result, byId: new Map(rows.map((row) => [row.id, row])) };
    listCache.set(view, data);
    return data;
  }

  function loadMarker(id) {
    if (!markers.has(id) || !idPattern.test(id)) throw new Error("Unknown marker file");
    return loadScript("./data/markers/" + id + ".js", () => window.ZF_SHARDS[id]);
  }

  function pageRows(key, rows, chosen, size) {
    const saved = pagers.get(key);
    const pages = Math.max(1, Math.ceil(rows.length / size));
    const index = chosen ? rows.findIndex((row) => row.id === chosen) : -1;
    const initial = Math.max(0, Math.floor(index / size));
    const page = Math.min(pages - 1, saved && saved.chosen === chosen ? saved.page : initial);
    pagers.set(key, { chosen, page });
    return { rows: rows.slice(page * size, (page + 1) * size), key, page, pages };
  }

  function pageControls(page, count, label, sidebarControl = false) {
    const first = page.pages > 1 ? "Page " + (page.page + 1) + " of " + page.pages : plural(count, label);
    if (page.pages === 1 && !sidebarControl) return "";
    const buttons = page.pages > 1 ? [
      ["Previous", page.page - 1], ["Next", page.page + 1],
    ].map(([text, value]) => '<button type="button" data-page-key="' + escape(page.key) +
      '" data-page="' + value + '"' + (value < 0 || value >= page.pages ? " disabled" : "") + ">" + text + "</button>").join("") : "";
    return '<nav class="pagination' + (sidebarControl ? " sidebar-pages" : "") +
      '" aria-label="' + escape(label + " pages") + '"><span>' + first + '</span><span class="pagination-actions">' + buttons + "</span></nav>";
  }

  function browseHref(view, id) {
    return routeHash({ view, [view.slice(0, -1)]: id });
  }

  function itemRow(view, row, active) {
    const subtitle = view === "markers" ? plural(row.siteCount, "site") :
      view === "regions" ? row.group : row.label;
    return link(browseHref(view, row.id), "marker-row",
      '<span><span class="marker-symbol">' + escape(row.name || row.title) +
      '</span><span class="marker-title">' + escape(subtitle || "") +
      '</span></span><span class="marker-count" title="' + escape(plural(row.count, "candidate")) +
      '">' + number(row.count) + "</span>", active, "main-view");
  }

  function renderSidebar() {
    if (!listContext) return;
    const { view, list, selected } = listContext;
    const query = fold(search.value);
    const filtered = list.rows.filter((item) => item.terms.includes(query)).map((item) => item.row);
    const show = pageRows("sidebar-" + view, filtered, query ? null : selected, 18);
    by("results").innerHTML = show.rows.length ? show.rows.map((row) =>
      itemRow(view, row, row.id === selected)).join("") :
      '<p class="empty">' + (list.rows.length ? "No results match this search." : "No " + view + " indexed.") + "</p>";
    by("sidebar-pages").innerHTML = pageControls(show, filtered.length, view.slice(0, -1), true);
    status.textContent = plural(filtered.length, "result") + " in " + labels[view].toLowerCase();
  }

  function paperLinks(paper) {
    const doi = String(paper?.doi || "").trim().replace(/^https:\/\/doi\.org\//i, "");
    const pmid = String(paper?.pmid || "").trim();
    const links = [];
    if (/^10\.[0-9]{4,9}\/\S+$/.test(doi)) {
      links.push('<a href="https://doi.org/' + doi.split("/").map(encodeURIComponent).join("/") +
        '" target="_blank" rel="noopener noreferrer">DOI</a>');
    }
    if (/^[0-9]{1,14}$/.test(pmid)) {
      links.push('<a href="https://pubmed.ncbi.nlm.nih.gov/' + pmid +
        '/" target="_blank" rel="noopener noreferrer">PubMed</a>');
    }
    return links.join("");
  }

  function relatedTitle(state) {
    if (state.view === "regions") return state.item?.name || "Anatomical sites";
    if (state.view === "papers") return state.item?.title || "Source papers";
    return state.marker?.name || "Markers";
  }

  function markerAliases(marker) {
    if (!marker?.aliases?.length) return "";
    const aliases = escape(marker.aliases.join(", "));
    if (marker.aliases.length < 6) return '<p class="submeta">Other names · ' + aliases + "</p>";
    return '<details><summary>Other names (' + marker.aliases.length + ')</summary><p class="submeta">' + aliases + "</p></details>";
  }

  function markerSection(state) {
    if (!state.relations?.length) return "";
    const chosen = state.marker?.id;
    const page = pageRows("relations-" + state.view + "-" + state.item.id, state.relations, chosen, 15);
    const rows = page.rows.map((row) => link(routeHash({
      view: state.view, marker: row.id,
      region: state.view === "regions" ? state.item.id : null,
      paper: state.view === "papers" ? state.item.id : null,
    }), "site-row", '<span class="site-primary"><strong>' + escape(markers.get(row.id).name) +
      '</strong></span><span class="site-count">' + plural(row.count, "candidate") + "</span>",
    row.id === chosen, state.view === "regions" ? "evidence" : "reported-sites")).join("");
    return '<section class="site-section"><div class="site-header"><h3>Reported markers</h3><span>' +
      plural(state.relations.length, "marker") + '</span></div><div class="site-list">' + rows +
      "</div>" + pageControls(page, state.relations.length, "marker") + "</section>";
  }

  function routeFor(state, updates = {}) {
    return routeHash({
      view: state.view, marker: state.marker?.id, region: state.site?.id,
      paper: state.view === "papers" ? state.item?.id : null,
      ...updates,
    });
  }

  function siteSection(state) {
    if (state.view === "regions" || !state.marker) return "";
    if (!state.sites.length) return '<p class="submeta">No source passages for this selection.</p>';
    const page = pageRows("sites-" + state.view + "-" + state.item.id + "-" + state.marker.id,
      state.sites, state.site?.id, 18);
    const rows = page.rows.map((site) => link(routeFor(state, { region: site.id }), "site-row",
      '<span class="site-primary"><strong>' + escape(site.name) +
      '</strong><span class="site-meta">' + escape(site.group || "") +
      '</span></span><span class="site-count">' + plural(site.observations.length, "candidate") + "</span>",
    site.id === state.site?.id, "evidence")).join("");
    return '<section class="site-section" id="reported-sites" tabindex="-1"><div class="site-header"><h3>Reported sites</h3><span>' +
      plural(state.sites.length, "site") + '</span></div><div class="site-list">' + rows +
      "</div>" + pageControls(page, state.sites.length, "site") + "</section>";
  }

  function renderDetail() {
    if (!detail) return;
    const state = detail;
    let summary;
    if (state.view === "markers") {
      summary = plural(state.marker.count, "candidate") + " · " +
        plural(state.marker.siteCount, "site") + " · " + plural(state.marker.paperCount, "paper");
    } else {
      summary = plural(state.item.count, "candidate") +
        (state.view === "regions" ? " · " + (state.item.atlasId ? "mapZebrain ID " + state.item.atlasId : "Reported location") : "");
    }
    const headerLinks = state.view === "papers" ? '<div class="alternate">' + paperLinks(state.item) + "</div>" : "";
    main.innerHTML = '<article class="site-browser panel"><header class="site-browser-head"><h2>' +
      escape(relatedTitle(state)) + '</h2><p class="submeta">' + escape(summary) + "</p>" +
      (state.view === "markers" ? markerAliases(state.marker) : "") + headerLinks +
      "</header>" + markerSection(state) + siteSection(state) + "</article>";
    if (state.unavailable) evidenceNote(state.unavailable);
    else renderEvidence(state);
  }

  function renderEvidence(state) {
    const observations = state.site?.observations || [];
    const index = observations.findIndex((row) => row.id === state.observation);
    if (index < 0) {
      evidenceNote("No source passage is available for this selection.");
      return;
    }
    const hit = observations[index];
    const paper = state.shard.papers?.[hit.paperId] || (state.view === "papers" ? state.item : null);
    const sourceTitle = paper?.title || paper?.label || "Source paper";
    const currentHref = routeFor(state, { observation: hit.id });
    const paperHref = routeHash({ view: "papers", paper: hit.paperId, marker: state.marker.id });
    const fields = [
      ["Marker", state.marker.name], ["Age", hit.age], ["Assay", hit.assay], ["Cohort", hit.cohort],
    ];
    if (hit.anatomy) fields.push(["Author’s anatomy", hit.anatomy]);
    const links = paperLinks(paper) +
      link(paperHref, "", "Browse this paper", false) +
      link(currentHref, "", "Link to passage", false);
    const offsets = Number.isInteger(hit.start) && Number.isInteger(hit.end)
      ? "Characters " + number(hit.start) + "–" + number(hit.end) + " (end excluded)" : "";
    const passage = hit.passageId ? "Passage " + hit.passageId : "";
    const reference = [passage, offsets].filter(Boolean).join(" · ");
    const controls = observations.length > 1 ? '<nav class="evidence-controls" aria-label="Passages">' +
      (index ? link(routeFor(state, { observation: observations[index - 1].id }), "", "Previous", false, "evidence") :
        '<span class="inactive">Previous</span>') + '<span>' + (index + 1) + " of " + observations.length + "</span>" +
      (index + 1 < observations.length ? link(routeFor(state, { observation: observations[index + 1].id }), "", "Next", false, "evidence") :
        '<span class="inactive">Next</span>') + "</nav>" : "";
    displayEvidence('<div class="evidence-content"><h3>' + escape(state.site.name) + "</h3>" +
      (hit.excerpt ? '<blockquote class="quote">' + escape(hit.excerpt) + "</blockquote>" : '<p class="submeta">Excerpt unavailable.</p>') +
      '<dl class="facts">' + fields.map(([name, value]) => "<div><dt>" + name + "</dt><dd>" + escape(value || "Unstated") +
        "</dd></div>").join("") + '</dl><div class="paper-ref"><p class="paper-title">' + escape(sourceTitle) +
      '</p><div class="alternate">' + links + "</div></div>" +
      (reference ? '<p class="submeta">' + escape(reference) + "</p>" : "") + controls + "</div>");
  }

  function about() {
    const stats = [
      ["Candidate observations", snapshot.observations],
      ["Source findings received", snapshot.sourceFindings],
      ["Papers screened", snapshot.papersScreened],
      ["Papers skipped by the filter", snapshot.papersSkipped],
      ["Unresolved extraction requests", snapshot.requestsUnresolved],
    ];
    main.innerHTML = [
      '<article class="panel text-panel about-split"><h2>Published snapshot</h2>',
      '<dl class="coverage">',
      ...stats.map(([label, count]) => "<div><dt>" + escape(label) + "</dt><dd>" + number(count) + "</dd></div>"),
      '</dl><h3>Model-reported candidates</h3><p>Each candidate links a model-reported expression claim to the paper and exact source excerpt used for extraction. Reported ages, assays and cohort labels stay attached to the candidate. The claims await independent review.</p>',
      '<h3>Location labels</h3><p>Exact names and exact aliases use the mapZebrain catalog. Other locations retain the source wording.</p>',
      '<h3>Extraction coverage</h3><p>The filter skips papers with no matching marker. Unresolved requests count extraction work with no resolved result in this snapshot.</p>',
      '</article>',
    ].join("");
  }

  function finishFocus() {
    if (!pendingFocus || pendingFocus.hash !== location.hash) return;
    const current = pendingFocus;
    pendingFocus = null;
    if (matchMedia("(max-width: 620px)").matches) {
      const target = by(current.jump) || main;
      target.focus({preventScroll: true});
      target.scrollIntoView({block: "start"});
    } else {
      const anchor = [...document.querySelectorAll("a[data-jump]")].find((item) =>
        item.hash === current.hash && item.dataset.jump === current.jump);
      anchor?.focus({preventScroll: true});
    }
  }

  async function render() {
    const ticket = ++generation;
    const route = routeFromHash();
    const view = route.view;
    const changingView = activeView !== view;
    activeView = view;
    [title.textContent, description.textContent] = titles[view];
    document.querySelectorAll(".tab").forEach((tab) => {
      if (tab.dataset.view === view) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    });
    by("workspace").classList.toggle("about-layout", view === "about");
    detail = null;
    sidebar.hidden = view === "about";
    if (view === "about") {
      listContext = null;
      evidence.hidden = true;
      about();
      return;
    }
    by("browse-title").textContent = labels[view];
    by("search-label").textContent = placeholders[view];
    search.placeholder = placeholders[view];
    search.value = savedSearch[view] || "";
    if (changingView) {
      listContext = null;
      by("results").innerHTML = '<p class="empty">Loading ' + view + "…</p>";
      by("sidebar-pages").innerHTML = "";
    }
    main.innerHTML = message("Loading evidence", "Opening the selected records.");
    evidenceNote("Loading source passage…");
    try {
      const list = await loadList(view);
      if (ticket !== generation) return;
      const defaultId = view === "markers" ? catalog.defaultMarker : null;
      const selectedId = { markers: route.marker, regions: route.region, papers: route.paper }[view];
      const item = selectedId ? list.byId.get(selectedId) : list.byId.get(defaultId) || list.rows[0]?.row;
      listContext = { view, list, selected: item?.id };
      renderSidebar();
      if (!item) {
        main.innerHTML = selectedId
          ? message("Selection unavailable", "Choose another entry from this snapshot.")
          : message("No " + view + " indexed", "This snapshot has no source evidence to browse.");
        evidenceNote("No source passage is available.");
        return;
      }
      const relations = view === "markers" ? null : (item.markers || []).filter((row) => markers.has(row.id));
      const marker = view === "markers" ? item :
        markers.get((relations.find((row) => row.id === route.marker) || relations[0])?.id);
      const shard = marker ? await loadMarker(marker.id) : { sites: [], papers: {} };
      if (ticket !== generation) return;
      if (!Array.isArray(shard.sites)) throw new Error("Missing marker locations");
      let sites = shard.sites;
      if (view === "papers") {
        sites = sites.map((site) => ({
          ...site, observations: site.observations.filter((row) => row.paperId === item.id),
        })).filter((site) => site.observations.length);
      }
      if (view === "regions") sites = sites.filter((site) => site.id === item.id);
      const initialView = view === "markers" && !route.marker && !route.region && !route.observation;
      const selectedRegion = initialView ? catalog.defaultRegion : route.region;
      const selectedObservation = initialView ? catalog.defaultObservation : route.observation;
      const site = sites.find((entry) => entry.id === selectedRegion) || sites[0];
      const observation = site?.observations.find((row) => row.id === selectedObservation) || site?.observations[0];
      const stale = (route.marker && marker?.id !== route.marker) ||
        (route.region && site?.id !== route.region) ||
        (route.observation && observation?.id !== route.observation);
      const unavailable = stale ? "The linked passage or location is unavailable in this snapshot." : null;
      detail = { view, item, marker, relations, shard, sites, site, observation: observation?.id, unavailable };
      renderDetail();
      finishFocus();
    } catch (error) {
      if (ticket !== generation) return;
      main.innerHTML = '<div class="panel text-panel"><h2>Evidence unavailable</h2><p>Check that the data files were copied with the site.</p><div class="pagination-actions"><button type="button" data-retry>Try again</button></div></div>';
      evidenceNote("The source passage could not be loaded.");
      console.warn("Evidence load failed:", error.message);
    }
  }

  search.addEventListener("input", () => {
    savedSearch[activeView] = search.value;
    pagers.delete("sidebar-" + activeView);
    renderSidebar();
  });
  document.addEventListener("click", (event) => {
    const page = event.target.closest("button[data-page-key]");
    if (page) {
      const key = page.dataset.pageKey;
      const selected = pagers.get(key).chosen;
      const next = Number(page.dataset.page);
      pagers.set(key, { chosen: selected, page: next });
      if (key.startsWith("sidebar-")) {
        renderSidebar();
        by("results").scrollTop = 0;
      } else {
        renderDetail();
      }
      const buttons = [...document.querySelectorAll("button[data-page-key]")].filter((button) =>
        button.dataset.pageKey === key && !button.disabled);
      buttons.find((button) => button.textContent === page.textContent)?.focus({preventScroll: true});
      return;
    }
    if (event.target.closest("[data-retry]")) render();
    const anchor = event.target.closest("a[data-jump]");
    if (anchor && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      pendingFocus = { hash: anchor.hash, jump: anchor.dataset.jump };
      if (anchor.hash === location.hash) finishFocus();
    }
  });
  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    by("workspace").focus({preventScroll: true});
    by("workspace").scrollIntoView();
  });
  window.addEventListener("hashchange", render);
  render();
})();

