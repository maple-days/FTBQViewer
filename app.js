(function () {
  "use strict";

  const GRID = 200;
  const WORLD = 8000;
  const CENTER = WORLD / 2;
  const MIN_ZOOM = 0.35;
  const MAX_ZOOM = 2.2;

  const state = {
    files: new Map(),
    chapters: [],
    groups: [],
    data: null,
    selectedChapter: null,
    selectedQuestId: null,
    zoom: 1,
    panX: 120,
    panY: 90,
    search: ""
  };

  // 章节对象 → 文件信息。以前挂在 __file 上，stringify 时会循环引用把保存打崩；
  // 查看器虽然不保存，仍用 WeakMap 保持数据干净。
  const chapterFiles = new WeakMap();
  const el = {};

  document.addEventListener("DOMContentLoaded", init);

  function init() {
    for (const id of [
      "packTitle", "openFolderBtn", "fileInput", "saveCurrentBtn", "saveAllBtn",
      "downloadCurrentBtn", "chapterSearch", "stats", "chapterList", "fitBtn",
      "zoomOutBtn", "zoomRange", "zoomInBtn", "status", "viewport", "world", "links",
      "imagesLayer", "nodesLayer", "inspectorContent"
    ]) {
      el[id] = document.getElementById(id);
    }

    el.openFolderBtn.addEventListener("click", openFolder);
    el.fileInput.addEventListener("change", importFiles);
    el.chapterSearch.addEventListener("input", () => {
      state.search = el.chapterSearch.value.trim().toLowerCase();
      renderChapterList();
    });
    el.fitBtn.addEventListener("click", fitChapter);
    el.zoomOutBtn.addEventListener("click", () => zoomAtCenter(state.zoom / 1.15));
    el.zoomInBtn.addEventListener("click", () => zoomAtCenter(state.zoom * 1.15));
    el.zoomRange.addEventListener("input", () => zoomAtCenter(Number(el.zoomRange.value) / 100, false));
    el.viewport.addEventListener("pointerdown", beginPan);
    el.viewport.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.selectedQuestId) {
        state.selectedQuestId = null;
        renderCanvas();
        renderInspector();
      }
    });

    updateReadOnlyUi();
    applyTransform();
  }

  function updateReadOnlyUi() {
    el.saveCurrentBtn.disabled = true;
    el.saveAllBtn.disabled = true;
    el.downloadCurrentBtn.disabled = true;
    el.saveCurrentBtn.title = "只读预览：保存功能暂未开放";
    el.saveAllBtn.title = "只读预览：保存功能暂未开放";
    el.downloadCurrentBtn.title = "只读预览：下载功能暂未开放";
  }

  // ---------------------------------------------------------------- 载入

  async function openFolder() {
    if (!window.showDirectoryPicker) {
      setStatus("当前浏览器不支持目录权限，请改用「导入文件」。", true);
      el.fileInput.click();
      return;
    }
    try {
      const handle = await window.showDirectoryPicker({
        id: "ftb-quests-folder",
        mode: "read"
      });
      const files = [];
      await walkHandle(handle, "", files);
      await loadFiles(files);
      setStatus(`已载入 ${files.length} 个 SNBT 文件（只读）`);
    } catch (error) {
      if (error.name !== "AbortError") setStatus(error.message, true);
    }
  }

  async function walkHandle(handle, prefix, out) {
    for await (const [name, child] of handle.entries()) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (child.kind === "directory") {
        await walkHandle(child, path, out);
      } else if (name.toLowerCase().endsWith(".snbt")) {
        const file = await child.getFile();
        out.push({ path, text: await file.text() });
      }
    }
  }

  async function importFiles(event) {
    const picked = [...event.target.files].filter((file) => file.name.toLowerCase().endsWith(".snbt"));
    const loaded = await Promise.all(picked.map(async (file) => ({
      path: normalizePath(file.webkitRelativePath || file.name),
      text: await file.text()
    })));
    await loadFiles(loaded);
    setStatus(`已导入 ${loaded.length} 个 SNBT 文件（只读）`);
    event.target.value = "";
  }

  async function loadFiles(items) {
    state.files.clear();
    state.chapters = [];
    state.data = null;
    const errors = [];
    for (const item of items) {
      const path = normalizePath(item.path);
      try {
        state.files.set(path, {
          path,
          text: item.text,
          data: SNBT.parse(item.text)
        });
      } catch (error) {
        errors.push(`${path}: ${error.message}`);
      }
    }
    indexProject();
    renderAll();
    fitChapter();
    if (errors.length) {
      setStatus(`解析失败 ${errors.length} 个文件，首个错误：${errors[0]}`, true);
      console.warn(errors);
    }
  }

  function normalizePath(path) {
    const clean = String(path).replace(/\\/g, "/");
    const nested = clean.match(/config\/ftbquests\/quests\/(.*)$/i);
    if (nested) return nested[1];
    return clean.replace(/^.*?\/quests\//i, "").replace(/^quests\//i, "");
  }

  function indexProject() {
    const dataFile = findFile((path) => path.endsWith("data.snbt"));
    state.data = dataFile ? dataFile.data : null;
    const groupFile = findFile((path) => path.endsWith("chapter_groups.snbt"));
    state.groups = (groupFile && groupFile.data && groupFile.data.chapter_groups) || [];

    state.chapters = [];
    for (const file of state.files.values()) {
      if (!/^chapters\/[^/]+\.snbt$/i.test(file.path)) continue;
      const chapter = file.data;
      if (!chapter || typeof chapter !== "object") continue;
      chapterFiles.set(chapter, file);
      state.chapters.push(chapter);
    }
    state.chapters.sort((a, b) =>
      byNumber(a.order_index, b.order_index) ||
      chapterName(a).localeCompare(chapterName(b), "zh-Hans-CN"));

    if (!state.chapters.includes(state.selectedChapter)) {
      state.selectedChapter = state.chapters[0] || null;
      state.selectedQuestId = null;
    }
  }

  function findFile(predicate) {
    for (const [path, file] of state.files) if (predicate(path)) return file;
    return null;
  }

  function byNumber(a, b) {
    return SNBT.asNumber(a, 0) - SNBT.asNumber(b, 0);
  }

  function chapterFile(chapter) {
    return chapterFiles.get(chapter) || null;
  }

  function chapterName(chapter) {
    const file = chapterFile(chapter);
    const fallback = file ? file.path.split("/").pop().replace(/\.snbt$/i, "") : "未命名章节";
    return stripCodes(chapter.title || chapter.filename || fallback);
  }

  // ---------------------------------------------------------------- 渲染

  function renderAll() {
    renderHeader();
    renderChapterList();
    renderCanvas();
    renderInspector();
  }

  function renderHeader() {
    el.packTitle.textContent = state.data
      ? stripCodes(state.data.title || "未命名任务书")
      : "未载入任务书";
    const questCount = state.chapters.reduce((sum, chapter) => sum + (chapter.quests || []).length, 0);
    const rewardTables = [...state.files.keys()].filter((path) => /^reward_tables\/.+\.snbt$/i.test(path)).length;
    el.stats.innerHTML = [
      `章节：${state.chapters.length}`,
      `任务：${questCount}`,
      `奖励表：${rewardTables}`,
      `分组：${state.groups.length}`
    ].join("<br>");
  }

  function renderChapterList() {
    el.chapterList.textContent = "";
    const query = state.search;
    for (const chapter of state.chapters) {
      const quests = chapter.quests || [];
      const haystack = `${chapterName(chapter)} ${chapter.icon || ""} ${quests
        .map((quest) => `${quest.title || ""} ${quest.subtitle || ""}`).join(" ")}`.toLowerCase();
      if (query && !haystack.includes(query)) continue;

      const item = document.createElement("div");
      item.className = `chapterItem${chapter === state.selectedChapter ? " active" : ""}`;
      item.innerHTML = '<span class="chapterIcon"></span><span class="chapterName"></span><span class="chapterMeta"></span>';
      item.querySelector(".chapterIcon").style.background = colorFor(chapter.icon || chapterName(chapter));
      item.querySelector(".chapterName").textContent = chapterName(chapter);
      item.querySelector(".chapterMeta").textContent = String(quests.length);
      item.addEventListener("click", () => {
        state.selectedChapter = chapter;
        state.selectedQuestId = null;
        renderAll();
        fitChapter();
      });
      el.chapterList.appendChild(item);
    }
  }

  function renderCanvas() {
    el.links.textContent = "";
    el.imagesLayer.textContent = "";
    el.nodesLayer.textContent = "";
    const chapter = state.selectedChapter;
    if (!chapter) return;

    const quests = chapter.quests || [];
    const byId = new Map(quests.map((quest) => [quest.id, quest]));
    for (const image of chapter.images || []) renderImage(image);
    for (const quest of quests) {
      for (const dep of quest.dependencies || []) {
        if (!byId.has(dep)) continue;
        drawLink(byId.get(dep), quest, quest.hide_dependency_lines || chapter.default_hide_dependency_lines);
      }
    }
    for (const quest of quests) renderQuest(quest, chapter);
    applyTransform();
  }

  function renderImage(image) {
    const node = document.createElement("div");
    node.className = "imageNode";
    const width = Math.max(48, SNBT.asNumber(image.width, 1) * GRID);
    const height = Math.max(32, SNBT.asNumber(image.height, 1) * GRID);
    node.style.left = `${toWorldX(image.x)}px`;
    node.style.top = `${toWorldY(image.y)}px`;
    node.style.width = `${width}px`;
    node.style.height = `${height}px`;
    node.style.transform = `translate(-50%, -50%) rotate(${SNBT.asNumber(image.rotation, 0)}deg)`;
    node.textContent = shortId(iconText(image.image || "image"));
    node.title = iconText(image.image || "");
    el.imagesLayer.appendChild(node);
  }

  function renderQuest(quest, chapter) {
    const shape = quest.shape || chapter.default_quest_shape || state.data?.default_quest_shape || "circle";
    const node = document.createElement("div");
    node.className = `questNode ${shape}${quest.id === state.selectedQuestId ? " selected" : ""}`;
    const size = Math.max(0.75, SNBT.asNumber(quest.size, 1));
    node.style.left = `${toWorldX(quest.x)}px`;
    node.style.top = `${toWorldY(quest.y)}px`;
    node.style.width = `${Math.round(170 * size)}px`;
    node.style.minHeight = `${Math.round(84 * size)}px`;
    node.dataset.id = quest.id;
    node.title = stripCodes(quest.title || quest.subtitle || quest.id);
    node.innerHTML = '<span class="itemSwatch"></span><span class="questText"><span class="questTitle"></span><span class="questSubtitle"></span></span>';
    node.querySelector(".itemSwatch").style.background =
      colorFor(iconText(quest.icon || firstTaskItem(quest) || quest.title || quest.id));
    const tasks = (quest.tasks || []).length;
    const rewards = (quest.rewards || []).length;
    const hasTitle = Boolean(quest.title);
    node.querySelector(".questTitle").textContent =
      stripCodes(quest.title || quest.subtitle || quest.id);
    node.querySelector(".questSubtitle").textContent = hasTitle && quest.subtitle
      ? stripCodes(quest.subtitle)
      : `${tasks} 任务 / ${rewards} 奖励`;
    node.addEventListener("click", (event) => {
      event.stopPropagation();
      state.selectedQuestId = quest.id;
      renderCanvas();
      renderInspector();
      setStatus(`已选择：${stripCodes(quest.title || quest.id)}`);
    });
    el.nodesLayer.appendChild(node);
  }

  function drawLink(from, to, hidden) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", toWorldX(from.x));
    line.setAttribute("y1", toWorldY(from.y));
    line.setAttribute("x2", toWorldX(to.x));
    line.setAttribute("y2", toWorldY(to.y));
    line.setAttribute("class", `linkLine${hidden ? " hiddenLine" : ""}`);
    el.links.appendChild(line);
  }

  // ---------------------------------------------------------------- 属性

  function renderInspector() {
    const chapter = state.selectedChapter;
    el.inspectorContent.textContent = "";
    if (!chapter) {
      el.inspectorContent.innerHTML = '<p class="empty">载入 <code>config/ftbquests/quests</code> 后选择章节或任务。</p>';
      return;
    }

    el.inspectorContent.append(
      subhead("章节"),
      kv([
        ["文件", chapterFile(chapter)?.path || "-", true],
        ["章节 ID", chapter.id || "-", true],
        ["标题", chapter.title || "-"],
        ["图标", iconText(chapter.icon) || "-"],
        ["分组", groupLabel(chapter.group)],
        ["统计", `${(chapter.quests || []).length} 个任务 · ${(chapter.images || []).length} 个装饰 · ${(chapter.quest_links || []).length} 个跳转`]
      ])
    );

    const quest = selectedQuest();
    if (!quest) {
      el.inspectorContent.append(
        metaLine("点击画布里的任务节点查看详情；Esc 取消选择。")
      );
      return;
    }

    const rows = [
      ["任务 ID", quest.id || "-", true],
      ["标题", quest.title || "-"],
      ["副标题", quest.subtitle || "-"],
      ["图标", iconText(quest.icon) || "-"],
      ["坐标", `${fmt(quest.x)}, ${fmt(quest.y)}`, true],
      ["大小", fmt(quest.size), true],
      ["形状", quest.shape || "默认"],
      ["隐藏依赖线", quest.hide_dependency_lines ? "是" : "否"]
    ];
    el.inspectorContent.append(subhead("任务"), kv(rows));

    const deps = quest.dependencies || [];
    if (deps.length) {
      el.inspectorContent.append(
        subhead("依赖"),
        kv([["数量", `${deps.length} 个`, false], ["任务 ID", deps.join("、"), true]])
      );
    }

    if ((quest.description || []).length) {
      el.inspectorContent.append(
        subhead("描述"),
        pre(quest.description.join("\n"))
      );
    }

    el.inspectorContent.append(
      subhead("数据"),
      details(`任务条件（${(quest.tasks || []).length} 条）`, SNBT.stringify(quest.tasks || [])),
      details(`奖励（${(quest.rewards || []).length} 条）`, SNBT.stringify(quest.rewards || []))
    );
  }

  function subhead(text) {
    const div = document.createElement("div");
    div.className = "subhead";
    div.textContent = text;
    return div;
  }

  function metaLine(text) {
    const div = document.createElement("div");
    div.className = "metaLine";
    div.textContent = text;
    return div;
  }

  function kv(rows) {
    const dl = document.createElement("dl");
    dl.className = "kv";
    for (const [key, value, mono] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = key;
      const dd = document.createElement("dd");
      if (mono) dd.className = "mono";
      dd.textContent = value == null ? "-" : String(value);
      dl.append(dt, dd);
    }
    return dl;
  }

  function pre(text) {
    const block = document.createElement("pre");
    block.className = "pre";
    block.textContent = text;
    return block;
  }

  function details(summaryText, text) {
    const wrap = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = summaryText;
    wrap.append(summary, pre(text));
    return wrap;
  }

  function groupLabel(id) {
    if (!id) return "未分组";
    const group = state.groups.find((item) => item.id === id);
    return group ? `${stripCodes(group.title || group.id)} (${id})` : id;
  }

  // ---------------------------------------------------------------- 视图

  function beginPan(event) {
    if (event.button !== 0) return;
    if (event.target.closest(".questNode")) return;
    el.viewport.classList.add("dragging");
    const startX = event.clientX;
    const startY = event.clientY;
    const ox = state.panX;
    const oy = state.panY;
    const move = (e) => {
      state.panX = ox + e.clientX - startX;
      state.panY = oy + e.clientY - startY;
      applyTransform();
    };
    const up = () => {
      el.viewport.classList.remove("dragging");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  function onWheel(event) {
    if (!state.selectedChapter) return;
    event.preventDefault();
    const rect = el.viewport.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const factor = Math.exp(-event.deltaY * 0.0015);
    zoomAt(mx, my, state.zoom * factor);
  }

  function zoomAt(mx, my, zoom, syncRange = true) {
    const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    const wx = (mx - state.panX) / state.zoom;
    const wy = (my - state.panY) / state.zoom;
    state.zoom = next;
    state.panX = mx - wx * next;
    state.panY = my - wy * next;
    if (syncRange) el.zoomRange.value = Math.round(next * 100);
    applyTransform();
  }

  function zoomAtCenter(value, syncRange = true) {
    zoomAt(el.viewport.clientWidth / 2, el.viewport.clientHeight / 2, value, syncRange);
  }

  function fitChapter() {
    const chapter = state.selectedChapter;
    const vw = el.viewport.clientWidth;
    const vh = el.viewport.clientHeight;
    if (!chapter || !(chapter.quests || []).length) {
      state.zoom = 1;
      state.panX = vw / 2 - CENTER;
      state.panY = vh / 2 - CENTER;
      el.zoomRange.value = 100;
      applyTransform();
      return;
    }
    const xs = chapter.quests.map((quest) => toWorldX(quest.x));
    const ys = chapter.quests.map((quest) => toWorldY(quest.y));
    const minX = Math.min(...xs) - 190;
    const maxX = Math.max(...xs) + 190;
    const minY = Math.min(...ys) - 150;
    const maxY = Math.max(...ys) + 150;
    const zoom = clamp(Math.min(vw / (maxX - minX), vh / (maxY - minY)), MIN_ZOOM, 1.4);
    state.zoom = zoom;
    state.panX = (vw - (minX + maxX) * zoom) / 2;
    state.panY = (vh - (minY + maxY) * zoom) / 2;
    el.zoomRange.value = Math.round(zoom * 100);
    applyTransform();
  }

  function applyTransform() {
    el.world.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  }

  // ---------------------------------------------------------------- 工具

  function selectedQuest() {
    return (state.selectedChapter?.quests || []).find((quest) => quest.id === state.selectedQuestId) || null;
  }

  function toWorldX(value) {
    return CENTER + SNBT.asNumber(value, 0) * GRID;
  }

  function toWorldY(value) {
    return CENTER + SNBT.asNumber(value, 0) * GRID;
  }

  function firstTaskItem(quest) {
    const task = (quest.tasks || []).find((entry) => entry && entry.item);
    return task ? task.item : "";
  }

  function iconText(value) {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (value.id) return String(value.id);
    if (value.tag && value.tag.Icon) return String(value.tag.Icon);
    try {
      return JSON.stringify(value);
    } catch (error) {
      return String(value);
    }
  }

  function shortId(value) {
    return String(value).split("/").pop().replace(/\.(png|jpg|jpeg)$/i, "");
  }

  function stripCodes(value) {
    return String(value == null ? "" : value).replace(/[&§][0-9a-fklmnor]/gi, "");
  }

  function colorFor(value) {
    const text = iconText(value);
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    return `hsl(${hash % 360} 42% 42%)`;
  }

  function fmt(value) {
    if (value == null) return "-";
    const n = SNBT.asNumber(value, NaN);
    return Number.isFinite(n) ? String(n) : String(value);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function setStatus(message, error) {
    el.status.textContent = message;
    el.status.style.color = error ? "var(--warn)" : "var(--dim)";
  }
})();
