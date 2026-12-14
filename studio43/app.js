"use strict";
(() => {
const $ = id => document.getElementById(id);
const make = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"), use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#i-" + name);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}
function button(label, click, glyph, cls) {
  const b = make("button", label, cls);
  b.type = "button";
  if (glyph) b.prepend(icon(glyph));
  b.onclick = () => run(click);
  return b;
}
function link(text, url, cls = "") {
  const a = make("a", text, "button " + cls);
  a.href = url;
  return a;
}
function select(label, options, value, change) {
  const s = make("select");
  s.setAttribute("aria-label", label);
  for (const [k,v] of options) s.add(new Option(v,k));
  s.value = value;
  s.onchange = () => run(() => change(s.value));
  return s;
}
function progress(received, bytes, label) {
  const p = make("progress");
  p.max = Math.max(1, bytes);
  p.value = received;
  p.setAttribute("aria-label", label);
  return p;
}
const short = s => String(s ?? "").slice(0, 8);
const size = t => (t && t.width && t.height) ? dimLabel(t.width, t.height) : "";
const mb = n => (n/1e9).toFixed(2) + " GB";
const speedText = n => n == null ? "测速中" : n >= 1e9 ? (n/1e9).toFixed(2)+" GB/s" :
  n >= 1e6 ? (n/1e6).toFixed(2)+" MB/s" : n >= 1000 ? (n/1000).toFixed(1)+" KB/s" : Math.round(n)+" B/s";
const samples = new Map();
function measureSpeeds(models, now) {
  for (const f of models) {
    const prev = samples.get(f.path);
    const elapsed = prev ? now-prev.time : Infinity;
    if (f.verified || f.received >= f.bytes || !f.received) f.bps = 0;
    else if (!prev || elapsed > 6500 || prev.bytes > f.received) f.bps = null;
    else if (elapsed < 500) { f.bps = prev.bps; continue; }
    else f.bps = 1000*(f.received-prev.bytes)/elapsed;
    samples.set(f.path,{bytes:f.received,time:now,bps:f.bps});
  }
}
function aggregateSpeed(models) {
  if (!online) return "未连接";
  if (models.some(m=>m.bps == null)) return "测速中";
  return speedText(models.reduce((sum,m)=>sum+m.bps,0));
}
const gb = n => (n/1024).toFixed(1);
const time = n => Number(n ?? 0).toFixed(2) + " 秒";
const isActive = j => ["running","queued"].includes(j.status);
const labels = {queued:"排队中",running:"运行中",failed:"失败",cancelled:"已取消",succeeded:"已完成",
  needs_review:"待验收",passed:"已通过",rejected:"已退回",import:"导入样片",generate:"生成样片",master:"高清处理"};
const fields = ["project","scene","shot"];
const PROJECTS_KEY = "h3.projects.4.3";
const HIDDEN_PROJECTS_KEY = "h3.hiddenprojects.4.3";
const DETACHED_PROJECTS_KEY = "h3.detachedprojects.4.3";
const SIX_STAR_KEY = "h3.sixstar.4.3";
const UI_MIGRATED_KEY = "h3.uistate.migrated.4.3";
const PROJECT_HOLD_MS = 5000;
const NEW_PROJECT = "__new__";
const ALL_PROJECT = "全部项目";
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const validProjectName = s => /^[\p{L}\p{N}_ -]{1,40}$/u.test(s) && s === s.trim() && !RESERVED_NAMES.test(s);
const HEX32 = /^[0-9a-f]{32}$/i;
function readStringList(key) {
  try {
    const arr = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(arr) ? arr.filter(x => typeof x === "string" && x.trim()) : [];
  } catch { return []; }
}
function writeStringList(key, arr) {
  try { localStorage.setItem(key, JSON.stringify([...new Set(arr)].slice(0, 200))); } catch {}
}
const cleanProjList = arr => [...new Set((Array.isArray(arr) ? arr : []).filter(x => typeof x === "string" && validProjectName(x) && x !== NEW_PROJECT && x !== ALL_PROJECT))].slice(0, 200);
const cleanSixList = arr => [...new Set((Array.isArray(arr) ? arr : []).filter(x => typeof x === "string" && HEX32.test(x)).map(x => x.toLowerCase()))].slice(0, 200);
function cleanSavedPrompts(arr) {
  const out = [], seen = new Set();
  for (const raw of (Array.isArray(arr) ? arr : [])) {
    if (!raw || typeof raw !== "object") continue;
    const text = typeof raw.text === "string" ? raw.text.trim().slice(0, 4000) : "";
    if (!text) continue;
    const media = (raw.media === "image" || raw.category === "image") ? "image" : "video";
    let id = typeof raw.id === "string" ? raw.id.trim() : "";
    const legacyName = typeof raw.name === "string" ? raw.name.trim().slice(0, 32) : "";
    if (!id) id = (crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : String(Date.now()));
    if (legacyName && !id.includes("|")) id = id.slice(0, 16) + "|" + legacyName;
    id = id.slice(0, 128);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, text, media });
    if (out.length >= 60) break;
  }
  return out;
}
function promptDisplayName(item) {
  if (!item) return "";
  const id = String(item.id || "");
  const sep = id.indexOf("|");
  if (sep >= 0 && id.slice(sep + 1).trim()) return id.slice(sep + 1).trim();
  return String(item.text || "").replace(/^(integrated_multimodal_description|detailed_description)\s*:\s*/i, "").replace(/\s+/g, " ").trim().slice(0, 14) || "常用提示词";
}
const uiState = {
  hidden_projects: cleanProjList(readStringList(HIDDEN_PROJECTS_KEY)),
  detached_projects: cleanProjList(readStringList(DETACHED_PROJECTS_KEY)),
  saved_projects: cleanProjList(readStringList(PROJECTS_KEY)),
  six_stars: cleanSixList(readStringList(SIX_STAR_KEY)),
  saved_prompts: []
};
let uiStateMigrated = false, uiStateFlushing = false, uiStatePending = null, uiStateKey = "";
function mirrorUiStateLocal() {
  writeStringList(HIDDEN_PROJECTS_KEY, uiState.hidden_projects);
  writeStringList(DETACHED_PROJECTS_KEY, uiState.detached_projects);
  writeStringList(PROJECTS_KEY, uiState.saved_projects);
  writeStringList(SIX_STAR_KEY, uiState.six_stars);
  try { localStorage.setItem("h3.savedprompts.4.3", JSON.stringify(uiState.saved_prompts)); } catch {}
}
function applyServerUiState(incoming) {
  if (!incoming || typeof incoming !== "object") return false;
  const next = {
    hidden_projects: cleanProjList(incoming.hidden_projects),
    detached_projects: cleanProjList(incoming.detached_projects),
    saved_projects: cleanProjList(incoming.saved_projects),
    six_stars: cleanSixList(incoming.six_stars),
    saved_prompts: cleanSavedPrompts(incoming.saved_prompts)
  };
  const nextKey = JSON.stringify(next);
  const changed = nextKey !== uiStateKey;
  Object.assign(uiState, next);
  uiStateKey = nextKey;
  mirrorUiStateLocal();
  return changed;
}
async function flushUiState() {
  if (uiStateFlushing) return;
  uiStateFlushing = true;
  try {
    while (uiStatePending) {
      const patch = uiStatePending;
      uiStatePending = null;
      try {
        const res = await api("ui-state", patch);
        if (!uiStatePending && res && typeof res === "object") applyServerUiState(res);
      } catch (err) {
        notice(err.message || "保存工作台状态失败", true);
      }
    }
  } finally {
    uiStateFlushing = false;
  }
}
function patchUiState(patch) {
  const cleaned = {};
  if ("hidden_projects" in patch) cleaned.hidden_projects = uiState.hidden_projects = cleanProjList(patch.hidden_projects);
  if ("detached_projects" in patch) cleaned.detached_projects = uiState.detached_projects = cleanProjList(patch.detached_projects);
  if ("saved_projects" in patch) cleaned.saved_projects = uiState.saved_projects = cleanProjList(patch.saved_projects);
  if ("six_stars" in patch) cleaned.six_stars = uiState.six_stars = cleanSixList(patch.six_stars);
  if ("saved_prompts" in patch) cleaned.saved_prompts = uiState.saved_prompts = cleanSavedPrompts(patch.saved_prompts);
  uiStateKey = JSON.stringify(uiState);
  mirrorUiStateLocal();
  uiStatePending = { ...(uiStatePending || {}), ...cleaned };
  if (online) queueMicrotask(flushUiState);
}
function syncServerUiState(serverUi) {
  if (!serverUi || typeof serverUi !== "object") return false;
  if (!uiStateMigrated) {
    uiStateMigrated = true;
    let alreadyMigrated = false;
    try { alreadyMigrated = localStorage.getItem(UI_MIGRATED_KEY) === "1"; } catch {}
    if (!alreadyMigrated) {
      let localPromptsRaw = [];
      try { localPromptsRaw = JSON.parse(localStorage.getItem("h3.savedprompts.4.3") || "[]"); } catch {}
      const localPatch = {
        hidden_projects: cleanProjList([...(serverUi.hidden_projects || []), ...readStringList(HIDDEN_PROJECTS_KEY)]),
        detached_projects: cleanProjList([...(serverUi.detached_projects || []), ...readStringList(DETACHED_PROJECTS_KEY)]),
        saved_projects: cleanProjList([...(serverUi.saved_projects || []), ...readStringList(PROJECTS_KEY)]),
        six_stars: cleanSixList([...(serverUi.six_stars || []), ...readStringList(SIX_STAR_KEY)]),
        saved_prompts: cleanSavedPrompts([...(serverUi.saved_prompts || []), ...(Array.isArray(localPromptsRaw) ? localPromptsRaw : [])])
      };
      const diff = {};
      for (const k of ["hidden_projects", "detached_projects", "saved_projects", "six_stars", "saved_prompts"]) {
        const srvClean = k === "saved_prompts" ? cleanSavedPrompts(serverUi[k]) : k === "six_stars" ? cleanSixList(serverUi[k]) : cleanProjList(serverUi[k]);
        if (JSON.stringify(localPatch[k]) !== JSON.stringify(srvClean)) diff[k] = localPatch[k];
      }
      try { localStorage.setItem(UI_MIGRATED_KEY, "1"); } catch {}
      const changed = applyServerUiState(serverUi);
      if (Object.keys(diff).length) {
        patchUiState(diff);
        return true;
      }
      return changed;
    }
  }
  if (uiStateFlushing || uiStatePending) return false;
  return applyServerUiState(serverUi);
}
function savedProjects() {
  return uiState.saved_projects;
}
function hiddenProjectsSet() {
  return new Set(uiState.hidden_projects);
}
function detachedProjectsSet() {
  return new Set(uiState.detached_projects);
}
function sixStarSet() {
  return new Set(uiState.six_stars);
}
function addSixStar(id) {
  if (!id || !HEX32.test(id)) return;
  const set = sixStarSet();
  set.add(id.toLowerCase());
  patchUiState({ six_stars: [...set] });
}
function removeSixStar(id) {
  if (!id) return;
  const set = sixStarSet();
  if (set.delete(id.toLowerCase())) patchUiState({ six_stars: [...set] });
}
function effectiveRating(t) {
  if (!t) return 0;
  const r = Number(t.rating || 0);
  return r === 5 && sixStarSet().has(String(t.id || "").toLowerCase()) ? 6 : r;
}
function addSavedProject(name) {
  if (!validProjectName(name) || name === NEW_PROJECT || name === ALL_PROJECT) return;
  const patch = {};
  const list = [...savedProjects()];
  if (!list.includes(name)) {
    list.unshift(name);
    patch.saved_projects = list;
  }
  const detached = detachedProjectsSet();
  if (detached.delete(name)) patch.detached_projects = [...detached];
  if (Object.keys(patch).length) patchUiState(patch);
}
function removeSavedProject(name) {
  const next = savedProjects().filter(x => x !== name);
  if (next.length !== savedProjects().length) patchUiState({ saved_projects: next });
}
function addHiddenProject(name) {
  if (!validProjectName(name) || name === NEW_PROJECT || name === ALL_PROJECT) return;
  const set = hiddenProjectsSet();
  if (!set.has(name)) { set.add(name); patchUiState({ hidden_projects: [...set] }); }
}
function removeHiddenProject(name) {
  const set = hiddenProjectsSet();
  if (set.delete(name)) patchUiState({ hidden_projects: [...set] });
}
function addDetachedProject(name) {
  if (!validProjectName(name) || name === NEW_PROJECT || name === ALL_PROJECT) return;
  const set = detachedProjectsSet();
  if (!set.has(name)) { set.add(name); patchUiState({ detached_projects: [...set] }); }
}
function removeDetachedProject(name) {
  const set = detachedProjectsSet();
  if (set.delete(name)) patchUiState({ detached_projects: [...set] });
}
let lastProject = ALL_PROJECT, lastMoveTarget = "demo", lastByProject = "", projectDialogTarget = null;
let projectMenuOpen = false, topProjectMenuOpen = false, revealHiddenProjects = false, pendingHoldProject = null;
const hierarchySelects = () => ["byProject", "byScene", "byShot", "byTake"].map($).filter(Boolean);
function allExistingProjects() {
  const seen = new Set();
  const list = [];
  const detached = detachedProjectsSet();
  const add = name => {
    if (name && name !== NEW_PROJECT && name !== ALL_PROJECT && !detached.has(name) && !seen.has(name)) { seen.add(name); list.push(name); }
  };
  for (const t of data.takes) add(t.project);
  for (const name of savedProjects()) add(name);
  if (lastProject && lastProject !== ALL_PROJECT && !detached.has(lastProject)) add(lastProject);
  if (!detached.has("demo")) add("demo");
  return list;
}
function knownProjects(includeHidden = false) {
  const hidden = hiddenProjectsSet();
  const visible = allExistingProjects().filter(p => !hidden.has(p));
  if (!includeHidden) return visible;
  const hiddenList = [];
  const seen = new Set(visible);
  for (const p of allExistingProjects()) {
    if (hidden.has(p) && !seen.has(p)) { seen.add(p); hiddenList.push(p); }
  }
  for (const p of hidden) {
    if (p !== ALL_PROJECT && !detachedProjectsSet().has(p) && !seen.has(p)) { seen.add(p); hiddenList.push(p); }
  }
  return [...visible, ...hiddenList];
}
function syncTopProjectLabel() {
  const lbl = $("projectLabel");
  if (!lbl) return;
  const val = $("project")?.value || ALL_PROJECT;
  lbl.textContent = val || ALL_PROJECT;
  lbl.classList.toggle("is-hidden-proj", hiddenProjectsSet().has(val));
}
function setCreateProject(val) {
  const next = (!val || val === NEW_PROJECT) ? ALL_PROJECT : val;
  const el = $("project");
  if (el) {
    if (![...el.options].some(o => o.value === next)) el.add(new Option(next, next));
    el.value = next;
  }
  lastProject = next;
  syncTopProjectLabel();
  if (topProjectMenuOpen) renderTopProjectMenu();
  availability();
}
function syncProjectSelects(forceProject) {
  if (forceProject && forceProject !== NEW_PROJECT && forceProject !== ALL_PROJECT) addSavedProject(forceProject);
  const visible = knownProjects(false);
  const allConcrete = knownProjects(true);
  const topList = [ALL_PROJECT, ...allConcrete];
  const topEl = $("project");
  if (topEl) {
    const topKey = JSON.stringify(topList);
    const prev = forceProject || (topEl.value && topEl.value !== NEW_PROJECT ? topEl.value : lastProject);
    if (topEl.dataset.projKey !== topKey) {
      topEl.replaceChildren(new Option("＋ 新建项目", NEW_PROJECT), ...topList.map(p => new Option(p, p)));
      topEl.dataset.projKey = topKey;
    }
    const chosen = topList.includes(prev) ? prev : ALL_PROJECT;
    topEl.value = chosen;
    lastProject = chosen;
    syncTopProjectLabel();
    if (topProjectMenuOpen) renderTopProjectMenu();
  }
  const moveList = visible.length ? visible : ["demo"];
  const moveEl = $("moveTarget");
  if (moveEl) {
    const moveKey = JSON.stringify(moveList);
    const prev = moveEl.value && moveEl.value !== NEW_PROJECT ? moveEl.value : lastMoveTarget;
    if (moveEl.dataset.projKey !== moveKey) {
      moveEl.replaceChildren(new Option("＋ 新建项目", NEW_PROJECT), ...moveList.map(p => new Option(p, p)));
      moveEl.dataset.projKey = moveKey;
    }
    const chosen = moveList.includes(prev) ? prev : moveList[0];
    moveEl.value = chosen;
    lastMoveTarget = chosen;
  }
}
function openNewProjectDialog(selectEl) {
  const dlg = $("newProjectDialog"), input = $("newProjectName"), err = $("newProjectError");
  if (!dlg || !input) return;
  projectDialogTarget = selectEl;
  input.value = "";
  err.textContent = "";
  dlg.showModal();
  input.focus();
}
function attachLongPress(el, onTrigger) {
  let timerId = 0, startX = 0, startY = 0, fired = false;
  const cancel = () => {
    if (timerId) { clearTimeout(timerId); timerId = 0; }
    el.classList.remove("is-holding");
  };
  el.addEventListener("pointerdown", e => {
    if (e.button && e.button !== 0) return;
    if (e.target.closest("button")) return;
    fired = false;
    startX = e.clientX;
    startY = e.clientY;
    cancel();
    el.classList.add("is-holding");
    timerId = setTimeout(() => {
      timerId = 0;
      fired = true;
      el.classList.remove("is-holding");
      el.dataset.holdFired = "1";
      onTrigger();
    }, PROJECT_HOLD_MS);
  });
  el.addEventListener("pointermove", e => {
    if (!timerId) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancel();
  });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) el.addEventListener(ev, cancel);
  return () => {
    if (fired || el.dataset.holdFired === "1") {
      fired = false;
      delete el.dataset.holdFired;
      return true;
    }
    return false;
  };
}
function closeTopProjectMenu() {
  topProjectMenuOpen = false;
  pendingHoldProject = null;
  const menu = $("projectMenu"), btn = $("projectBtn");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}
function openTopProjectMenu() {
  closeByProjectMenu();
  topProjectMenuOpen = true;
  pendingHoldProject = null;
  renderTopProjectMenu();
  const menu = $("projectMenu"), btn = $("projectBtn");
  if (menu) menu.hidden = false;
  if (btn) btn.setAttribute("aria-expanded", "true");
}
function selectCreateProject(val) {
  const next = val || ALL_PROJECT;
  if (next === ALL_PROJECT && !hiddenProjectsSet().has(lastByProject)) revealHiddenProjects = false;
  setCreateProject(next);
  closeTopProjectMenu();
}
function renderTopProjectMenu() {
  const menu = $("projectMenu");
  if (!menu) return;
  const current = $("project")?.value || ALL_PROJECT;
  const hiddenSet = hiddenProjectsSet();
  const list = knownProjects(revealHiddenProjects);
  menu.replaceChildren();

  // 1. + 新建项目 (click creates; 5s long-press reveals hidden projects)
  const newRow = make("div", null, "proj-item is-new");
  newRow.setAttribute("role", "option");
  newRow.tabIndex = 0;
  newRow.append(make("span", "＋ 新建项目", "proj-name"));
  const wasNewHold = attachLongPress(newRow, () => {
    const hasHidden = hiddenProjectsSet().size > 0;
    revealHiddenProjects = true;
    pendingHoldProject = null;
    renderTopProjectMenu();
    if (!hasHidden) notice("当前没有已隐藏的项目");
  });
  newRow.onclick = () => {
    if (wasNewHold()) return;
    closeTopProjectMenu();
    openNewProjectDialog($("project"));
  };
  menu.append(newRow);

  // 2. 全部项目
  const isAll = !current || current === ALL_PROJECT;
  const allRow = make("div", null, "proj-item is-all" + (isAll ? " is-selected" : ""));
  allRow.setAttribute("role", "option");
  allRow.setAttribute("aria-selected", String(isAll));
  allRow.tabIndex = 0;
  allRow.append(make("span", "全部项目", "proj-name"));
  allRow.onclick = () => selectCreateProject(ALL_PROJECT);
  menu.append(allRow);

  // 3. Project items (no checkmark, no delete button; 5s long-press hides/unhides)
  for (const name of list) {
    const isHiddenProj = hiddenSet.has(name);
    const isSelected = current === name;
    const showHold = pendingHoldProject === name;
    const row = make(
      "div",
      null,
      "proj-item" + (isSelected ? " is-selected" : "") + (isHiddenProj ? " is-hidden-proj" : "") + (showHold ? " is-hold-open" : "")
    );
    row.dataset.project = name;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(isSelected));
    row.tabIndex = 0;
    row.append(make("span", name, "proj-name"));
    const wasRowHold = attachLongPress(row, () => {
      pendingHoldProject = name;
      renderTopProjectMenu();
    });
    if (showHold) {
      const actions = make("div", null, "proj-hold-actions");
      const actBtn = make("button", isHiddenProj ? "解除隐藏" : "隐藏", "proj-hold-btn " + (isHiddenProj ? "is-unhide" : "is-hide"));
      actBtn.type = "button";
      actBtn.onclick = e => {
        e.stopPropagation();
        if (isHiddenProj) unhideProjectNow(name);
        else hideProjectNow(name);
      };
      const cancelBtn = make("button", "取消", "proj-hold-btn");
      cancelBtn.type = "button";
      cancelBtn.onclick = e => {
        e.stopPropagation();
        pendingHoldProject = null;
        renderTopProjectMenu();
      };
      actions.append(actBtn, cancelBtn);
      row.append(actions);
    }
    row.onclick = () => {
      if (wasRowHold()) return;
      if (pendingHoldProject === name) return;
      selectCreateProject(name);
    };
    menu.append(row);
  }
}
function closeByProjectMenu() {
  projectMenuOpen = false;
  pendingHoldProject = null;
  const menu = $("byProjectMenu"), btn = $("byProjectBtn");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}
function openByProjectMenu() {
  closeTopProjectMenu();
  projectMenuOpen = true;
  pendingHoldProject = null;
  renderByProjectMenu();
  const menu = $("byProjectMenu"), btn = $("byProjectBtn");
  if (menu) menu.hidden = false;
  if (btn) btn.setAttribute("aria-expanded", "true");
}
function selectByProject(val) {
  const el = $("byProject");
  if (el) {
    if (![...el.options].some(o => o.value === val)) el.add(new Option(val || "全部项目", val));
    el.value = val;
  }
  lastByProject = val;
  if (!val) revealHiddenProjects = false;
  closeByProjectMenu();
  syncByProjectLabel();
  setCreateProject(val || ALL_PROJECT);
  library();
}
function syncByProjectLabel() {
  const lbl = $("byProjectLabel");
  if (!lbl) return;
  const val = $("byProject")?.value || "";
  lbl.textContent = val || "全部项目";
  lbl.classList.toggle("is-hidden-proj", hiddenProjectsSet().has(val));
}
function hideProjectNow(name) {
  addHiddenProject(name);
  pendingHoldProject = null;
  if (lastByProject === name || $("byProject")?.value === name) {
    if ($("byProject")) $("byProject").value = "";
    lastByProject = "";
  }
  if (lastProject === name || $("project")?.value === name) {
    if ($("project")) $("project").value = ALL_PROJECT;
    lastProject = ALL_PROJECT;
  }
  if (viewerOpen) {
    const t = take();
    const j = activeJob();
    const jp = j ? (j.project || getJobMeta(j.id)?.project || "") : "";
    if ((t && t.project === name) || (j && jp === name)) closeViewer(true);
  }
  for (const t of data.takes) if (t.project === name) selectedIds.delete(t.id);
  if ($("byProject")) $("byProject").dataset.key = "";
  syncProjectSelects();
  syncByProjectLabel();
  syncTopProjectLabel();
  if (projectMenuOpen) renderByProjectMenu();
  if (topProjectMenuOpen) renderTopProjectMenu();
  library();
  notice(`已隐藏项目「${name}」`);
}
function unhideProjectNow(name) {
  removeHiddenProject(name);
  pendingHoldProject = null;
  if (!hiddenProjectsSet().size) revealHiddenProjects = false;
  if ($("byProject")) $("byProject").dataset.key = "";
  syncProjectSelects();
  syncByProjectLabel();
  syncTopProjectLabel();
  if (projectMenuOpen) renderByProjectMenu();
  if (topProjectMenuOpen) renderTopProjectMenu();
  library();
  notice(`已解除隐藏项目「${name}」`);
}
function openDeleteProjectDialog(projName) {
  closeByProjectMenu();
  const dlg = $("deleteProjectDialog"), info = $("deleteProjectInfo");
  const btnAll = $("delProjAll"), btnOnly = $("delProjOnly"), btnCancel = $("delProjCancel");
  if (!dlg || !btnAll || !btnOnly || !btnCancel) return;
  const projTakes = data.takes.filter(t => t.project === projName);
  if (info) info.textContent = projTakes.length
    ? `项目「${projName}」包含 ${projTakes.length} 项生成内容。`
    : `项目「${projName}」当前没有生成内容。`;
  btnAll.disabled = btnOnly.disabled = btnCancel.disabled = false;
  btnCancel.onclick = () => dlg.close();
  btnOnly.onclick = () => {
    removeSavedProject(projName);
    removeHiddenProject(projName);
    addDetachedProject(projName);
    if ($("byProject")?.value === projName || lastByProject === projName) {
      if ($("byProject")) $("byProject").value = "";
      lastByProject = "";
    }
    if (lastProject === projName || $("project")?.value === projName) {
      if ($("project")) $("project").value = ALL_PROJECT;
      lastProject = ALL_PROJECT;
    }
    if ($("byProject")) $("byProject").dataset.key = "";
    syncProjectSelects();
    syncByProjectLabel();
    dlg.close();
    library();
    notice(`已删除项目「${projName}」，生成内容已保留在全部项目`);
  };
  btnAll.onclick = async () => {
    if (working || btnAll.disabled) return;
    btnAll.disabled = btnOnly.disabled = btnCancel.disabled = true;
    working = true;
    requestId++;
    clearTimeout(timer);
    try {
      const targets = data.takes.filter(t => t.project === projName);
      if (viewerOpen && targets.some(t => t.id === picked)) closeViewer(true);
      const tokens = [];
      for (const t of targets) {
        const plan = await api("plan-delete", { id: t.id });
        if (!plan?.token) throw new Error("未获取到删除范围，已取消操作。");
        tokens.push(plan.token);
      }
      for (const token of tokens) await api("purge", { token });
      for (const t of targets) selectedIds.delete(t.id);
      removeSavedProject(projName);
      removeHiddenProject(projName);
      removeDetachedProject(projName);
      if ($("byProject")?.value === projName || lastByProject === projName) {
        if ($("byProject")) $("byProject").value = "";
        lastByProject = "";
      }
      if (lastProject === projName || $("project")?.value === projName) {
        if ($("project")) $("project").value = ALL_PROJECT;
        lastProject = ALL_PROJECT;
      }
      if ($("byProject")) $("byProject").dataset.key = "";
      dlg.close();
      notice(`已删除项目「${projName}」及其 ${targets.length} 项生成内容`);
    } catch (err) {
      dlg.close();
      notice(err.message || "删除项目失败", true);
    } finally {
      working = false;
      syncProjectSelects();
      syncByProjectLabel();
      await poll();
    }
  };
  dlg.onclose = () => { btnAll.onclick = btnOnly.onclick = btnCancel.onclick = null; };
  dlg.showModal();
  btnCancel.focus();
}
function renderByProjectMenu() {
  const menu = $("byProjectMenu");
  if (!menu) return;
  const current = $("byProject")?.value || "";
  const hiddenSet = hiddenProjectsSet();
  const list = knownProjects(revealHiddenProjects);
  menu.replaceChildren();

  // 1. + 新建项目 (click creates; 10s long-press reveals hidden projects)
  const newRow = make("div", null, "proj-item is-new");
  newRow.setAttribute("role", "option");
  newRow.tabIndex = 0;
  newRow.append(make("span", "＋ 新建项目", "proj-name"));
  const wasNewHold = attachLongPress(newRow, () => {
    const hasHidden = hiddenProjectsSet().size > 0;
    revealHiddenProjects = true;
    pendingHoldProject = null;
    renderByProjectMenu();
    if (!hasHidden) notice("当前没有已隐藏的项目");
  });
  newRow.onclick = () => {
    if (wasNewHold()) return;
    closeByProjectMenu();
    openNewProjectDialog($("byProject"));
  };
  menu.append(newRow);

  // 2. 全部项目
  const allRow = make("div", null, "proj-item is-all" + (!current ? " is-selected" : ""));
  allRow.setAttribute("role", "option");
  allRow.setAttribute("aria-selected", String(!current));
  allRow.tabIndex = 0;
  allRow.append(make("span", "全部项目", "proj-name"));
  allRow.onclick = () => selectByProject("");
  menu.append(allRow);

  // 3. Project items
  for (const name of list) {
    const isHiddenProj = hiddenSet.has(name);
    const isSelected = current === name;
    const showHold = pendingHoldProject === name;
    const row = make(
      "div",
      null,
      "proj-item" + (isSelected ? " is-selected" : "") + (isHiddenProj ? " is-hidden-proj" : "") + (showHold ? " is-hold-open" : "")
    );
    row.dataset.project = name;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(isSelected));
    row.tabIndex = 0;
    row.append(make("span", name, "proj-name"));
    const wasRowHold = attachLongPress(row, () => {
      pendingHoldProject = name;
      renderByProjectMenu();
    });
    if (showHold) {
      const actions = make("div", null, "proj-hold-actions");
      const actBtn = make("button", isHiddenProj ? "解除隐藏" : "隐藏", "proj-hold-btn " + (isHiddenProj ? "is-unhide" : "is-hide"));
      actBtn.type = "button";
      actBtn.onclick = e => {
        e.stopPropagation();
        if (isHiddenProj) unhideProjectNow(name);
        else hideProjectNow(name);
      };
      const cancelBtn = make("button", "取消", "proj-hold-btn is-cancel");
      cancelBtn.type = "button";
      cancelBtn.onclick = e => {
        e.stopPropagation();
        pendingHoldProject = null;
        renderByProjectMenu();
      };
      actions.append(actBtn, cancelBtn);
      row.append(actions);
    } else {
      const right = make("div", null, "proj-item-right");
      const delBtn = make("button", "", "proj-del");
      delBtn.type = "button";
      delBtn.setAttribute("aria-label", "删除项目 " + name);
      delBtn.title = "删除项目 " + name;
      delBtn.append(icon("close"));
      delBtn.onpointerdown = e => e.stopPropagation();
      delBtn.onclick = e => {
        e.stopPropagation();
        openDeleteProjectDialog(name);
      };
      right.append(delBtn);
      row.append(right);
    }
    row.onclick = () => {
      if (wasRowHold()) return;
      if (pendingHoldProject === name) return;
      selectByProject(name);
    };
    menu.append(row);
  }
}
const names = () => Object.fromEntries(fields.map(key => {
  const v = $(key).value.trim();
  return [key, v === NEW_PROJECT ? "" : v];
}));
let data = { models:[], takes:[], jobs:[], presets:{} }, online = false;
let mode = "t2v", refs = [], working = false, picked, mid, panel = "", noticeTimer;
let actionKey, libraryKey, requestId = 0, activeJobs = new Set();
const take = () => data.takes.find(t => t.id === picked);
const master = t => t?.masters?.find(m => m.id === mid);
const stillMode = m => m === "t2i" || m === "edit";
const still = t => t?.kind === "image";
const dimensions = {
  video: [
    "864x480","480x864","1344x768","768x1344","768x576","576x768",
    "1152x864","864x1152","640x640","992x992","768x512","512x768",
    "1152x768","768x1152","640x512","512x640","1120x896","896x1120",
    "1024x576","576x1024","896x384","384x896","1344x576","576x1344"
  ],
  image: [
    "2048x2048","2720x1536","1536x2720","2304x1728","1728x2304",
    "2048x1536","1536x2048","2496x1664","1664x2496","2240x1792","1792x2240",
    "2560x1440","1440x2560","2912x1248","1248x2912","1536x1536","1024x1024",
    "1152x864","864x1152","1248x832","832x1248","1120x896","896x1120",
    "1536x864","864x1536"
  ],
  zimage: [
    "1024x1024","1280x720","720x1280","1152x864","864x1152",
    "1248x832","832x1248","1120x896","896x1120","1456x624","624x1456"
  ]
};
const defaults = {video:"t2v",image:"t2i"};
const lastSize = Object.fromEntries(Object.entries(dimensions).map(([k,v])=>[k,v[0]]));
let sizing = "video";
const videoPlaceholder = $("prompt").placeholder;
const modelNames = {anyflow:"AnyFlow 2.0",tela:"teLa 文本编码器",base:"原生基准",turbo:"8 步加速",ref:"多参考",image:"H3 Image",zimage:"Z-Image Turbo",relay:"RelayVSR X2",pi:"pi-H3"};
const engineName={tela:'teLa',comfyui:'ComfyUI',ffmpeg:'FFmpeg'};
const modeNames={t2v:'文生视频',i2v:'图生视频',fl2va:'首尾帧',ref2va:'多参考',t2i:'文生图',edit:'图片编辑'};
const presetNames={any4:'AnyFlow 2.0 · 文生 4 步',anyref:'AnyFlow 2.0 · 多参考 4 步',turbo8:'FL2VA · Turbo 8 步',base:'FL2VA · 原生基准',pi2:'pi-H3 · 2 步',pi4:'pi-H3 · 4 步',ref4:'Ref2VA · Turbo 4 步',image:'H3 Image · 6 步',zimage:'Z-Image Turbo · 8 步'};
const countsByPreset={any4:4,anyref:4,base:20,turbo8:8,pi2:2,pi4:4,ref4:4,image:6,zimage:8};
const knobs=['steps','sampler','shift','audio_shift','precision','attention','budget'];
let refMemory={}, compareId='', tier='balanced', formKey='', routeEngine='comfyui', initialized=false;
function choices(id,pairs,value){const e=$(id);e.replaceChildren(...pairs.map(([k,label])=>new Option(label,k)));e.value=value;}
function actualRatio(text){let [w,h]=text.split('x').map(Number);let a=w,b=h;while(b)[a,b]=[b,a%b];return (w/a)+'∶'+(h/a);}
function bestRoute(p){
  const available=p.startsWith('any')?[]:['comfyui'];if(!stillMode(mode)&&data.runtime?.tela) available.push('tela');
  const key=e=>[mode,p,e].join('/'),spec=e=>[key(e),$('resolution').value,stillMode(mode)?1:$('frames').value].join('/');
  const valid=available.filter(e=>key(e) in (data.routes||{}));
  const timed=valid.filter(e=>data.timings?.[spec(e)]>0);
  const engine=timed.sort((x,y)=>data.timings[spec(x)]-data.timings[spec(y)])[0]||valid[0]||available[0]||'comfyui';
  return {engine,valid,t: e=>data.timings?.[spec(e)],native:data.telaTimes?.[spec('tela')],hot:data.hot?.includes(spec('tela'))};
}
function setTier(value){
  tier=value;
  const fast=['pi2','pi4','any4','turbo8'].filter(p=>data.presets[p]&&bestRoute(p).valid.length&&!(p==='any4'&&$('engine').value==='comfyui'));
  const timing=p=>{const r=bestRoute(p);return r.t(r.engine)||Infinity;};fast.sort((a,b)=>timing(a)-timing(b));
  const preset=mode==='ref2va'?'ref4':mode==='edit'?'image':mode==='t2i'?(value==='fast'?'zimage':'image'):
    value==='quality'?'base':value==='fast'&&mode==='t2v'?(fast[0]||'turbo8'):'turbo8';
  $('preset').value=preset;
  formKey='';availability();
}
function baseParams(p,e){const pi=p.startsWith('pi'), native=e==='tela';return {
  precision:p==='zimage'?'bf16':native?'int8':'nvfp4',sampler:pi?(native?'piflow':'euler'):(p==='image'||native&&(p==='turbo8'||p.startsWith('any'))?'euler':'res_multistep'),
  steps:countsByPreset[p],shift:native&&p==='turbo8'?6:12,audio_shift:3,attention:p.startsWith('any')?'spark':native?'dense':'pytorch',budget:'auto'};}
function currentParams(){return Object.fromEntries(knobs.map(k=>[k,['shift','audio_shift','steps'].includes(k)?Number($(k).value):$(k).value]));}
function configure(p){
  const image=stillMode(mode),pi=p.startsWith('pi')||p.startsWith('any'), info=bestRoute(p),rt=data.runtime||{};
  $('engine').querySelector('[value=tela]').disabled=image||!rt.tela;
  $('engine').querySelector('[value=comfyui]').disabled=p.startsWith('any');
  if(image&&$('engine').value==='tela') $('engine').value='auto';
  const auto=$('engine').value==='auto', id=[mode,p,$('engine').value,!!rt.ck,!!rt.sparse,!!rt.tela,!!data.presets.int8].join('/');
  if(id!==formKey){
    const preserve=formKey && formKey.split('/').slice(0,3).join('/')===id.split('/').slice(0,3).join('/')?currentParams():null;
    if(!preserve)routeEngine=auto?info.engine:$('engine').value;
    const native=routeEngine==='tela',base=baseParams(p,routeEngine);
    choices('precision',p==='zimage'?[['bf16','模型 BF16']]:[...(!native?[['nvfp4','INT8 + NVFP4 文本']]:[]),...(data.presets.int8?[['int8','INT8 + INT8 文本']]:[])],base.precision);
    choices('sampler',pi||image?[[base.sampler,base.sampler]]:[['res_multistep','res_multistep'],['euler','euler']],base.sampler);
    choices('attention',native?[['dense','Dense'],['spark','Spark · 实验']]:[['pytorch','PyTorch SDPA'],...(rt.ck&&!image?[['ck','CK INT8 · 实验']]:[]),...(rt.sparse&&!image?[['spark','Spark 20% · 实验'],['sol','Sol · 实验']]:[])],base.attention);
    for(const k of ['precision','sampler','attention']) $(k).disabled=$(k).options.length===1;
    for(const k of ['steps','shift','audio_shift','budget']) $(k).value=base[k];
    $('steps').disabled=p!=='base';$('shifts').hidden=pi||image;
    $('shift').disabled=$('audio_shift').disabled=pi||image;$('budget').disabled=!native;
    $('computeHint').textContent=p==='base'?'支持 4–40 步自定义':'';
    if(preserve) for(const k of knobs){const e=$(k);if(!e.options||[...e.options].some(o=>o.value===String(preserve[k])))e.value=preserve[k];}
    formKey=id;
  }
  const base=baseParams(p,routeEngine),params=currentParams();
  const stock=knobs.every(k=>base[k]===params[k]), proven=stock&&info.valid.includes(routeEngine), seconds=stock&&info.t(routeEngine);
  $('tiers').hidden=mode==='edit';
  for(const b of $('tiers').children){b.setAttribute('aria-pressed',String(tier===b.dataset.tier));b.hidden=mode==='t2i'&&b.dataset.tier==='balanced'||mode==='ref2va'&&b.dataset.tier==='fast';}
  for(const o of $('preset').options){const verified=bestRoute(o.value).valid.length;const label=presetNames[o.value]+(verified?'':' · 实验');if(o.textContent!==label)o.textContent=label;}
  const routeParts=[engineName[routeEngine],params.steps+' 步',seconds?'约 '+time(seconds):!proven?'实验配置':''];
  if(routeEngine==='tela'&&stock){
    const stats=info.native||{};
    routeParts.push(info.hot?(rt.telaParked?'缓存待恢复':'缓存可复用'):'需加载');
    if(stats.warm)routeParts.push('连续 '+time(stats.warm));
    else if(stats.resume)routeParts.push('恢复 '+time(stats.resume));
    else if(stats.cold)routeParts.push('冷启 '+time(stats.cold));
  }
  $('route').textContent=routeParts.filter(Boolean).join(' · ');
  $('route').className=proven?'':'warn';
  const res=$('resolution').value;
  $('requestSummary').textContent=[dimLabel(res),image?'PNG':(+$('frames').value/24).toFixed(2)+' 秒',$('count').selectedOptions[0].text,$('seed').value!==''?'Seed '+$('seed').value:''].filter(Boolean).join(' · ');
}
const PROFILES='h3.profiles.4.3';
function profiles(){try{return JSON.parse(localStorage.getItem(PROFILES)||'[]');}catch{return [];}}
function storeProfiles(rows){localStorage.setItem(PROFILES,JSON.stringify(rows));}
function profileNow(){return {mode,preset:$('preset').value,engine:routeEngine,resolution:$('resolution').value,frames:$('frames').value,count:$('count').value,...currentParams()};}
function applySettings(r){
  const engine=r.engine||'comfyui';
  if(!data.presets[r.preset]||engine==='tela'&&!data.runtime?.tela||r.attention==='ck'&&!data.runtime?.ck||r.precision==='int8'&&!data.presets.int8)throw Error('此配置的模型或计算组件不可用，未应用。');
  changeMode(r.mode);tier='';$('engine').value=engine;$('preset').value=r.preset;adjustPresets();
  const targetRes=r.resolution||r.width+'x'+r.height;
  if([...$('resolution').options].some(o=>o.value===targetRes)){$('resolution').value=targetRes;lastSize[sizing]=targetRes;}
  if(r.frames)$('frames').value=r.frames;
  $('count').value=r.count||1;formKey='';configure(r.preset);
  for(const k of knobs)if(r[k]!=null)$(k).value=r[k];availability();
}
function saveProfile(id){
  const rows=profiles(),item=rows.find(x=>x.id===id);
  const name=prompt('预设名（仅保存生成设置，不含提示词、素材和种子）',item?.name||'');if(!name?.trim())return;
  const next={id:id||crypto.randomUUID(),name:name.trim().slice(0,40),settings:profileNow(),versions:item?[{name:item.name,settings:item.settings},...item.versions].slice(0,15):[]};
  storeProfiles([next,...rows.filter(x=>x.id!==id)]);if(panel)drawPanel();notice('个人预设已保存在当前浏览器');
}
function profileList(section){
  const rows=profiles();const head=section('个人预设');head.append(make('p','保存在当前浏览器，支持版本回滚。'),button('保存当前设置',()=>saveProfile()));
  for(const x of rows){const r=x.settings;const item=section(x.name);item.append(make('p',[modeNames[r.mode],engineName[r.engine],presetNames[r.preset],dimLabel(r.resolution),r.steps+' 步'].join(' · ')));
    const bar=make('div',null,'bar');bar.append(button('应用',()=>{applySettings(r);$('panel').close();$('advanced').open=true;}),button('用当前设置更新',()=>saveProfile(x.id)));
    if(x.versions.length)bar.append(button('回滚上一版',()=>{const old=x.versions.shift();Object.assign(x,old);storeProfiles(rows);drawPanel();notice('预设已回滚，点击应用即可使用');}));
    bar.append(button('移除预设',()=>{if(confirm('确认移除预设“'+x.name+'”及其版本？')){storeProfiles(rows.filter(y=>y.id!==x.id));drawPanel();}}));item.append(bar);
  }
}
function filters(){
  const hiddenSet = hiddenProjectsSet();
  let rows=data.takes;
  for(const [id,k,label] of [['byProject','project','项目'],['byScene','scene','场景'],['byShot','shot','镜头'],['byTake','id','Take']]){
    const el=$(id);
    if(id==='byProject'){
      const values=knownProjects(revealHiddenProjects),key=JSON.stringify([values, revealHiddenProjects]);
      if(el.dataset.key!==key){
        const cur=el.value===NEW_PROJECT?lastByProject:el.value;
        choices(id,[[NEW_PROJECT,'＋ 新建项目'],['','全部项目'],...values.map(v=>[v,v])],values.includes(cur)?cur:'');
        el.dataset.key=key;
      }
      const selected=el.value===NEW_PROJECT?lastByProject:el.value;
      syncByProjectLabel();
      if (projectMenuOpen) renderByProjectMenu();
      if(selected) rows=rows.filter(r=>r.project===selected);
      else rows=rows.filter(r=>!hiddenSet.has(r.project));
      continue;
    }
    const values=[...new Set(rows.map(r=>r[k]))],key=JSON.stringify(values);
    if(el.dataset.key!==key){choices(id,[['','全部'+label],...values.map(v=>[v,k==='id'?short(v):v])],values.includes(el.value)?el.value:'');el.dataset.key=key;}
    if(el.value)rows=rows.filter(r=>r[k]===el.value);
  }
  return rows;
}
function runtimePanel(section){
  const rt=data.runtime||{},env=section('运行环境与显存');
  env.append(make('p',`PyTorch ${rt.torch||'读取中'} · ComfyUI 0.48.0 · teLa ${rt.telaVersion||''} ${rt.telaParked?'已释放显存 · 内存缓存 10 分钟':rt.telaRunning?'运行中':rt.tela?'按需启动':'未就绪'}`),make('p',`模型占用 ${mb(summaryOf(data.models).received)} · D 盘可用 ${mb(rt.free||0)} / ${mb(rt.total||0)}`));
  const bar=make('div',null,'bar');const reserve=select('预留给桌面的显存',[2,3,4,5,6,7,8].map(n=>[n,'预留 '+n+' GiB']),rt.nextReserve,()=>{});
  const note=make('p',`当前预留 ${rt.reserve} GiB（重启生效）`);
  const release=button('释放空闲显存',async()=>{const ans=await api('free',{});notice('已核验可用显存 '+gb(ans.freeMiB)+' GiB');});
  bar.append(reserve,button('保存',async()=>{const r=await api('performance',{reserve:+reserve.value});note.textContent='已保存，重启后预留 '+r.reserve+' GiB';}),release);env.append(bar,note);
  const matrix=section('本机能力矩阵');
  const table=make('table');for(const cells of [['模式','ComfyUI','teLa'],...Object.entries(modeNames).map(([m,label])=>[label,...['comfyui','tela'].map(e=>{
    if(e==='tela'&&(stillMode(m)||!rt.tela))return stillMode(m)?'未接入':'未就绪';
    const list=Object.keys(data.routes||{}).filter(k=>k.startsWith(m+'/')&&k.endsWith('/'+e)).map(k=>k.split('/')[1]);return list.length?'已出片 · '+list.join(' / '):'实验';})])]){const row=make('tr');cells.forEach(c=>row.append(make('td',c)));table.append(row);}
  matrix.append(table,make('p','RelayVSR X2 · '+(data.presets.relay?(data.takes.some(t=>t.masters?.some(m=>m.method==='RelayVSR X2'))?'已出片':'权重已验证，待实测'):'权重未就绪')+'　·　Latent 重绘未接入'),button('管理个人预设',()=>openPanel('profiles')));
}

function dimInfo(value) {
  const key = String(value || "").trim();
  const [w, h] = key.split("x").map(Number);
  const srv = data?.dimension_labels?.[key];
  const orientation = srv?.orientation ?? (w === h ? "square" : w > h ? "landscape" : "portrait");
  const ratio = srv?.ratio ?? (w && h ? actualRatio(key).replace("∶", ":") : "");
  const [glyph, name, cls] = {
    landscape: ["▭", "横构图", "is-wide"],
    portrait: ["▯", "竖构图", "is-tall"],
    square: ["□", "方形构图", "is-square"]
  }[orientation] || ["▭", "横构图", "is-wide"];
  const label = srv?.label ?? (w && h ? `${glyph} ${w}×${h}（${ratio}）` : key);
  return { w, h, orientation, ratio, icon: glyph, name, cls, label };
}
function dimLabel(wOrStr, h) {
  if (h != null) return dimInfo(`${wOrStr}x${h}`).label;
  return dimInfo(wOrStr).label;
}
function renderResolutionOptions(values, selected) {
  const sel = $("resolution");
  const trigger = make("button", null, "select-trigger");
  trigger.type = "button";
  trigger.append(document.createElement("selectedcontent"));
  const opts = values.map(v => {
    const info = dimInfo(v);
    const opt = make("option");
    opt.value = v;
    opt.setAttribute("aria-label", `${info.name}，${info.w} 乘 ${info.h}，比例 ${info.ratio}`);
    const slot = make("span", null, "ratio-slot");
    slot.setAttribute("aria-hidden", "true");
    slot.append(make("span", null, "ratio-icon " + info.cls));
    const fallback = make("span", info.icon + " ", "ratio-fallback");
    fallback.setAttribute("aria-hidden", "true");
    opt.append(slot, fallback, make("span", `${info.w}×${info.h}（${info.ratio}）`, "ratio-label"));
    return opt;
  });
  sel.replaceChildren(trigger, ...opts);
  const chosen = values.includes(selected) ? selected : values[0];
  sel.value = chosen;
  lastSize[sizing] = chosen;
}
let lastResolutionList = "";
function sizesFor(preset) {
  const kind = ["image", "zimage"].includes(preset) ? preset : "video";
  const incoming = data?.dimensions?.[kind];
  const values = Array.isArray(incoming) && incoming.length ? incoming : dimensions[kind];
  const key = [kind, ...values].join("|");
  if (lastResolutionList === key) return;
  const current = $("resolution").value;
  if (current) lastSize[sizing] = current;
  sizing = kind;
  lastResolutionList = key;
  renderResolutionOptions(values, lastSize[kind]);
}
function adjustPresets() {
  const allowed = stillMode(mode) ? ["image"] : mode === "ref2va" ? ["ref4"] : ["base","turbo8"];
  if (mode === "t2i") allowed.push("zimage");
  if (mode === "t2v") for (const key of ["pi2","pi4"]) if (data.presets[key]) allowed.push(key);
  if(mode==='t2v'&&data.presets.any4&&$('engine').value!=='comfyui')allowed.push('any4');
  if(mode==='ref2va'&&data.presets.anyref&&$('engine').value!=='comfyui')allowed.push('anyref');
  const selected = $("preset").value;
  for (const o of $("preset").options) o.hidden = o.disabled = !allowed.includes(o.value);
  if (!allowed.includes(selected)) $("preset").value = allowed[0];
  sizesFor($("preset").value);
}

function notice(text, fail = false) {
  const box = $("notice");
  // Dialog contents must own any feedback while a modal is open.
  ($("panel").open ? $("panel") : document.body).append(box);
  box.hidden = false;
  box.className = fail ? "warn" : "";
  box.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, fail ? 9000 : 4000);
}
async function run(callback) {
  try { await callback(); }
  catch (error) { notice(error.message || "本地请求失败", true); }
}
async function api(path, body, raw = false) {
  const r = await fetch("/api/" + path, body === undefined ? {cache:"no-store",signal:AbortSignal.timeout(15000)} : {
    method:"POST", headers:{"X-Studio":"1","Content-Type":raw ? "application/octet-stream":"application/json"},
    body:raw ? body : JSON.stringify(body)
  });
  const payload = await r.json().catch(() => null);
  if (!r.ok || !payload) throw new Error(payload?.error || "本地服务返回 " + r.status);
  return payload;
}
async function act(path, payload, msg) {
  if (working) return;
  working = true;
  availability();
  try {
    await api(path, payload);
    if (msg) notice(msg);
    await refresh();
  } finally { working = false; availability(); }
}
function changeMode(next) {
  if (working || next === mode) return;
  const wasImage = stillMode(mode), image = stillMode(next);
  if (wasImage !== image) {
    const oldType = wasImage ? "image" : "video", newType = image ? "image" : "video";
    defaults[oldType] = mode;
    $("lengthLabel").hidden = image;
    $("format").textContent = image ? "PNG" : "24 FPS";
    $("generateLabel").textContent = image ? "生成图片" : "生成样片";
    $("countLabel").textContent = image ? "图片数量" : "样片数量";
    for (const o of $("count").options) o.textContent = o.value + (image ? " 张" : " 条");
    for (const b of $("mediaModes").querySelectorAll("button")) b.setAttribute("aria-pressed",String(b.dataset.type === newType));
  }
  refMemory[mode]=refs;mode = next;
  refs=refMemory[mode]||[];tier=next==='t2i'?'quality':'balanced';
  $('preset').value=stillMode(mode)?'image':mode==='ref2va'?'ref4':'turbo8'; formKey='';
  const ref = next === "ref2va";
  for (const b of $("modes").children) {
    b.hidden = stillMode(b.dataset.mode) !== image;
    b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  }
  adjustPresets();
  $("promptLabel").textContent = image ? (next === "edit" ? "编辑要求" : "画面描述") : "镜头描述";
  $("prompt").placeholder = image ? (next === "edit" ? "描述要修改的内容..." : "描述主体、光线与构图...") : videoPlaceholder;
  $("references").hidden = next === "t2v" || next === "t2i";
  $("refFiles").accept = ".png,.jpg,.jpeg,.webp" + (ref ? ",.wav,.mp4" : "");
  $("refFiles").multiple = ref || next === "fl2va" || next === "edit";
  $("refHint").textContent = image ? "首张为原图，最多 16 张" : ref ?
    "支持图/视频/音频，用 <Picture 1> 等标签引用" :
    next === "fl2va" ? "依次添加首帧与尾帧" : "添加 1 张首帧图";
  $("refHint").className = "";
  syncPromptModeUI();
  renderSavedPrompts();
  drawRefs();
  saveDraft();
}
function openRefPreview(src, title, mediaType = "image") {
  const dlg = $("refPreviewDialog"), img = $("refPreviewImg"), vid = $("refPreviewVideo"), heading = $("refPreviewTitle");
  if (!dlg) return;
  if (heading) heading.textContent = title || (mediaType === "video" ? "参考视频预览" : "参考图预览");
  if (mediaType === "video" && vid) {
    if (img) { img.hidden = true; img.removeAttribute("src"); }
    vid.hidden = false;
    vid.src = src;
    vid.load();
    if (!dlg.open) dlg.showModal();
    const p = vid.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  } else if (img) {
    if (vid) { vid.pause(); vid.hidden = true; vid.removeAttribute("src"); vid.load(); }
    img.hidden = false;
    img.src = src;
    if (!dlg.open) dlg.showModal();
  }
}
const refTileMeta = { i2v: ["首帧", 1], fl2va: ["首尾帧", 2], ref2va: ["参考", 15], edit: ["参考", 16] };
function updateAddRefTile() {
  const span = $("addRef")?.querySelector("span");
  if (!span) return;
  const [label, max] = refTileMeta[mode] || ["参考", 16];
  span.replaceChildren(make("b", label, "ref-add-name"), make("small", `(${refs.length}/${max})`, "ref-add-count"));
}
function kind(ext) { return ext === "mp4" ? "Video" : ext === "wav" ? "Audio" : "Picture"; }
function extOf(name) { return name.split(".").pop().toLowerCase().replace(/^jpeg$/,"jpg"); }
function drawRefs() {
  updateAddRefTile();
  $("refList").replaceChildren();
  const counters = {Picture:0,Video:0,Audio:0};
  refs.forEach((f, i) => {
    const type = kind(extOf(f.name));
    const key = mode === "edit" ? (i ? "参考图 " + i : "原图") : mode === "ref2va" ? "<" + type + " " + (++counters[type]) + ">" : ["首帧","尾帧"][i];
    const isThumb = type === "Picture" || type === "Video";
    const row = make("div", null, "item " + (isThumb ? ("ref-thumb" + (type === "Video" ? " is-video" : "")) : "ref-media"));
    const remove = button("", () => { if (!working) { refs.splice(i,1); drawRefs(); } }, "close", "ref-remove");
    remove.setAttribute("aria-label","移除" + key);
    remove.title = "移除 " + key;
    remove.onclick = e => { e.stopPropagation(); if (!working) { refs.splice(i,1); drawRefs(); } };
    const preview=make(type==='Picture'?'img':type==='Audio'?'audio':'video');
    preview.src='/inputs/'+f.name;
    const meta=make('div',null,'refMeta');
    if (type === "Audio") {
      preview.controls = true; preview.preload = "metadata";
      meta.append(make("span", key + "  " + f.label), preview);
      row.append(meta);
    } else if (type === "Video") {
      preview.muted = true; preview.playsInline = true; preview.preload = "metadata";
      const playBadge = make("span", null, "ref-play-badge");
      playBadge.setAttribute("aria-hidden", "true");
      playBadge.append(icon("play"));
      const tag = make("span", key, "ref-tag");
      meta.append(preview, playBadge, tag);
      meta.title = `${key} · ${f.label}（点击预览视频）`;
      meta.onclick = () => openRefPreview(preview.src, `${key} · ${f.label}`, "video");
      row.append(meta);
    } else {
      preview.alt=key;
      const syncNatural=()=>{if(preview.naturalWidth&&preview.naturalHeight){f.naturalWidth=preview.naturalWidth;f.naturalHeight=preview.naturalHeight;updateRefRatioHint();}};
      preview.onload=syncNatural;
      const tag = make("span", key, "ref-tag");
      meta.append(preview, tag);
      meta.title = `${key} · ${f.label}（点击放大预览）`;
      meta.onclick = () => {
        const dims = f.naturalWidth && f.naturalHeight ? ` · ${dimLabel(f.naturalWidth, f.naturalHeight)}` : "";
        openRefPreview(preview.src, `${key} · ${f.label}${dims}`, "image");
      };
      row.append(meta);
    }
    if(i){
      const up=button('←',null,null,'ref-up');
      up.setAttribute('aria-label','前移'+key);
      up.title='前移 '+key;
      up.onclick=e=>{e.stopPropagation();if(!working){[refs[i-1],refs[i]]=[refs[i],refs[i-1]];drawRefs();}};
      row.append(up);
    }
    row.append(remove);
    $("refList").append(row);
  });
  availability();
}
const imageLimits = {i2v:1,fl2va:2,ref2va:9,edit:16};
function imageTarget(next, count, videoCount = 0, audioCount = 0) {
  const list=next===mode ? refs : (refMemory[next]||[]);
  if(next==='i2v' && list.length){
    if(!confirm('图生视频已有首帧。用这张图片替换它吗？原作品会保留。')) return null;
    return [];
  }
  const curPic = list.filter(r=>kind(extOf(r.name))==='Picture').length;
  const curVid = list.filter(r=>kind(extOf(r.name))==='Video').length;
  const curAud = list.filter(r=>kind(extOf(r.name))==='Audio').length;
  if(curPic + count > imageLimits[next])
    throw Error(modeNames[next]+'最多可用 '+imageLimits[next]+' 张图。请先移除不需要的图片。');
  if(curVid + videoCount > 3)
    throw Error(modeNames[next]+'最多可用 3 段参考视频。请先移除不需要的视频。');
  if(curAud + audioCount > 3)
    throw Error(modeNames[next]+'最多可用 3 段参考音频。请先移除不需要的音频。');
  return list.slice();
}
function placeImages(next,list,added){
  changeMode(next);
  refs=refMemory[next]=list.concat(added);
  drawRefs();
  $('references').scrollIntoView({block:'nearest'});
  const label=next==='fl2va'&&refs.length===1?'已载入首帧，请再添加一张尾帧。':
    next==='i2v'?'已载入图生视频首帧。':next==='fl2va'?'首帧和尾帧已就绪。':
    next==='edit'?'已载入图片编辑素材。':'已添加到多参考素材。';
  notice(label);
}
async function sendToVideo(t,next){
  if(working||!online) throw Error('请等待工作台连接或处理完成。');
  const list=imageTarget(next,1);
  if(!list)return;
  working=true;availability();
  let staged;
  try { staged=await api('take-input',{id:t.id}); }
  finally { working=false;availability(); }
  placeImages(next,list,[{name:staged.name,label:'生成图 '+short(t.id)+' · '+size(t)}]);
}
const pasteFormats={
  'image/png':'png','image/jpeg':'jpg','image/webp':'webp',
  'video/mp4':'mp4','audio/wav':'wav','audio/x-wav':'wav','audio/wave':'wav'
};
function pasteExtOf(file) {
  const byMime = pasteFormats[(file.type || "").toLowerCase()];
  if (byMime) return byMime;
  const nameExt = (file.name || "").includes(".") ? extOf(file.name) : "";
  return ["png","jpg","webp","mp4","wav"].includes(nameExt) ? nameExt : "";
}
function pastedMedia(clipboard){
  const items = Array.from(clipboard?.items || []).filter(i => i.kind === "file");
  const fromItems = items.map(item => item.getAsFile()).filter(Boolean);
  const all = fromItems.length ? fromItems : Array.from(clipboard?.files || []);
  return all.filter(f => f && (f.type?.startsWith("image/") || f.type?.startsWith("video/") || f.type?.startsWith("audio/") || !!pasteExtOf(f)));
}
async function addPastedMedia(files){
  if(working||!online)throw Error('工作台正在处理请求或未连接，请稍后粘贴。');
  const pending = files.map((file, index) => {
    const ext = pasteExtOf(file);
    if (!ext) throw Error("剪贴板素材支持 PNG、JPG、WebP、MP4 或 WAV。");
    if (file.size > 512 * 1024 * 1024) throw Error("单个素材不能超过 512 MiB。");
    const t = kind(ext);
    const defaultLabel = t === "Video" ? "剪贴板视频 " : t === "Audio" ? "剪贴板音频 " : "剪贴板图片 ";
    return { file, ext, type: t, label: file.name || (defaultLabel + (index + 1)) };
  });
  const picCount = pending.filter(x => x.type === "Picture").length;
  const vidCount = pending.filter(x => x.type === "Video").length;
  const audCount = pending.filter(x => x.type === "Audio").length;
  const hasAv = vidCount > 0 || audCount > 0;
  const next = hasAv ? "ref2va" :
    mode === "t2v" ? (picCount === 1 ? "i2v" : picCount === 2 ? "fl2va" : "ref2va") :
    mode === "t2i" ? "edit" : mode;
  const list = imageTarget(next, picCount, vidCount, audCount);
  if (!list) return;
  working = true; availability();
  const added = [];
  try {
    for (const item of pending) {
      const { name } = await api("upload?ext=" + item.ext, item.file, true);
      added.push({ name, label: item.label });
    }
  } finally { working = false; availability(); }
  placeImages(next, list, added);
}
document.addEventListener('paste',e=>{
  if(e.defaultPrevented||document.querySelector('dialog[open]'))return;
  const files=pastedMedia(e.clipboardData);
  if(!files.length)return;
  e.preventDefault();
  run(()=>addPastedMedia(files));
});
const pasteHelp='点击添加 / 拖入 / Ctrl+V 粘贴图片或视频';
$('addRef').title=pasteHelp;
$('prompt').title=pasteHelp;
$('prompt').setAttribute('aria-keyshortcuts','Control+V');
updateAddRefTile();
async function upload(files, importing) {
  if (!files.length || working) return;
  if (importing && !data.ffmpeg) throw new Error("导入需要 FFmpeg 就绪。");
  const counts = {Picture:0,Video:0,Audio:0};
  if (!importing) refs.forEach(r => counts[kind(extOf(r.name))]++);
  for (const f of files) {
    const ext = extOf(f.name);
    if (f.size > 512 * 1024 * 1024) throw new Error("单个文件不能超过 512 MiB");
    if (!(importing ? ["mp4"] : mode === "ref2va" ? ["png","jpg","webp","wav","mp4"] : ["png","jpg","webp"]).includes(ext))
      throw new Error("当前模式不支持该文件类型");
    counts[kind(ext)]++;
  }
  if (!importing && (counts.Picture > imageLimits[mode] || counts.Video > 3 || counts.Audio > 3))
    throw new Error("参考素材数量超出当前模式上限");
  working = true;
  availability();
  try {
    for (const f of files) {
      notice("正在导入本机文件 " + f.name);
      const {name} = await api("upload?ext=" + extOf(f.name), f, true);
      if (importing) await api("import", {name,...names()});
      else refs.push({name,label:f.name});
    }
    notice(importing ? "导入已提交，请查看任务队列" : "参考素材已添加");
    await refresh();
  } finally { working = false; drawRefs(); }
}
let bestRefResolution = "";
function findClosestResolution(srcW, srcH) {
  const opts = [...$("resolution").options].map(o => o.value);
  if (!opts.length || !srcW || !srcH) return "";
  const srcRatio = srcW / srcH;
  let best = "", bestScore = Infinity, bestArea = -1;
  for (const v of opts) {
    const [w, h] = v.split("x").map(Number);
    if (!w || !h) continue;
    const r = w / h;
    const diff = Math.abs(r - srcRatio) / Math.max(r, srcRatio);
    const area = w * h;
    if (diff < bestScore - 0.005 || (Math.abs(diff - bestScore) <= 0.005 && area > bestArea)) {
      best = v; bestScore = diff; bestArea = area;
    }
  }
  return best;
}
function updateRefRatioHint() {
  const bar = $("refRatioBar"), btn = $("matchRefRatio");
  bestRefResolution = "";
  const src = refs[0];
  const supportsRatio = ["edit", "i2v", "fl2va"].includes(mode) && src && kind(extOf(src.name)) === "Picture" && src.naturalWidth && src.naturalHeight;
  let mismatch = false;
  if (supportsRatio) {
    const [w, h] = $("resolution").value.split("x").map(Number);
    if (w && h) {
      const a = src.naturalWidth / src.naturalHeight, b = w / h;
      mismatch = Math.abs(a - b) / Math.max(a, b) > 0.02;
      if (mismatch) {
        const closest = findClosestResolution(src.naturalWidth, src.naturalHeight);
        if (closest && closest !== $("resolution").value) {
          bestRefResolution = closest;
          const info = dimInfo(closest);
          if (btn) btn.textContent = `匹配原图比例（${info.w}×${info.h} · ${info.ratio}）`;
        }
      }
    }
  }
  if (bar) bar.hidden = !bestRefResolution;
  if (mode === "edit") {
    $("refHint").textContent = mismatch ? "首张为原图，最多 16 张 · 目标画幅与原图不同，编辑可能改变构图" : "首张为原图，最多 16 张";
    $("refHint").className = mismatch ? "warn" : "";
  }
}

/* Multi-track H3 prompt mode (Picture / Sound / Music <-> Plain text) */
let trackMode = false;
function primaryTrackTag() { return mode === "ref2va" ? "detailed_description" : "integrated_multimodal_description"; }
function composeTracks() {
  const pic = ($("trackPicture")?.value || "").trim();
  const snd = ($("trackSound")?.value || "").trim();
  const mus = ($("trackMusic")?.value || "").trim();
  if (!snd && !mus) return pic;
  const parts = [];
  if (pic) parts.push(`${primaryTrackTag()}: ${pic}`);
  if (snd) parts.push(`overall_soundscape: ${snd}`);
  if (mus) parts.push(`non_diegetic_music: ${mus}`);
  return parts.join("\n");
}
function parsePromptToTracks(raw) {
  const text = String(raw || "").trim();
  if (!text) return { picture: "", sound: "", music: "" };
  const tagRe = /^(integrated_multimodal_description|detailed_description|overall_soundscape|non_diegetic_music)\s*:\s*/i;
  const buckets = { picture: [], sound: [], music: [] };
  let cur = null, matchedAny = false;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(tagRe);
    if (m) {
      matchedAny = true;
      const k = m[1].toLowerCase();
      cur = k === "overall_soundscape" ? "sound" : k === "non_diegetic_music" ? "music" : "picture";
      const rest = line.slice(m[0].length).trim();
      if (rest) buckets[cur].push(rest);
    } else if (cur) {
      buckets[cur].push(line);
    }
  }
  if (!matchedAny) return { picture: text, sound: "", music: "" };
  return {
    picture: buckets.picture.join("\n").trim(),
    sound: buckets.sound.join("\n").trim(),
    music: buckets.music.join("\n").trim()
  };
}
function syncPromptModeUI() {
  const canTrack = !stillMode(mode);
  const toggle = $("promptModeToggle"), tracks = $("promptTracks"), rawEl = $("prompt");
  if (!toggle || !tracks || !rawEl) return;
  toggle.hidden = !canTrack;
  const active = canTrack && trackMode;
  toggle.setAttribute("aria-pressed", String(active));
  toggle.textContent = active ? "纯文本" : "分轨编写";
  rawEl.hidden = active;
  rawEl.required = !active;
  tracks.hidden = !active;
}
function setTrackMode(on, silent = false) {
  if (stillMode(mode)) on = false;
  if (on && !trackMode) {
    const parsed = parsePromptToTracks($("prompt").value);
    if ($("trackPicture")) $("trackPicture").value = parsed.picture;
    if ($("trackSound")) $("trackSound").value = parsed.sound;
    if ($("trackMusic")) $("trackMusic").value = parsed.music;
  } else if (!on && trackMode) {
    $("prompt").value = composeTracks();
  }
  trackMode = !!on;
  syncPromptModeUI();
  if (trackMode) $("prompt").value = composeTracks();
  availability();
  if (!silent) saveDraft();
}
function syncFromTracks() {
  $("prompt").value = composeTracks();
  availability();
  saveDraft();
}

/* Saved Prompts Quick Chips (server-synced via ui_state.saved_prompts) */
const SAVED_PROMPTS_KEY = "h3.savedprompts.4.3";
{
  let initPrompts = [];
  try { initPrompts = JSON.parse(localStorage.getItem(SAVED_PROMPTS_KEY) || "[]"); } catch {}
  uiState.saved_prompts = cleanSavedPrompts(initPrompts);
}
function readSavedPrompts() {
  return uiState.saved_prompts;
}
function writeSavedPrompts(list) {
  patchUiState({ saved_prompts: cleanSavedPrompts(list) });
}
function applyPromptText(text) {
  $("prompt").value = text;
  if (trackMode && !stillMode(mode)) {
    const parsed = parsePromptToTracks(text);
    $("trackPicture").value = parsed.picture;
    $("trackSound").value = parsed.sound;
    $("trackMusic").value = parsed.music;
  }
  availability();
  saveDraft();
}
function saveCurrentPrompt(textOverride, categoryOverride) {
  const text = String(textOverride ?? $("prompt").value ?? "").trim().slice(0, 4000);
  if (!text) { notice("提示词为空，无法保存", true); return; }
  const suggested = text.replace(/^(integrated_multimodal_description|detailed_description)\s*:\s*/i, "").replace(/\s+/g, " ").slice(0, 14);
  const name = prompt("保存为常用提示词（名称）", suggested);
  if (!name?.trim()) return;
  const media = (categoryOverride || (stillMode(mode) ? "image" : "video")) === "image" ? "image" : "video";
  const cleanName = name.trim().slice(0, 32);
  const uid = (crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : String(Date.now()));
  const list = [...readSavedPrompts()];
  list.unshift({ id: `${uid}|${cleanName}`, text, media });
  writeSavedPrompts(list);
  renderSavedPrompts();
  notice(`已保存常用提示词「${cleanName}」`);
}
function renderSavedPrompts() {
  const bar = $("savedPrompts");
  if (!bar) return;
  const cat = stillMode(mode) ? "image" : "video";
  const all = readSavedPrompts();
  const list = all.filter(x => !x.media || x.media === cat);
  bar.hidden = !list.length;
  bar.replaceChildren();
  for (const item of list) {
    const label = promptDisplayName(item);
    const wrap = make("div", null, "saved-chip");
    wrap.setAttribute("role", "listitem");
    const fillBtn = make("button", null, "saved-chip-fill");
    fillBtn.type = "button";
    fillBtn.title = `${label}（点击填入，右键移除）\n${item.text.slice(0, 140)}`;
    fillBtn.append(icon("bookmark"), make("span", label));
    fillBtn.onclick = () => { applyPromptText(item.text); notice(`已填入「${label}」`); };
    fillBtn.oncontextmenu = e => {
      e.preventDefault();
      if (confirm(`移除常用提示词「${label}」？`)) {
        writeSavedPrompts(readSavedPrompts().filter(x => x.id !== item.id));
        renderSavedPrompts();
      }
    };
    const delBtn = make("button", "", "saved-chip-del");
    delBtn.type = "button";
    delBtn.setAttribute("aria-label", "移除常用提示词 " + label);
    delBtn.append(icon("close"));
    delBtn.onclick = e => {
      e.stopPropagation();
      if (confirm(`移除常用提示词「${label}」？`)) {
        writeSavedPrompts(readSavedPrompts().filter(x => x.id !== item.id));
        renderSavedPrompts();
      }
    };
    wrap.append(fillBtn, delBtn);
    bar.append(wrap);
  }
}

/* Draft & Form Auto-Persistence */
const DRAFT_KEY = "h3.draft.4.3";
let draftSaveTimer = 0, draftRestored = false;
function readDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    return d && typeof d === "object" ? d : null;
  } catch { return null; }
}
function saveDraft() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    try {
      const payload = {
        mode,
        prompt: $("prompt").value,
        trackMode,
        tracks: {
          picture: $("trackPicture")?.value || "",
          sound: $("trackSound")?.value || "",
          music: $("trackMusic")?.value || ""
        },
        preset: $("preset").value,
        resolution: $("resolution").value,
        frames: $("frames").value,
        count: $("count").value
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    } catch {}
  }, 160);
}
function restoreDraftText() {
  const d = readDraft();
  if (!d) return;
  if (typeof d.prompt === "string") $("prompt").value = d.prompt;
  if (d.tracks) {
    if ($("trackPicture")) $("trackPicture").value = d.tracks.picture || "";
    if ($("trackSound")) $("trackSound").value = d.tracks.sound || "";
    if ($("trackMusic")) $("trackMusic").value = d.tracks.music || "";
  }
  if (d.trackMode && !stillMode(d.mode || mode)) {
    trackMode = true;
    syncPromptModeUI();
  }
}
function restoreDraftSettings() {
  if (draftRestored) return;
  draftRestored = true;
  const d = readDraft();
  if (!d) return;
  if (d.mode && modeNames[d.mode] && d.mode !== mode) changeMode(d.mode);
  if (d.preset && [...$("preset").options].some(o => o.value === d.preset && !o.disabled && !o.hidden)) {
    $("preset").value = d.preset;
    adjustPresets();
  }
  if (d.resolution && [...$("resolution").options].some(o => o.value === d.resolution)) {
    $("resolution").value = d.resolution;
    lastSize[sizing] = d.resolution;
  }
  if (d.frames && [...$("frames").options].some(o => o.value === String(d.frames))) $("frames").value = String(d.frames);
  if (d.count && [...$("count").options].some(o => o.value === String(d.count))) $("count").value = String(d.count);
  if (d.trackMode && !stillMode(mode)) {
    trackMode = true;
    syncPromptModeUI();
  }
  formKey = "";
}

function availability() {
  adjustPresets();
  updateRefRatioHint();
  if ($("savePromptBtn")) $("savePromptBtn").hidden = !$("prompt").value.trim();
  const preset = $("preset").value;
  const image = stillMode(mode);
  configure(preset);
  let reason = "";
  let missingPrompt = false;
  if (!online) reason = "等待本地服务连接";
  else if (working) reason = "正在提交...";
  else if (!data.presets[preset]) reason = "当前预设未就绪";
  else if(routeEngine==='tela'&&!data.runtime?.tela) reason='teLa 未就绪';
  else if(!$('precision').value||!$('sampler').value||!$('attention').value)reason='请选择计算参数';
  else if(!fields.every(k=>{const v=$(k).value.trim();return v&&v!==NEW_PROJECT;})) reason='请填写项目、场景和镜头';
  else if(['steps','shift','audio_shift','seed'].some(k=>!$(k).validity.valid)) reason='参数超出范围';
  else if (!image && !data.ffmpeg) reason = "等待 FFmpeg 就绪";
  else if (refs.length < ({t2v:0,i2v:1,fl2va:2,ref2va:1,t2i:0,edit:1})[mode]) reason = "请添加参考素材";
  else if (!$("prompt").value.trim()) missingPrompt = true;
  $("readyText").textContent = reason ? reason : (!missingPrompt && $("seed").value && +$("count").value > 1 ? "种子将逐条 +1" : "");
  if(!reason&&!missingPrompt&&!data.comfy)$('readyText').textContent='GPU 启动中，可先排队';
  $('readyText').className=reason?'warn':'';
  $('generate').title=reason||(missingPrompt?'请输入'+$('promptLabel').textContent:$('readyText').textContent);
  $('generate').disabled=!!reason||missingPrompt;
  $("addRef").disabled = !online || working;
  for (const b of document.querySelectorAll(".import")) {
    b.disabled = !online || !data.ffmpeg || working;
    b.title = data.ffmpeg ? "导入到左侧所选项目、场景和镜头" : "等待 FFmpeg 安装完成";
  }
}
const JOB_META_KEY = "h3.jobmeta.4.3";
function readJobMetaMap() {
  try {
    const obj = JSON.parse(localStorage.getItem(JOB_META_KEY) || "{}");
    return obj && typeof obj === "object" ? obj : {};
  } catch { return {}; }
}
function saveJobMeta(ids, req) {
  if (!Array.isArray(ids) || !ids.length) return;
  const map = readJobMetaMap();
  const entry = {
    prompt: req.prompt || "",
    project: req.project || "",
    scene: req.scene || "",
    shot: req.shot || "",
    width: req.width,
    height: req.height,
    frames: req.frames,
    ts: Date.now()
  };
  for (const id of ids) map[id] = entry;
  const keys = Object.keys(map).sort((a, b) => (map[b]?.ts || 0) - (map[a]?.ts || 0)).slice(0, 120);
  const pruned = Object.fromEntries(keys.map(k => [k, map[k]]));
  try { localStorage.setItem(JOB_META_KEY, JSON.stringify(pruned)); } catch {}
}
function getJobMeta(id) {
  return readJobMetaMap()[id] || null;
}
async function submit() {
  if ($("generate").disabled || working) return;
  const [width,height] = $("resolution").value.split("x").map(Number);
  const req = {mode,...names(),width,height,engine:routeEngine,...currentParams(),preset:$("preset").value,
    prompt:$("prompt").value.trim(),count:+$("count").value,
    seed:$("seed").value === "" ? null : +$("seed").value,refs:refs.map(r => r.name)};
  if (!stillMode(mode)) {req.frames = +$("frames").value;req.fps=24;}
  working = true;
  availability();
  try {
    const res = await api("generate", req);
    saveJobMeta(res?.ids, req);
    notice(stillMode(mode) ? "图片任务已加入队列" : "样片任务已加入队列");
    await refresh();
  } finally { working = false; availability(); }
}
function copyRequest(t, withSeed = false) {
  const r = t.request || t;
  if (working || !r.prompt) return;
  if (["pi2","pi4"].includes(r.preset) && !data.presets[r.preset]) throw new Error("原预设不可用，无法复制这组参数。");
  applySettings(r);
  syncProjectSelects(t.project);
  setCreateProject(t.project || ALL_PROJECT);
  for (const k of ["scene", "shot"]) $(k).value = t[k];
  applyPromptText(r.prompt);
  $("preset").value = r.preset || (still(t) ? "image" : "base");
  sizesFor($("preset").value);
  const copyRes = r.width + "x" + r.height;
  if ([...$("resolution").options].some(o => o.value === copyRes)) {
    $("resolution").value = copyRes;
    lastSize[sizing] = copyRes;
  }
  if (!still(t)) $("frames").value = r.frames;
  $("seed").value = withSeed && t.seed != null ? t.seed : "";
  $("count").value = 1;
  refs = (r.refs || []).map(name => ({name,label:name}));
  drawRefs();
  saveDraft();
  (trackMode && !stillMode(mode) ? $("trackPicture") : $("prompt")).focus();
  notice(withSeed && t.seed != null ? "已复用参数并保留原种子" : "已复用参数（随机种子）");
}

const VIEW_DENSITY_KEY = "h3.viewdensity.4.3";
const CARD_SCALE_KEY = "h3.cardscale.4.3";
let viewDensity = (() => {
  try { return localStorage.getItem(VIEW_DENSITY_KEY) === "large" ? "large" : "compact"; }
  catch { return "compact"; }
})();
let cardScale = (() => {
  try {
    const n = Number(localStorage.getItem(CARD_SCALE_KEY));
    return [1, 2, 3].includes(n) ? n : 2;
  } catch { return 2; }
})();
const reducedMotionMQ = window.matchMedia("(prefers-reduced-motion: reduce)");
let gridFlipAnims = [];
function clearGridFlip() {
  for (const anim of gridFlipAnims) {
    try { anim.cancel(); } catch {}
  }
  gridFlipAnims = [];
  const box = $("takes");
  if (box) box.classList.remove("is-flipping");
}
function animateGridLayout(mutate) {
  const box = $("takes");
  if (!box || reducedMotionMQ.matches) {
    mutate();
    return;
  }
  clearGridFlip();
  const vh = window.innerHeight || 900;
  const first = [];
  for (const el of box.children) {
    if (!el.classList.contains("clip") && !el.classList.contains("job-card")) continue;
    const r = el.getBoundingClientRect();
    if (r.top > vh + 40) break;
    if (r.width <= 0 || r.bottom < -40) continue;
    first.push([el, r.left, r.top, r.width]);
    if (first.length >= 16) break;
  }
  mutate();
  if (!first.length) return;
  const moved = [];
  for (const [el, ol, ot, ow] of first) {
    const nr = el.getBoundingClientRect();
    if (nr.width <= 0 || nr.top > vh + 120 || nr.bottom < -120) continue;
    const dx = ol - nr.left;
    const dy = ot - nr.top;
    const sx = ow / nr.width;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.005) continue;
    moved.push([el, dx, dy, sx]);
  }
  if (!moved.length) return;
  box.classList.add("is-flipping");
  const anims = [];
  for (const [el, dx, dy, sx] of moved) {
    const anim = el.animate(
      [
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx})` },
        { transform: "translate3d(0, 0, 0) scale(1)" }
      ],
      { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
    anims.push(anim);
  }
  gridFlipAnims = anims;
  const last = anims[anims.length - 1];
  last.onfinish = last.oncancel = () => {
    if (gridFlipAnims === anims) {
      gridFlipAnims = [];
      box.classList.remove("is-flipping");
    }
  };
}
let largeOpenRaf = 0;
function syncViewDensityUI(immediate = false) {
  if ($("viewDensity")) {
    for (const b of $("viewDensity").querySelectorAll("button")) {
      b.setAttribute("aria-pressed", String(b.dataset.density === viewDensity));
    }
  }
  if ($("cardScale")) $("cardScale").value = String(cardScale);
  const box = $("takes");
  if (!box) return;
  cancelAnimationFrame(largeOpenRaf);
  const isLarge = viewDensity === "large";
  box.classList.toggle("is-large", isLarge);
  box.dataset.scale = String(cardScale);
  if (!isLarge) {
    box.classList.remove("is-large-open");
  } else if (immediate || box.classList.contains("is-large-open")) {
    box.classList.add("is-large-open");
  } else {
    largeOpenRaf = requestAnimationFrame(() => {
      if (viewDensity === "large") box.classList.add("is-large-open");
    });
  }
}
let mediaFilter = "all", favOnly = false, lockOnly = false, stateFetchedAt = performance.now();
const starFilters = new Set();
let selectMode = false, lastCheckedId = null, lastVisibleList = [];
const selectedIds = new Set();
function pruneSelection() {
  const valid = new Set(data.takes.map(t => t.id));
  for (const id of [...selectedIds]) if (!valid.has(id)) selectedIds.delete(id);
}
function toggleSelectId(id, shift) {
  if (shift && lastCheckedId && lastVisibleList.length) {
    const a = lastVisibleList.indexOf(lastCheckedId), b = lastVisibleList.indexOf(id);
    if (a !== -1 && b !== -1) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      const add = !selectedIds.has(id);
      for (let i = lo; i <= hi; i++) {
        if (add) selectedIds.add(lastVisibleList[i]); else selectedIds.delete(lastVisibleList[i]);
      }
      lastCheckedId = id;
      syncSelectionUI();
      return;
    }
  }
  if (selectedIds.has(id)) selectedIds.delete(id); else selectedIds.add(id);
  lastCheckedId = id;
  syncSelectionUI();
}
function syncSelectionUI() {
  const active = selectMode || selectedIds.size > 0;
  const takesEl = $("takes");
  if (takesEl) {
    takesEl.classList.toggle("is-selecting", active);
    for (const card of takesEl.querySelectorAll(".clip")) {
      const sel = selectedIds.has(card.dataset.takeId);
      card.classList.toggle("is-selected", sel);
      const chk = card.querySelector(".clip-check");
      if (chk) chk.setAttribute("aria-pressed", String(sel));
    }
  }
  if ($("toggleSelect")) $("toggleSelect").setAttribute("aria-pressed", String(active));
  if ($("batchBar")) $("batchBar").hidden = !active;
  if ($("batchCount")) $("batchCount").textContent = `已选 ${selectedIds.size} 项`;
  const allVisibleSelected = lastVisibleList.length > 0 && lastVisibleList.every(id => selectedIds.has(id));
  if ($("selectAll")) $("selectAll").textContent = allVisibleSelected ? "取消全选" : "全选当前";
  const none = selectedIds.size === 0 || working || !online;
  for (const id of ["batchMove", "batchHide", "batchPurge"]) {
    if ($(id)) $(id).disabled = none;
  }
  if ($("moveTarget") && selectedIds.size > 0) {
    const curProjects = new Set([...selectedIds].map(id => data.takes.find(t => t.id === id)?.project).filter(Boolean));
    if (curProjects.size === 1 && curProjects.has($("moveTarget").value)) {
      const other = knownProjects().find(p => !curProjects.has(p));
      if (other) { $("moveTarget").value = other; lastMoveTarget = other; }
    }
  }
}
async function batchHide() {
  const ids = [...selectedIds];
  if (!ids.length || working) return;
  working = true; availability(); syncSelectionUI();
  try {
    for (const id of ids) await api("hide", { id });
    selectedIds.clear(); selectMode = false;
    notice(`已移除 ${ids.length} 条记录，本地文件仍保留`);
    await refresh();
  } finally { working = false; availability(); syncSelectionUI(); }
}
async function batchPurge() {
  const ids = [...selectedIds];
  if (!ids.length || deletionPending || working || $("purgeDialog").open) return;
  deletionPending = true;
  const plans = [];
  let totalFiles = 0, totalBytes = 0, hasLocked = false;
  try {
    for (const id of ids) {
      const plan = await api("plan-delete", { id });
      if (!plan?.token || !plan.scope) throw new Error("未获取到完整的删除范围，请刷新后重试。");
      const files = Array.isArray(plan.files) ? plan.files.length : Number(plan.files || 0);
      totalFiles += files;
      totalBytes += Number(plan.bytes || 0);
      if (plan.locked) hasLocked = true;
      const t = data.takes.find(x => x.id === id);
      const label = t ? `${t.project} / ${t.scene} / ${t.shot} · ${short(id)}` : short(id);
      plans.push({ id, token: plan.token, label });
    }
  } finally { deletionPending = false; }
  const dlg = $("purgeDialog"), summary = $("purgeSummary");
  summary.replaceChildren(
    make("p", `共 ${plans.length} 项作品 · ${totalFiles} 个文件 · ${totalBytes.toLocaleString("zh-CN")} 字节`),
    make("pre", plans.map(p => p.label).join("\n"))
  );
  if (hasLocked) summary.append(make("p", "包含已锁定作品。", "warn"));
  summary.append(make("p", "将永久删除本地文件且不可恢复；如需保留文件请点「删除记录」。", "warn"));
  const destroy = $("destroy"), keep = $("keep");
  destroy.disabled = keep.disabled = false;
  dlg.oncancel = e => { if (destroy.disabled) e.preventDefault(); };
  keep.onclick = () => dlg.close();
  destroy.onclick = async () => {
    if (working || destroy.disabled) return;
    destroy.disabled = keep.disabled = true;
    if (picked && ids.includes(picked)) releasePlayers();
    working = true;
    requestId++;
    clearTimeout(timer);
    try {
      for (const p of plans) await api("purge", { token: p.token });
      selectedIds.clear(); selectMode = false;
      dlg.close();
      notice(`已彻底删除 ${plans.length} 项`);
    } catch (err) {
      dlg.close();
      notice(err.message, true);
    } finally {
      working = false;
      await poll();
      syncSelectionUI();
    }
  };
  dlg.onclose = () => { destroy.onclick = null; summary.replaceChildren(); };
  dlg.showModal();
  keep.focus();
}
async function batchMove() {
  const ids = [...selectedIds];
  const target = $("moveTarget")?.value;
  if (!ids.length || !target || target === NEW_PROJECT || working) return;
  const toMove = ids.filter(id => data.takes.find(t => t.id === id)?.project !== target);
  if (!toMove.length) { notice(`所选作品已在「${target}」中`); return; }
  working = true; availability(); syncSelectionUI();
  try {
    await api("move", { ids: toMove, project: target });
    selectedIds.clear(); selectMode = false;
    addSavedProject(target);
    notice(`已移动 ${toMove.length} 项到「${target}」`);
    await refresh();
  } catch (err) {
    if (String(err.message || "").includes("未提供此操作") || String(err.message || "").includes("404")) {
      throw new Error("当前服务不支持批量移动。请确认工作台版本，等生成队列空闲后再更新并重启服务。");
    }
    throw err;
  } finally { working = false; availability(); syncSelectionUI(); }
}
const isJobImage = j => j.kind === "generate" && (["image","zimage"].includes(j.preset) || stillMode(j.mode));
function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const pad = n => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}
function syncFilterUI() {
  if ($("typeFilter")) {
    for (const b of $("typeFilter").querySelectorAll("button"))
      b.setAttribute("aria-pressed", String(b.dataset.media === mediaFilter));
  }
  if ($("filterFavorite")) $("filterFavorite").setAttribute("aria-pressed", String(favOnly));
  if ($("filterLocked")) $("filterLocked").setAttribute("aria-pressed", String(lockOnly));
  if ($("ratingFilter")) {
    for (const b of $("ratingFilter").querySelectorAll("button"))
      b.setAttribute("aria-pressed", String(starFilters.has(+b.dataset.star)));
  }
  const hasHierarchy = hierarchySelects().some(s => s.value);
  const anyActive = mediaFilter !== "all" || favOnly || lockOnly || starFilters.size > 0 || !!$("search").value.trim() || hasHierarchy;
  if ($("resetFilters")) $("resetFilters").hidden = !anyActive;
  if ($("filter")) {
    $("filter").value = !starFilters.size && !favOnly && !lockOnly ? mediaFilter :
      !starFilters.size && mediaFilter === "all" && favOnly && !lockOnly ? "favorite" :
      !starFilters.size && mediaFilter === "all" && lockOnly && !favOnly ? "locked" : "all";
  }
}
async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch {}
  }
  const ta = make("textarea");
  ta.value = text;
  ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
  document.body.append(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("复制失败，请手动选中复制");
}
function updateJobTimers() {
  const nowPerf = performance.now();
  for (const card of $("takes").querySelectorAll('.job-card[data-status="running"]')) {
    const el = card.querySelector(".job-time");
    if (!el) continue;
    const base = Number(card.dataset.elapsed || 0);
    const fetched = Number(card.dataset.fetched || nowPerf);
    el.textContent = formatClock(base + Math.max(0, (nowPerf - fetched) / 1000));
  }
  const js = $("jobStage");
  if (js && !js.hidden && js.dataset.status === "running") {
    const el = js.querySelector(".job-stage-time");
    if (el) {
      const base = Number(js.dataset.elapsed || 0);
      const fetched = Number(js.dataset.fetched || nowPerf);
      el.textContent = "已耗时 " + formatClock(base + Math.max(0, (nowPerf - fetched) / 1000));
    }
  }
}
function jobDisplayName(j) {
  if (j.kind === "generate") return isJobImage(j) ? "生成图片" : "生成视频";
  return labels[j.kind] || j.kind;
}
function activeQueueForLibrary(q) {
  const rank = {running:0, queued:1};
  const hiddenSet = hiddenProjectsSet();
  const projVal = $("byProject")?.value === NEW_PROJECT ? lastByProject : ($("byProject")?.value || "");
  const sceneVal = $("byScene")?.value || "";
  const shotVal = $("byShot")?.value || "";
  const takeVal = $("byTake")?.value || "";
  const allActive = data.jobs.filter(isActive).sort((x, y) => (rank[x.status] ?? 2) - (rank[y.status] ?? 2) || (x.created || 0) - (y.created || 0));
  const scoped = allActive.filter(j => {
    const meta = getJobMeta(j.id) || {};
    const jp = j.project || meta.project || "";
    const js = j.scene || meta.scene || "";
    const jh = j.shot || meta.shot || "";
    if (!projVal && hiddenSet.has(jp)) return false;
    if (projVal && jp !== projVal) return false;
    if (sceneVal && js !== sceneVal) return false;
    if (shotVal && jh !== shotVal) return false;
    return true;
  });
  const badge = $("activeQueueBadge");
  if (badge) {
    badge.hidden = !scoped.length;
    if (scoped.length) {
      const running = scoped.filter(j => j.status === "running").length;
      badge.textContent = running ? `生成中 ${scoped.length}` : `队列中 ${scoped.length}`;
    }
  }
  if (favOnly || lockOnly || starFilters.size > 0 || takeVal) return [];
  return scoped.filter(j => {
    const img = isJobImage(j);
    if (mediaFilter === "image" && !img) return false;
    if (mediaFilter === "video" && img) return false;
    if (!q) return true;
    const meta = getJobMeta(j.id) || {};
    return [jobDisplayName(j), modeNames[j.mode], engineName[j.engine], j.preset, j.stage, j.id, j.project || meta.project, j.scene || meta.scene, j.shot || meta.shot, j.prompt || meta.prompt].join(" ").toLowerCase().includes(q);
  });
}
function library() {
  syncFilterUI();
  syncViewDensityUI(true);
  const q = $("search").value.trim().toLowerCase();
  const list = filters().filter(t => {
    if (mediaFilter !== "all" && mediaFilter !== (still(t) ? "image" : "video")) return false;
    if (favOnly && !t.favorite) return false;
    if (lockOnly && !t.locked) return false;
    if (starFilters.size && !starFilters.has(Number(t.rating || 0))) return false;
    if (q && ![t.project,t.scene,t.shot,t.id,t.prompt].join(" ").toLowerCase().includes(q)) return false;
    return true;
  });
  const pendingJobs = activeQueueForLibrary(q);
  lastVisibleList = list.map(t => t.id);
  const key = JSON.stringify([
    picked,
    list.map(t => [t.id,t.project,t.scene,t.shot,t.locked,t.favorite,effectiveRating(t)]),
    pendingJobs.map(j => [j.id,j.status,j.stage,j.progress?.value,j.progress?.max,j.progress?.label])
  ]);
  $("total").textContent = list.length;
  if (key === libraryKey) {
    for (const j of pendingJobs) {
      const card = $("takes").querySelector(`.job-card[data-job-id="${j.id}"]`);
      if (card) {
        card.dataset.elapsed = String(j.elapsed || 0);
        card.dataset.fetched = String(stateFetchedAt);
      }
    }
    updateJobTimers();
    syncSelectionUI();
    syncViewerNav();
    return;
  }
  libraryKey = key;
  const box = $("takes");
  box.replaceChildren();
  if (!list.length && !pendingJobs.length) {
    const filtered = mediaFilter !== "all" || favOnly || lockOnly || starFilters.size > 0 || !!q || hierarchySelects().some(s => s.value);
    box.append(make("div", data.takes.length || filtered ? "没有匹配的作品" : "暂无作品，生成或导入后将显示在这里", "blank"));
    return;
  }
  let queueOrder = 0;
  for (const j of pendingJobs) {
    const running = j.status === "running";
    if (!running) queueOrder++;
    const card = make("div", null, "job-card " + (running ? "is-running" : "is-queued"));
    card.dataset.jobId = j.id;
    card.dataset.status = j.status;
    card.dataset.elapsed = String(j.elapsed || 0);
    card.dataset.fetched = String(stateFetchedAt);
    const name = jobDisplayName(j);
    const titleText = [name, modeNames[j.mode]].filter(Boolean).join(" · ");
    const subText = [engineName[j.engine], j.preset, short(j.id)].filter(Boolean).join(" · ");
    card.title = `${titleText} · ${labels[j.status] || j.status}`;
    const openBtn = button("", () => chooseJob(j.id, preview), null, "job-open");
    openBtn.setAttribute("aria-label", `预览任务 ${titleText}`);
    const preview = make("div", null, "job-preview");
    const top = make("div", null, "job-top");
    const state = make("span", running ? "生成中" : `排队 #${queueOrder}`, "job-state");
    top.append(state);
    if (running) top.append(make("span", formatClock(j.elapsed), "job-time"));
    const center = make("div", null, "job-center");
    const p = j.progress;
    const pct = p && p.max ? Math.min(100, Math.round(100 * p.value / p.max)) : null;
    if (pct != null) {
      center.append(make("span", pct + "%", "job-pct"), make("span", `${p.label || "生成进度"} · ${p.value}/${p.max}`, "job-stage"));
    } else {
      center.append(make("span", running ? (j.stage || "准备执行") : (j.stage || "排队中"), "job-stage"));
    }
    const bar = make("div", null, "job-bar" + (running && pct == null ? " is-indeterminate" : ""));
    const fill = make("span", null, "job-bar-fill");
    if (pct != null) fill.style.width = pct + "%";
    bar.append(fill);
    preview.append(top, center, bar);
    const hover = make("div", null, "job-hover");
    const cancelBtn = make("button", "取消任务", "job-cancel");
    cancelBtn.type = "button";
    cancelBtn.onclick = e => {
      e.stopPropagation();
      run(() => act("cancel", {id: j.id}, running ? "已请求取消生成" : "已取消排队任务"));
    };
    hover.append(cancelBtn);
    preview.append(hover);
    const foot = make("div", null, "clip-foot");
    foot.append(make("small", subText));
    card.append(openBtn, preview, make("strong", titleText));
    const meta = getJobMeta(j.id) || {};
    const jp = String(j.prompt || meta.prompt || "").trim();
    const jDetails = make("div", null, "clip-details");
    const jInner = make("div", null, "clip-details-inner");
    const jPWrap = make("div", null, "clip-prompt-wrap");
    jPWrap.append(make("p", jp || "无提示词记录", "clip-prompt" + (jp ? "" : " is-empty")));
    const jSpecs = make("div", null, "clip-specs");
    const jW = j.width || meta.width, jH = j.height || meta.height;
    const jSpecItems = [
      modeNames[j.mode] || jobDisplayName(j),
      jW && jH ? `${jW}×${jH}` : "",
      j.preset || "",
      j.seed != null ? "Seed " + j.seed : ""
    ].filter(Boolean);
    for (const s of jSpecItems) jSpecs.append(make("span", s, "clip-spec"));
    jInner.append(jPWrap, jSpecs);
    jDetails.append(jInner);
    card.append(jDetails);
    if (jp) {
      const cpBtn = make("button", null, "clip-copy-prompt");
      cpBtn.type = "button";
      cpBtn.setAttribute("aria-label", "复制提示词");
      cpBtn.append(icon("copy"), make("span", "复制提示词", "clip-copy-text"));
      cpBtn.onclick = e => {
        e.stopPropagation();
        run(async () => {
          await copyText(jp);
          cpBtn.replaceChildren(icon("check"), make("span", "已复制", "clip-copy-text"));
          cpBtn.classList.add("copied");
          notice("已复制提示词");
          setTimeout(() => {
            if (cpBtn.isConnected) {
              cpBtn.replaceChildren(icon("copy"), make("span", "复制提示词", "clip-copy-text"));
              cpBtn.classList.remove("copied");
            }
          }, 1500);
        });
      };
      foot.append(cpBtn);
    }
    card.append(foot);
    box.append(card);
  }
  for (const t of list) {
    const path = [t.project,t.scene,t.shot].join(" / ");
    const card = make("div", null, "clip" + (selectedIds.has(t.id) ? " is-selected" : ""));
    card.dataset.takeId = t.id;
    card.dataset.active = String(t.id === picked);
    const effRating = effectiveRating(t);
    card.title = [path, short(t.id), still(t) ? size(t) : time(t.duration), t.locked && "已锁定", t.favorite && "已收藏", effRating && (effRating === 6 ? "6 星 · 殿堂" : effRating + " 星")].filter(Boolean).join(" · ");
    const openBtn = make("button", "", "clip-open");
    openBtn.type = "button";
    openBtn.setAttribute("aria-pressed", String(t.id === picked));
    openBtn.setAttribute("aria-label", `预览 ${path}`);
    const thumb = make("img");
    thumb.src = "/media/" + t.id + "/thumb";
    thumb.alt = "";
    thumb.loading = "lazy";
    openBtn.onclick = e => {
      if (selectMode || selectedIds.size > 0 || e.ctrlKey || e.metaKey || e.shiftKey) {
        toggleSelectId(t.id, e.shiftKey);
      } else {
        choose(t.id, undefined, thumb);
      }
    };
    const checkBtn = make("button", "", "clip-check");
    checkBtn.type = "button";
    checkBtn.setAttribute("aria-pressed", String(selectedIds.has(t.id)));
    checkBtn.setAttribute("aria-label", `选择 ${path}`);
    checkBtn.append(icon("check"));
    checkBtn.onclick = e => {
      e.stopPropagation();
      toggleSelectId(t.id, e.shiftKey);
    };
    const foot = make("div", null, "clip-foot");
    foot.append(make("small", [still(t)?"图片":"视频", short(t.id), t.locked && "锁定"].filter(Boolean).join(" · ")));
    if (effRating > 0 || t.favorite) {
      const badges = make("span", null, "clip-badges");
      if (effRating > 0) {
        const star = make("span", null, "clip-badge clip-badge-star" + (effRating === 6 ? " is-six" : ""));
        star.setAttribute("aria-label", effRating + " 星");
        star.append(icon("star"), document.createTextNode(String(effRating)));
        badges.append(star);
      }
      if (t.favorite) {
        const fav = make("span", null, "clip-badge clip-badge-heart");
        fav.setAttribute("aria-label", "已收藏");
        fav.append(icon("heart"));
        badges.append(fav);
      }
      foot.append(badges);
    }
    card.append(openBtn, checkBtn, thumb, make("strong", path));
    const pText = String(t.prompt || t.request?.prompt || "").trim();
    const details = make("div", null, "clip-details");
    const inner = make("div", null, "clip-details-inner");
    const pWrap = make("div", null, "clip-prompt-wrap");
    pWrap.append(make("p", pText || "无提示词记录", "clip-prompt" + (pText ? "" : " is-empty")));
    const specs = make("div", null, "clip-specs");
    const specItems = [
      t.request?.mode ? (modeNames[t.request.mode] || t.request.mode) : (still(t) ? "图片" : "视频"),
      t.width && t.height ? `${t.width}×${t.height}` : "",
      !still(t) && t.duration ? Number(t.duration).toFixed(1) + "s" : "",
      t.request?.preset || "",
      t.seed != null ? "Seed " + t.seed : ""
    ].filter(Boolean);
    for (const s of specItems) specs.append(make("span", s, "clip-spec"));
    inner.append(pWrap, specs);
    details.append(inner);
    card.append(details);
    if (pText) {
      const cpBtn = make("button", null, "clip-copy-prompt");
      cpBtn.type = "button";
      cpBtn.setAttribute("aria-label", "复制提示词");
      cpBtn.append(icon("copy"), make("span", "复制提示词", "clip-copy-text"));
      cpBtn.onclick = e => {
        e.stopPropagation();
        run(async () => {
          await copyText(pText);
          cpBtn.replaceChildren(icon("check"), make("span", "已复制", "clip-copy-text"));
          cpBtn.classList.add("copied");
          notice("已复制提示词");
          setTimeout(() => {
            if (cpBtn.isConnected) {
              cpBtn.replaceChildren(icon("copy"), make("span", "复制提示词", "clip-copy-text"));
              cpBtn.classList.remove("copied");
            }
          }, 1500);
        });
      };
      foot.append(cpBtn);
    }
    card.append(foot);
    box.append(card);
  }
  updateJobTimers();
  syncSelectionUI();
  syncViewerNav();
}
let viewerOpen = false, pickedJobId = null, reelKey = "";
const activeJob = () => pickedJobId ? data.jobs.find(j => j.id === pickedJobId) : null;
function stepList() {
  if (lastVisibleList.length && picked && lastVisibleList.includes(picked)) return lastVisibleList;
  const hiddenSet = hiddenProjectsSet();
  return data.takes.filter(t => !hiddenSet.has(t.project)).map(t => t.id);
}
function syncViewerNav() {
  const nav = $("viewerNav");
  if (!nav) return;
  if (!viewerOpen || pickedJobId) { nav.hidden = true; return; }
  const ids = stepList();
  const idx = picked ? ids.indexOf(picked) : -1;
  nav.hidden = idx < 0 || ids.length <= 1;
  if (nav.hidden) return;
  $("takePos").textContent = `${idx + 1} / ${ids.length}`;
  $("prevTake").disabled = idx <= 0;
  $("nextTake").disabled = idx >= ids.length - 1;
}
function drawReel() {
  const rail = $("viewerReel");
  if (!rail || !viewerOpen) return;
  const ids = stepList();
  const byId = new Map(data.takes.map(t => [t.id, t]));
  const items = ids.map(id => byId.get(id)).filter(Boolean);
  const hiddenSet = hiddenProjectsSet();
  const active = data.jobs.filter(j => isActive(j) && !hiddenSet.has(j.project || getJobMeta(j.id)?.project || "")).sort((a, b) => (a.status === "running" ? 0 : 1) - (b.status === "running" ? 0 : 1) || (a.created || 0) - (b.created || 0));
  const key = JSON.stringify([
    items.map(t => [t.id, t.rating, t.favorite]),
    active.map(j => [j.id, j.status, j.progress?.value, j.progress?.max])
  ]);
  if (key !== reelKey) {
    reelKey = key;
    rail.replaceChildren();
    let qIdx = 0;
    for (const j of active) {
      const running = j.status === "running";
      if (!running) qIdx++;
      const p = j.progress;
      const pct = p && p.max ? Math.min(100, Math.round(100 * p.value / p.max)) + "%" : null;
      const tile = button(running ? (pct || "生成") : `#${qIdx}`, () => chooseJob(j.id), null, "reel-job " + (running ? "is-running" : "is-queued"));
      tile.dataset.jobId = j.id;
      tile.title = `${jobDisplayName(j)} · ${labels[j.status] || j.status}`;
      rail.append(tile);
    }
    for (const t of items) {
      const b = make("button", "", "reel-item");
      b.type = "button";
      b.dataset.takeId = t.id;
      b.setAttribute("role", "option");
      const path = [t.project, t.scene, t.shot].join(" / ");
      b.title = path + " · " + short(t.id);
      b.setAttribute("aria-label", `预览 ${path}`);
      const img = make("img");
      img.src = "/media/" + t.id + "/thumb";
      img.alt = "";
      img.loading = "lazy";
      b.append(img);
      b.onclick = () => choose(t.id);
      rail.append(b);
    }
  }
  for (const el of rail.querySelectorAll(".reel-job")) {
    const activeJobTile = el.dataset.jobId === pickedJobId;
    el.classList.toggle("is-active", activeJobTile);
    el.setAttribute("aria-selected", String(activeJobTile));
    if (activeJobTile) el.scrollIntoView({ block: "nearest", inline: "center" });
  }
  for (const el of rail.querySelectorAll(".reel-item")) {
    const activeItem = !pickedJobId && el.dataset.takeId === picked;
    el.classList.toggle("is-active", activeItem);
    el.setAttribute("aria-selected", String(activeItem));
    if (activeItem) el.scrollIntoView({ block: "nearest", inline: "center" });
  }
}
function stepTake(delta) {
  if (pickedJobId) return;
  const ids = stepList();
  const idx = picked ? ids.indexOf(picked) : -1;
  const next = ids[idx + delta];
  if (next) choose(next);
}
let expandCleanupTimer = 0, closeCleanupTimer = 0, viewerClosing = false;
function resetViewerMotion() {
  clearTimeout(expandCleanupTimer);
  clearTimeout(closeCleanupTimer);
  viewerClosing = false;
  const backdrop = $("viewerBackdrop"), stage = $("stage");
  if (stage) { stage.style.transition = ""; stage.style.transform = ""; stage.style.opacity = ""; }
  if (backdrop) backdrop.classList.remove("is-pre-expand", "is-expanding", "is-entering", "is-closing");
}
function runSharedExpand(sourceRect) {
  const backdrop = $("viewerBackdrop"), stage = $("stage");
  if (!backdrop || !stage) return;
  resetViewerMotion();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (!sourceRect || !sourceRect.width || !sourceRect.height) {
    backdrop.classList.add("is-entering");
    return;
  }
  const targetRect = stage.getBoundingClientRect();
  if (!targetRect.width || !targetRect.height) return;
  const sx = Math.max(0.08, Math.min(1, sourceRect.width / targetRect.width));
  const sy = Math.max(0.08, Math.min(1, sourceRect.height / targetRect.height));
  const dx = (sourceRect.left + sourceRect.width / 2) - (targetRect.left + targetRect.width / 2);
  const dy = (sourceRect.top + sourceRect.height / 2) - (targetRect.top + targetRect.height / 2);
  backdrop.classList.add("is-pre-expand");
  stage.style.transition = "none";
  stage.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
  void stage.offsetWidth;
  requestAnimationFrame(() => {
    backdrop.classList.remove("is-pre-expand");
    backdrop.classList.add("is-expanding");
    stage.style.transition = "transform 300ms cubic-bezier(0.22, 1, 0.36, 1)";
    stage.style.transform = "translate3d(0, 0, 0) scale(1, 1)";
  });
  expandCleanupTimer = setTimeout(() => {
    stage.style.transition = "";
    stage.style.transform = "";
    backdrop.classList.remove("is-expanding");
  }, 520);
}
function findActiveCardMedia() {
  if (picked) return $("takes").querySelector(`.clip[data-take-id="${picked}"] img`);
  if (pickedJobId) return $("takes").querySelector(`.job-card[data-job-id="${pickedJobId}"] .job-preview`);
  return null;
}
let autoplaySerial = 0, pendingAutoplay = false;
function scheduleAutoplay(video, expectedSrc) {
  const token = ++autoplaySerial;
  const start = () => {
    if (token !== autoplaySerial || !viewerOpen || viewerClosing || pickedJobId) return;
    if (video.getAttribute("src") !== expectedSrc) return;
    const p = video.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  };
  if (video.readyState >= 2) start();
  else video.addEventListener("canplay", start, { once: true });
}
let returnBreathTimer = 0;
function clearReturnBreath() {
  clearTimeout(returnBreathTimer);
  for (const el of $("takes")?.querySelectorAll(".is-return-breath") || []) {
    el.classList.remove("is-return-breath");
  }
}
function triggerReturnBreath(takeId, jobId) {
  clearReturnBreath();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const card = takeId
    ? $("takes")?.querySelector(`.clip[data-take-id="${takeId}"]`)
    : jobId
      ? $("takes")?.querySelector(`.job-card[data-job-id="${jobId}"]`)
      : null;
  if (!card) return;
  void card.offsetWidth;
  card.classList.add("is-return-breath");
  const cleanup = () => {
    card.classList.remove("is-return-breath");
    clearTimeout(returnBreathTimer);
  };
  card.addEventListener("animationend", cleanup, { once: true });
  returnBreathTimer = setTimeout(cleanup, 1800);
}
function finishCloseViewer(returnTakeId = null, returnJobId = null) {
  autoplaySerial++;
  pendingAutoplay = false;
  resetViewerMotion();
  viewerOpen = false;
  picked = undefined;
  pickedJobId = null;
  mid = undefined;
  compareId = "";
  releasePlayers();
  if ($("jobStage")) { $("jobStage").hidden = true; $("jobStage").replaceChildren(); }
  if ($("sideFooterDock")) { $("sideFooterDock").hidden = true; $("sideFooterDock").replaceChildren(); }
  if ($("viewerBackdrop")) $("viewerBackdrop").hidden = true;
  syncViewerNav();
  library();
  if (returnTakeId || returnJobId) triggerReturnBreath(returnTakeId, returnJobId);
}
function closeViewer(immediate = false) {
  if (!viewerOpen || viewerClosing) return;
  const returnTakeId = picked || null;
  const returnJobId = pickedJobId || null;
  autoplaySerial++;
  pendingAutoplay = false;
  for (const id of ["source", "result"]) {
    const v = $(id);
    if (v && !v.paused) v.pause();
  }
  stopPreviewAudio();
  const backdrop = $("viewerBackdrop"), stage = $("stage");
  if (immediate || !backdrop || !stage || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    finishCloseViewer(returnTakeId, returnJobId);
    return;
  }
  resetViewerMotion();
  const destEl = findActiveCardMedia();
  // Remove static active outline before overlay clears so the card never hard-flashes before breathing in.
  for (const activeCard of $("takes")?.querySelectorAll('[data-active="true"]') || []) {
    activeCard.dataset.active = "false";
  }
  const destRect = destEl?.getBoundingClientRect ? destEl.getBoundingClientRect() : null;
  const stageRect = stage.getBoundingClientRect();
  viewerClosing = true;
  backdrop.classList.add("is-closing");
  if (destRect && destRect.width > 8 && destRect.height > 8 && stageRect.width > 0 && stageRect.height > 0) {
    const sx = Math.max(0.08, Math.min(1, destRect.width / stageRect.width));
    const sy = Math.max(0.08, Math.min(1, destRect.height / stageRect.height));
    const dx = (destRect.left + destRect.width / 2) - (stageRect.left + stageRect.width / 2);
    const dy = (destRect.top + destRect.height / 2) - (stageRect.top + stageRect.height / 2);
    stage.style.transition = "transform 260ms cubic-bezier(0.32, 0.72, 0, 1), opacity 140ms ease 120ms";
    void stage.offsetWidth;
    requestAnimationFrame(() => {
      stage.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
      stage.style.opacity = "0";
    });
    closeCleanupTimer = setTimeout(() => finishCloseViewer(returnTakeId, returnJobId), 270);
  } else {
    stage.style.transition = "transform 180ms cubic-bezier(0.32, 0.72, 0, 1), opacity 180ms ease";
    requestAnimationFrame(() => {
      stage.style.transform = "scale(0.96)";
      stage.style.opacity = "0";
    });
    closeCleanupTimer = setTimeout(() => finishCloseViewer(returnTakeId, returnJobId), 190);
  }
}
function chooseJob(id, sourceEl) {
  if (!id) return;
  clearReturnBreath();
  const wasOpen = viewerOpen && !viewerClosing;
  if (viewerClosing) resetViewerMotion();
  const sourceRect = !wasOpen && sourceEl?.getBoundingClientRect ? sourceEl.getBoundingClientRect() : null;
  picked = undefined;
  pickedJobId = id;
  mid = undefined;
  compareId = "";
  viewerOpen = true;
  if ($("viewerBackdrop")) $("viewerBackdrop").hidden = false;
  if (!wasOpen) {
    if (sourceEl && sourceEl.tagName === "IMG" && sourceEl.complete && sourceEl.naturalWidth > 0) {
      captureToStageHold(sourceEl);
    }
  }
  viewer();
  library();
  drawReel();
  if (!wasOpen) runSharedExpand(sourceRect);
}
function choose(id, masterId, sourceEl) {
  if (!id) return;
  clearReturnBreath();
  const wasOpen = viewerOpen && !viewerClosing;
  if (viewerClosing) resetViewerMotion();
  const sourceRect = !wasOpen && sourceEl?.getBoundingClientRect ? sourceEl.getBoundingClientRect() : null;
  if (!wasOpen || id !== picked) pendingAutoplay = true;
  compareId = "";
  pickedJobId = null;
  picked = id;
  mid = masterId;
  viewerOpen = true;
  if ($("viewerBackdrop")) $("viewerBackdrop").hidden = false;
  if (!wasOpen) {
    if (sourceEl && sourceEl.tagName === "IMG" && sourceEl.complete && sourceEl.naturalWidth > 0) {
      captureToStageHold(sourceEl);
    }
  }
  viewer();
  library();
  drawReel();
  if (!wasOpen) runSharedExpand(sourceRect);
}

// File names and paths are determined on the server, including the deletion plan.
const mediaKey = (id,mid) => mid ? {id,mid} : {id};
const recordKey = item => item.job_id ? {job_id:item.job_id} : mediaKey(item.id,item.mid);
function management(row, key, label, fileKey, hidden = false) {
  if (fileKey) row.append(button("查看本地文件",()=>act("reveal",fileKey)));
  const toggle = async () => {
    await act(hidden ? "restore" : "hide",key,hidden ? "已恢复记录" : "已移除记录，文件仍保留。可从已删除记录恢复。");
    if (panel === "hidden") await loadHidden();
  };
  const visibility = button(hidden ? "恢复记录" : "删除记录",toggle);
  visibility.title = hidden ? "恢复显示" : "仅隐藏记录，保留本地文件";
  row.append(visibility,button("彻底删除",()=>planDelete(key,label),null,"danger"));
}
let deletionPending = false;
async function planDelete(key,label) {
  if (deletionPending || working || $("purgeDialog").open) return;
  deletionPending = true;
  let plan;
  try { plan = await api("plan-delete",key); }
  finally { deletionPending = false; }
  if (!plan?.token || !plan.scope) throw new Error("未获取到完整的删除范围，请刷新后重试。");
  const dlg = $("purgeDialog"), summary = $("purgeSummary");
  const files = Array.isArray(plan.files) ? plan.files.length : plan.files;
  const readable = typeof plan.scope === "string" ? plan.scope : JSON.stringify(plan.scope,null,2);
  summary.replaceChildren(make("p",label),make("pre",readable),
    make("p",files + " 个文件 · " + Number(plan.bytes).toLocaleString("zh-CN") + " 字节"));
  if (plan.locked) summary.append(make("p","包含已锁定作品。","warn"));
  summary.append(make("p","将永久删除本地文件且不可恢复；如需保留文件请点「删除记录」。","warn"));
  const destroy = $("destroy"), keep = $("keep");
  destroy.disabled = keep.disabled = false;
  dlg.oncancel = e => { if (destroy.disabled) e.preventDefault(); };
  keep.onclick = () => dlg.close();
  destroy.onclick = async () => {
    if (working || destroy.disabled) return;
    destroy.disabled = keep.disabled = true;
    const currentJob = key.job_id && data.jobs.find(j => j.id === key.job_id);
    if (picked && files && (picked === (key.id || currentJob?.take_id) || (key.job_id && !currentJob))) releasePlayers();
    working = true;
    requestId++;
    clearTimeout(timer);
    try {
      await api("purge",{token:plan.token});
      dlg.close();
      notice("已按确认范围彻底删除");
    } catch (err) {
      dlg.close();
      notice(err.message,true);
    } finally {
      working = false;
      if (panel === "queue") $("close").focus();
      if (panel === "hidden") await run(loadHidden);
      await poll();
    }
  };
  dlg.onclose = () => { destroy.onclick = null; summary.replaceChildren(); };
  dlg.showModal();
  keep.focus();
}
let hiddenItems = [], hiddenSerial = 0;
async function loadHidden() {
  const serial = ++hiddenSerial;
  const result = await api("hidden");
  if (serial !== hiddenSerial || panel !== "hidden") return;
  hiddenItems = result.items;
  drawPanel();
}
let previewAudio = null, previewAudioRaf = 0;
function stopPreviewAudio() {
  if (previewAudioRaf) { cancelAnimationFrame(previewAudioRaf); previewAudioRaf = 0; }
  if (!previewAudio) return;
  try {
    previewAudio.pause();
    previewAudio.removeAttribute("src");
    previewAudio.load();
  } catch {}
  previewAudio = null;
}
const ratingGrades = ["未评分", "备选", "可用", "良好", "精选", "珍藏", "殿堂"];
const CONFETTI_COLORS = ["#ff5e9c", "#ffd84d", "#53f3c3", "#56c4ff", "#b37bff", "#ff8c42", "#fff07c", "#ff6bd6"];
let pendingRatingFx = null, openRatingMenu = null;
function closeOpenRatingMenu() {
  if (!openRatingMenu) return;
  if (openRatingMenu.cancelPending) openRatingMenu.cancelPending();
  openRatingMenu.pop.hidden = true;
  openRatingMenu.trigger.setAttribute("aria-expanded", "false");
  openRatingMenu = null;
}
function spawnRatingBurst(anchorEl, rating) {
  if (!anchorEl || rating <= 1 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const rect = anchorEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const layer = make("div", null, "rating-burst-layer" + (rating === 6 ? " is-six-festival" : ""));
  layer.dataset.tier = String(rating);
  layer.setAttribute("aria-hidden", "true");
  document.body.append(layer);

  // Tier 2: gentle 3 soft warm dust motes drifting up
  if (rating === 2) {
    for (let i = 0; i < 3; i++) {
      const mote = make("span", null, "rating-spark is-soft");
      mote.style.left = (cx + (i - 1) * 14) + "px";
      mote.style.top = cy + "px";
      layer.append(mote);
      mote.animate(
        [
          { transform: "translate(-50%, -50%) scale(0.3)", opacity: 0.9 },
          { transform: `translate(calc(-50% + ${(i - 1) * 8}px), calc(-50% - ${18 + i * 4}px)) scale(0.85)`, opacity: 0.85, offset: 0.55 },
          { transform: `translate(calc(-50% + ${(i - 1) * 12}px), calc(-50% - ${28 + i * 5}px)) scale(0.1)`, opacity: 0 }
        ],
        { duration: 380 + i * 45, delay: i * 35, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" }
      );
    }
    setTimeout(() => layer.remove(), 560);
    return;
  }

  // Tier 3: 6 amber sparks fanning gently
  if (rating === 3) {
    for (let i = 0; i < 6; i++) {
      const spark = make("span", null, "rating-spark" + (i % 2 === 0 ? " is-star" : ""));
      spark.style.left = cx + "px";
      spark.style.top = cy + "px";
      layer.append(spark);
      const angle = (Math.PI * 2 * i) / 6 + (Math.random() - 0.5) * 0.25;
      const dist = 22 + Math.random() * 12;
      const tx = Math.cos(angle) * dist, ty = Math.sin(angle) * dist - 4;
      spark.animate(
        [
          { transform: "translate(-50%, -50%) scale(0.2)", opacity: 1 },
          { transform: `translate(calc(-50% + ${(tx * 0.72).toFixed(1)}px), calc(-50% + ${(ty * 0.72).toFixed(1)}px)) scale(0.88)`, opacity: 0.95, offset: 0.55 },
          { transform: `translate(calc(-50% + ${tx.toFixed(1)}px), calc(-50% + ${ty.toFixed(1)}px)) scale(0.1)`, opacity: 0 }
        ],
        { duration: 440 + Math.round(Math.random() * 110), delay: i * 16, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" }
      );
    }
    setTimeout(() => layer.remove(), 660);
    return;
  }

  // Tier 4: 1 golden ring + 10 bright gold star/dot sparks
  if (rating === 4) {
    const ring = make("span", null, "rating-burst-ring");
    ring.style.left = cx + "px";
    ring.style.top = cy + "px";
    layer.append(ring);
    ring.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.45)", opacity: 0.78 },
        { transform: "translate(-50%, -50%) scale(1.6)", opacity: 0 }
      ],
      { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" }
    );
    for (let i = 0; i < 10; i++) {
      const spark = make("span", null, "rating-spark" + (i % 2 === 0 ? " is-star" : ""));
      spark.style.left = cx + "px";
      spark.style.top = cy + "px";
      layer.append(spark);
      const angle = (Math.PI * 2 * i) / 10 + (Math.random() - 0.5) * 0.3;
      const dist = 30 + Math.random() * 18;
      const tx = Math.cos(angle) * dist, ty = Math.sin(angle) * dist - 6;
      const rot = (Math.random() - 0.5) * 140;
      spark.animate(
        [
          { transform: "translate(-50%, -50%) scale(0.2) rotate(0deg)", opacity: 1 },
          { transform: `translate(calc(-50% + ${(tx * 0.7).toFixed(1)}px), calc(-50% + ${(ty * 0.7).toFixed(1)}px)) scale(1.0) rotate(${(rot * 0.6).toFixed(0)}deg)`, opacity: 1, offset: 0.55 },
          { transform: `translate(calc(-50% + ${tx.toFixed(1)}px), calc(-50% + ${ty.toFixed(1)}px)) scale(0.1) rotate(${rot.toFixed(0)}deg)`, opacity: 0 }
        ],
        { duration: 520 + Math.round(Math.random() * 150), delay: i * 14, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" }
      );
    }
    setTimeout(() => layer.remove(), 780);
    return;
  }

  // Tier 5: double golden shockwave rings + 18 radiant stars & glowing embers with gravity arc
  if (rating === 5) {
    for (let r = 0; r < 2; r++) {
      const ring = make("span", null, "rating-burst-ring is-five");
      ring.style.left = cx + "px";
      ring.style.top = cy + "px";
      layer.append(ring);
      ring.animate(
        [
          { transform: "translate(-50%, -50%) scale(0.4)", opacity: r === 0 ? 0.9 : 0.6 },
          { transform: `translate(-50%, -50%) scale(${r === 0 ? 2.15 : 1.7})`, opacity: 0 }
        ],
        { duration: 640 + r * 120, delay: r * 85, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" }
      );
    }
    for (let i = 0; i < 18; i++) {
      const isStar = i % 3 !== 2;
      const spark = make("span", null, "rating-spark is-gold-five" + (isStar ? " is-star" : ""));
      spark.style.left = cx + "px";
      spark.style.top = cy + "px";
      layer.append(spark);
      const angle = (Math.PI * 2 * i) / 18 + (Math.random() - 0.5) * 0.28;
      const dist = 42 + Math.random() * 34;
      const tx = Math.cos(angle) * dist;
      const tyMid = Math.sin(angle) * dist - 14;
      const tyEnd = tyMid + 20 + Math.random() * 14;
      const rot = (Math.random() - 0.5) * 240;
      const scale = isStar ? 1.25 : 0.95;
      spark.animate(
        [
          { transform: "translate(-50%, -50%) scale(0.2) rotate(0deg)", opacity: 1 },
          { transform: `translate(calc(-50% + ${(tx * 0.78).toFixed(1)}px), calc(-50% + ${tyMid.toFixed(1)}px)) scale(${scale}) rotate(${(rot * 0.6).toFixed(0)}deg)`, opacity: 1, offset: 0.52 },
          { transform: `translate(calc(-50% + ${(tx * 1.08).toFixed(1)}px), calc(-50% + ${tyEnd.toFixed(1)}px)) scale(0.1) rotate(${rot.toFixed(0)}deg)`, opacity: 0 }
        ],
        { duration: 640 + Math.round(Math.random() * 220), delay: i * 11, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)", fill: "forwards" }
      );
    }
    setTimeout(() => layer.remove(), 1040);
    return;
  }

  // Tier 6 (Prismatic Double-Click 5-Star): 3 rainbow shockwaves + 14 holographic stars + 44 tumbling confetti ribbons!
  const ringColors = ["#53f3c3", "#ff5e9c", "#ffd84d"];
  for (let r = 0; r < 3; r++) {
    const ring = make("span", null, "rating-burst-ring is-six");
    ring.style.left = cx + "px";
    ring.style.top = cy + "px";
    ring.style.borderColor = ringColors[r];
    ring.style.boxShadow = `0 0 24px ${ringColors[r]}`;
    layer.append(ring);
    ring.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.35)", opacity: 0.95 },
        { transform: `translate(-50%, -50%) scale(${2.7 - r * 0.35})`, opacity: 0 }
      ],
      { duration: 760 + r * 110, delay: r * 70, easing: "cubic-bezier(0.18, 0.95, 0.32, 1)", fill: "forwards" }
    );
  }
  for (let i = 0; i < 14; i++) {
    const spark = make("span", null, "rating-spark is-star is-prismatic-spark");
    const col = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    spark.style.left = cx + "px";
    spark.style.top = cy + "px";
    spark.style.background = col;
    spark.style.boxShadow = `0 0 12px ${col}`;
    layer.append(spark);
    const angle = (Math.PI * 2 * i) / 14 + (Math.random() - 0.5) * 0.25;
    const dist = 56 + Math.random() * 54;
    const tx = Math.cos(angle) * dist;
    const tyMid = Math.sin(angle) * dist - 24;
    const tyEnd = tyMid + 34 + Math.random() * 20;
    const rot = (Math.random() - 0.5) * 340;
    spark.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.25) rotate(0deg)", opacity: 1 },
        { transform: `translate(calc(-50% + ${(tx * 0.8).toFixed(1)}px), calc(-50% + ${tyMid.toFixed(1)}px)) scale(1.45) rotate(${(rot * 0.55).toFixed(0)}deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(calc(-50% + ${(tx * 1.12).toFixed(1)}px), calc(-50% + ${tyEnd.toFixed(1)}px)) scale(0.12) rotate(${rot.toFixed(0)}deg)`, opacity: 0 }
      ],
      { duration: 840 + Math.round(Math.random() * 260), delay: i * 12, easing: "cubic-bezier(0.18, 0.92, 0.3, 1)", fill: "forwards" }
    );
  }
  for (let i = 0; i < 44; i++) {
    const piece = make("span", null, "rating-confetti" + (i % 5 === 0 ? " is-round" : ""));
    const col = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    piece.style.left = cx + "px";
    piece.style.top = cy + "px";
    piece.style.background = col;
    if (i % 5 !== 0) {
      piece.style.width = (5 + Math.round(Math.random() * 5)) + "px";
      piece.style.height = (9 + Math.round(Math.random() * 6)) + "px";
    }
    layer.append(piece);
    // Launch upward fountain + wide radial festival spread
    const spread = (Math.random() - 0.5) * 280;
    const apexY = -(70 + Math.random() * 145);
    const fallX = spread * (1.2 + Math.random() * 0.35);
    const fallY = 85 + Math.random() * 175;
    const rX = (Math.random() > 0.5 ? 1 : -1) * (360 + Math.round(Math.random() * 540));
    const rZ = (Math.random() - 0.5) * 520;
    piece.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.3) rotateZ(0deg) rotateX(0deg)", opacity: 1 },
        { transform: `translate(calc(-50% + ${spread.toFixed(1)}px), calc(-50% + ${apexY.toFixed(1)}px)) scale(1.08) rotateZ(${(rZ * 0.45).toFixed(0)}deg) rotateX(${(rX * 0.45).toFixed(0)}deg)`, opacity: 1, offset: 0.38 },
        { transform: `translate(calc(-50% + ${fallX.toFixed(1)}px), calc(-50% + ${fallY.toFixed(1)}px)) scale(0.75) rotateZ(${rZ.toFixed(0)}deg) rotateX(${rX.toFixed(0)}deg)`, opacity: 0 }
      ],
      { duration: 1100 + Math.round(Math.random() * 550), delay: Math.round(Math.random() * 140), easing: "cubic-bezier(0.16, 0.88, 0.32, 1)", fill: "forwards" }
    );
  }
  setTimeout(() => layer.remove(), 1850);
}
function buildRatingControl(t, set) {
  const wrap = make("div", null, "rating-wrap");
  let cur = effectiveRating(t);
  const trigger = make("button", null, "rating-trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-label", "作品评分");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  const paintTrigger = val => {
    trigger.dataset.tier = String(val);
    trigger.classList.toggle("is-rated", val > 0);
    trigger.classList.toggle("is-five", val === 5);
    trigger.classList.toggle("is-six", val === 6);
    trigger.replaceChildren(
      icon(val > 0 ? "star" : "star-off"),
      make("span", val > 0 ? String(val) : "未评分", "rating-num")
    );
    trigger.title = val === 6 ? "6 星 · 殿堂（炫彩）" : val > 0 ? `${val} 星 · ${ratingGrades[val]}` : "未评分，点击评分";
  };
  paintTrigger(cur);
  if (pendingRatingFx && pendingRatingFx.takeId === t.id && performance.now() - pendingRatingFx.at < 1600) {
    const fxVal = pendingRatingFx.rating;
    pendingRatingFx = null;
    if (fxVal > 0) {
      trigger.classList.add("is-celebrating", "fx-tier-" + fxVal);
      setTimeout(() => trigger.classList.remove("is-celebrating", "fx-tier-" + fxVal), 950);
    }
  }

  const pop = make("div", null, "rating-popover");
  pop.setAttribute("role", "menu");
  pop.setAttribute("aria-label", "选择作品星级");
  pop.hidden = true;

  const starsRow = make("div", null, "rating-stars");
  const starBtns = [];
  const caption = make("span", null, "rating-caption");
  const paintPreview = (val, hovered = 0) => {
    const isSixPreview = val === 6;
    pop.classList.toggle("is-six-pop", isSixPreview);
    for (let i = 1; i <= 5; i++) {
      const b = starBtns[i - 1];
      b.classList.toggle("is-lit", i <= Math.min(5, val));
      b.classList.toggle("is-prismatic", isSixPreview);
      b.classList.toggle("is-hover", hovered > 0 && i === hovered);
      b.dataset.litTier = i <= Math.min(5, val) ? String(val) : "0";
    }
    caption.classList.toggle("is-lit", val > 0);
    caption.classList.toggle("is-six", isSixPreview);
    const label = val === 6
      ? "6 · 殿堂"
      : val > 0
        ? `${val} · ${ratingGrades[val]}`
        : "未评分";
    caption.replaceChildren(
      icon(val > 0 ? "star" : "star-off"),
      make("span", label)
    );
  };

  let closing = false, fiveCommitTimer = 0, pendingFiveConfirm = false;
  const cancelPending = () => {
    if (fiveCommitTimer) { clearTimeout(fiveCommitTimer); fiveCommitTimer = 0; }
    pendingFiveConfirm = false;
    closing = false;
  };
  const playTriggerFx = val => {
    trigger.classList.remove("is-celebrating", "is-unrating", "fx-tier-1", "fx-tier-2", "fx-tier-3", "fx-tier-4", "fx-tier-5", "fx-tier-6");
    void trigger.offsetWidth;
    if (val > 0) {
      trigger.classList.add("is-celebrating", "fx-tier-" + val);
      setTimeout(() => trigger.classList.remove("is-celebrating", "fx-tier-" + val), 950);
    } else {
      trigger.classList.add("is-unrating");
      setTimeout(() => trigger.classList.remove("is-unrating"), 260);
    }
  };
  const persistRating = (nextVal, prevBackendRating) => {
    if (nextVal === 6) {
      addSixStar(t.id);
      if (prevBackendRating !== 5) set({ rating: 5 });
      else { viewer(); library(); }
    } else {
      const wasSix = sixStarSet().has(t.id);
      removeSixStar(t.id);
      if (nextVal !== prevBackendRating) set({ rating: nextVal });
      else if (wasSix) { viewer(); library(); }
    }
  };
  const commitRating = (nextVal, isDouble = false) => {
    const prevBackend = Number(t.rating || 0);
    // Double-click on 5th star -> upgrade to 6-star prismatic confetti celebration!
    if (nextVal === 5 && (pendingFiveConfirm || isDouble)) {
      cancelPending();
      closing = true;
      cur = 6;
      pendingRatingFx = { takeId: t.id, rating: 6, at: performance.now() };
      paintTrigger(6);
      paintPreview(6, 5);
      for (let i = 0; i < 5; i++) {
        starBtns[i].classList.remove("is-burst", "tier-1", "tier-2", "tier-3", "tier-4", "tier-5", "tier-6");
        void starBtns[i].offsetWidth;
        starBtns[i].style.setProperty("--burst-delay", (i * 28) + "ms");
        starBtns[i].classList.add("is-burst", "tier-6");
      }
      playTriggerFx(6);
      spawnRatingBurst(trigger, 6);
      notice("✦ 殿堂级六星！");
      setTimeout(() => {
        closeOpenRatingMenu();
        persistRating(6, prevBackend);
      }, 380);
      return;
    }

    if (closing) return;

    // Single click on 5th star: fire 5-star crown immediately and leave a 440ms window for double-click -> 6-star!
    if (nextVal === 5) {
      pendingFiveConfirm = true;
      pendingRatingFx = { takeId: t.id, rating: 5, at: performance.now() };
      paintTrigger(5);
      paintPreview(5, 5);
      for (let i = 0; i < 5; i++) {
        starBtns[i].classList.remove("is-burst", "tier-1", "tier-2", "tier-3", "tier-4", "tier-5", "tier-6");
        void starBtns[i].offsetWidth;
        starBtns[i].style.setProperty("--burst-delay", (i * 34) + "ms");
        starBtns[i].classList.add("is-burst", "tier-5");
      }
      playTriggerFx(5);
      spawnRatingBurst(trigger, 5);
      clearTimeout(fiveCommitTimer);
      fiveCommitTimer = setTimeout(() => {
        fiveCommitTimer = 0;
        pendingFiveConfirm = false;
        cur = 5;
        closeOpenRatingMenu();
        persistRating(5, prevBackend);
      }, 440);
      return;
    }

    cancelPending();
    closing = true;
    cur = nextVal;
    paintTrigger(nextVal);
    if (nextVal > 0) {
      pendingRatingFx = { takeId: t.id, rating: nextVal, at: performance.now() };
      const stepDelay = nextVal === 1 ? 0 : nextVal === 2 ? 42 : nextVal === 3 ? 38 : 34;
      for (let i = 0; i < nextVal; i++) {
        starBtns[i].style.setProperty("--burst-delay", (i * stepDelay) + "ms");
        starBtns[i].classList.add("is-burst", "tier-" + nextVal);
      }
      playTriggerFx(nextVal);
      spawnRatingBurst(trigger, nextVal);
      setTimeout(() => {
        closeOpenRatingMenu();
        persistRating(nextVal, prevBackend);
      }, nextVal === 1 ? 150 : 210);
    } else {
      pendingRatingFx = null;
      playTriggerFx(0);
      closeOpenRatingMenu();
      persistRating(0, prevBackend);
    }
  };

  for (let i = 1; i <= 5; i++) {
    const b = make("button", null, "rating-star-btn");
    b.type = "button";
    b.dataset.star = String(i);
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(cur === i || (cur === 6 && i === 5)));
    b.setAttribute("aria-label", `${i} 星 ${ratingGrades[i]}`);
    b.append(icon("star"), make("span", String(i), "r-star-num"));
    b.onmouseenter = () => { if (!closing && !pendingFiveConfirm) paintPreview(i, i); };
    b.onfocus = () => { if (!closing && !pendingFiveConfirm) paintPreview(i, i); };
    b.onclick = e => { e.stopPropagation(); commitRating(i, e.detail >= 2); };
    starBtns.push(b);
    starsRow.append(b);
  }
  starsRow.onmouseleave = () => { if (!closing && !pendingFiveConfirm) paintPreview(cur, 0); };

  const foot = make("div", null, "rating-foot");
  const clearBtn = make("button", null, "rating-clear" + (cur === 0 ? " is-active" : ""));
  clearBtn.type = "button";
  clearBtn.setAttribute("role", "menuitemradio");
  clearBtn.setAttribute("aria-checked", String(cur === 0));
  clearBtn.append(icon("star-off"), make("span", "未评分"));
  clearBtn.onmouseenter = () => { if (!closing && !pendingFiveConfirm) paintPreview(0, 0); };
  clearBtn.onclick = e => { e.stopPropagation(); commitRating(0); };
  foot.append(caption, clearBtn);

  pop.append(starsRow, foot);
  paintPreview(cur, 0);

  trigger.onclick = e => {
    e.stopPropagation();
    const willOpen = pop.hidden;
    closeOpenRatingMenu();
    if (willOpen) {
      paintPreview(cur, 0);
      pop.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      openRatingMenu = { wrap, trigger, pop, cancelPending };
    }
  };
  wrap.append(trigger, pop);
  return wrap;
}
let mediaSwapSerial = 0, holdFadeTimer = 0;
const adjacentPreloadCache = new Map();
function hideStageHold(immediate = false) {
  clearTimeout(holdFadeTimer);
  const hold = $("stageHold");
  if (!hold) return;
  if (immediate || hold.hidden) {
    hold.classList.remove("is-fading");
    hold.hidden = true;
    return;
  }
  hold.classList.add("is-fading");
  holdFadeTimer = setTimeout(() => {
    hold.classList.remove("is-fading");
    hold.hidden = true;
  }, 85);
}
function captureToStageHold(el) {
  clearTimeout(holdFadeTimer);
  const hold = $("stageHold");
  if (!hold || !el) return false;
  let w = 0, h = 0;
  if (el.tagName === "VIDEO") {
    if (el.readyState < 2 || !el.videoWidth || !el.videoHeight) return !hold.hidden;
    w = el.videoWidth; h = el.videoHeight;
  } else if (el.tagName === "IMG") {
    if (!el.complete || !el.naturalWidth || !el.naturalHeight) return !hold.hidden;
    w = el.naturalWidth; h = el.naturalHeight;
  } else {
    return false;
  }
  const maxDim = 1600;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  if (hold.width !== cw || hold.height !== ch) { hold.width = cw; hold.height = ch; }
  const ctx = hold.getContext("2d");
  if (!ctx) return false;
  try {
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(el, 0, 0, cw, ch);
  } catch { return false; }
  hold.classList.remove("is-fading");
  hold.hidden = false;
  return true;
}
function holdCurrentStageFrame(fallbackThumbUrl) {
  const hold = $("stageHold"), stillEl = $("still"), vidEl = $("source");
  if (!hold) return;
  if (!stillEl.hidden && captureToStageHold(stillEl)) return;
  if (!$("player").hidden && captureToStageHold(vidEl)) return;
  if (!hold.hidden) {
    // Already holding a valid frame from rapid switching; keep it!
    clearTimeout(holdFadeTimer);
    hold.classList.remove("is-fading");
    return;
  }
  if (fallbackThumbUrl) {
    const thumbDom = document.querySelector(`#takes img[src="${fallbackThumbUrl}"], #viewerReel img[src="${fallbackThumbUrl}"]`);
    if (thumbDom && captureToStageHold(thumbDom)) return;
  }
}
function preloadAdjacentTakes(currentId) {
  const ids = stepList();
  const idx = ids.indexOf(currentId);
  if (idx < 0) return;
  const targets = [ids[idx + 1], ids[idx - 1], ids[idx + 2]].filter(Boolean);
  for (const id of targets) {
    const item = data.takes.find(x => x.id === id);
    if (!item) continue;
    const url = "/media/" + id + (still(item) ? "/image" : "/thumb");
    if (adjacentPreloadCache.has(url)) continue;
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    if (typeof img.decode === "function") img.decode().catch(() => {});
    adjacentPreloadCache.set(url, img);
    if (adjacentPreloadCache.size > 16) {
      const oldest = adjacentPreloadCache.keys().next().value;
      adjacentPreloadCache.delete(oldest);
    }
  }
}
function stopVideoPlayers() {
  for (const id of ["source","result"]) {
    const video = $(id);
    if (video.getAttribute("src")) {
      video.pause();
      video.removeAttribute("src");
      video.removeAttribute("poster");
      video.load();
    }
  }
}
function releasePlayers() {
  mediaSwapSerial++;
  stopPreviewAudio();
  hideStageHold(true);
  actionKey = null;
  stopVideoPlayers();
  $("still").removeAttribute("src");
}
function renderJobViewer(j) {
  const backdrop = $("viewerBackdrop");
  if (backdrop) backdrop.hidden = false;
  releasePlayers();
  $("empty").hidden = true;
  $("player").hidden = true;
  $("still").hidden = true;
  $("actions").hidden = false;
  const running = j.status === "running";
  const queuedList = data.jobs.filter(x => x.status === "queued").sort((a, b) => (a.created || 0) - (b.created || 0));
  const qPos = running ? 0 : Math.max(1, queuedList.findIndex(x => x.id === j.id) + 1);
  const meta = getJobMeta(j.id) || {};
  const promptText = String(j.prompt || meta.prompt || "").trim();
  const jWidth = j.width || meta.width, jHeight = j.height || meta.height;
  const jProject = j.project || meta.project, jScene = j.scene || meta.scene, jShot = j.shot || meta.shot;
  const title = [jobDisplayName(j), modeNames[j.mode]].filter(Boolean).join(" · ");
  $("viewerTitle").textContent = running ? "正在生成" : "排队中";
  $("spec").textContent = [engineName[j.engine], j.preset, jWidth && jHeight ? dimLabel(jWidth, jHeight) : "", short(j.id)].filter(Boolean).join(" / ");
  syncViewerNav();

  const key = JSON.stringify(["job", j.id, j.status, j.stage, j.progress?.value, j.progress?.max, j.progress?.label, qPos, promptText]);
  const js = $("jobStage");
  if (js) {
    js.hidden = false;
    js.dataset.status = j.status;
    js.dataset.elapsed = String(j.elapsed || 0);
    js.dataset.fetched = String(stateFetchedAt);
  }
  if (key === actionKey) {
    updateJobTimers();
    drawReel();
    return;
  }
  actionKey = key;

  if (js) {
    js.replaceChildren();
    const wrap = make("div", null, "job-stage-card " + (running ? "is-running" : "is-queued"));
    wrap.append(make("span", running ? "生成中" : `排队 #${qPos}`, "job-state"));
    const p = j.progress;
    const pct = p && p.max ? Math.min(100, Math.round(100 * p.value / p.max)) : null;
    if (pct != null) {
      wrap.append(make("div", pct + "%", "job-stage-pct"));
      wrap.append(make("p", `${p.label || "生成进度"} · ${p.value} / ${p.max}`, "job-stage-sub"));
    } else {
      wrap.append(make("div", running ? (j.stage || "准备执行") : (j.stage || "等待执行"), "job-stage-title"));
    }
    const bar = make("div", null, "job-stage-bar" + (running && pct == null ? " is-indeterminate" : ""));
    const fill = make("span", null, "job-bar-fill");
    if (pct != null) fill.style.width = pct + "%";
    bar.append(fill);
    wrap.append(bar);
    if (running) wrap.append(make("span", "已耗时 " + formatClock(j.elapsed), "job-stage-time"));
    js.append(wrap);
  }

  const target = $("actions");
  target.replaceChildren();
  const topBody = make("div", null, "side-scroll");
  const promptSection = make("div", null, "side-section side-prompt");
  const pHead = make("div", null, "row side-head");
  pHead.append(make("span", promptText ? "创意描述" : title, "side-title"));
  if (promptText) {
    const headBtns = make("div", null, "side-head-btns");
    const savePBtn = button("存为常用", () => saveCurrentPrompt(promptText, image ? "image" : "video"), "bookmark", "copy-prompt");
    const copyBtn = button("复制提示词", async () => {
      await copyText(promptText);
      copyBtn.replaceChildren(icon("check"), document.createTextNode("已复制"));
      copyBtn.classList.add("copied");
      notice("已复制提示词");
      setTimeout(() => {
        if (copyBtn.isConnected) {
          copyBtn.replaceChildren(icon("copy"), document.createTextNode("复制提示词"));
          copyBtn.classList.remove("copied");
        }
      }, 1600);
    }, "copy", "copy-prompt");
    headBtns.append(savePBtn, copyBtn);
    pHead.append(headBtns);
  }
  promptSection.append(pHead);
  if (promptText) {
    const pBox = make("div", null, "prompt-box");
    pBox.append(make("p", promptText, "prompt-text"));
    promptSection.append(pBox);
  } else {
    promptSection.append(make("p", running ? `当前阶段：${j.stage || "生成中"}` : `当前排在第 ${qPos} 位，完成后将自动切换至画面预览`));
  }
  const metaLine = make("div", null, "side-meta");
  const chips = [
    title,
    engineName[j.engine],
    presetNames[j.preset]?.split(" · ")[0] || j.preset,
    jProject ? [jProject, jScene, jShot].filter(Boolean).join(" / ") : "",
    jWidth && jHeight ? dimLabel(jWidth, jHeight) : "",
    j.seed != null ? "Seed " + j.seed : ""
  ].filter(Boolean);
  for (const tag of chips) metaLine.append(make("span", tag, "meta-chip"));
  promptSection.append(metaLine);
  topBody.append(promptSection);

  const actions = make("div", null, "bar recordActions");
  actions.append(button("查看任务队列", () => openPanel("queue")));
  if (j.status === "queued" || (j.status === "running" && j.prompt_id)) {
    actions.append(button("取消任务", async () => {
      await act("cancel", { id: j.id }, "已请求取消任务");
      closeViewer();
    }, null, "danger"));
  }
  target.append(topBody);
  const footerDock = $("sideFooterDock");
  if (footerDock) {
    footerDock.hidden = false;
    footerDock.replaceChildren(actions);
  }
  updateJobTimers();
  drawReel();
}
function viewer() {
  const backdrop = $("viewerBackdrop");
  if (viewerOpen && pickedJobId) {
    const j = activeJob();
    if (j && isActive(j)) { renderJobViewer(j); return; }
  }
  if ($("jobStage")) { $("jobStage").hidden = true; $("jobStage").replaceChildren(); }
  const t = viewerOpen ? take() : null, m = master(t), peer = !m && t && data.takes.find(x=>x.id===compareId&&x.id!==picked&&!still(x));
  const image = still(t);
  const isSideBySide = !!(m || peer);
  // Capture the currently visible frame onto #stageHold synchronously BEFORE toggling #player/#still hidden state!
  if (t && !isSideBySide) {
    const nextUrl = "/media/" + t.id + (image ? "/image" : "/video");
    const changingMedia = image ? ($("still").getAttribute("src") !== nextUrl) : ($("source").getAttribute("src") !== nextUrl);
    if (changingMedia) holdCurrentStageFrame("/media/" + t.id + "/thumb");
  } else if (isSideBySide) {
    hideStageHold(true);
  }
  if (backdrop) backdrop.hidden = !viewerOpen || !t;
  $("empty").hidden = !!t;
  $("player").hidden = !t || image;
  $("still").hidden = !image;
  $("actions").hidden = !t;
  $("viewerTitle").textContent = !t ? "影像监看" : image ? "图片预览" : "样片监看";
  syncViewerNav();
  if (!t) {
    if (actionKey) releasePlayers();
    $("actions").replaceChildren();
    if ($("sideFooterDock")) { $("sideFooterDock").hidden = true; $("sideFooterDock").replaceChildren(); }
    $("spec").textContent = "";
    return;
  }
  const key = JSON.stringify([t.id,t.locked,t.favorite,effectiveRating(t),t.masters?.map(v => [v.id,v.status]),m?.id,peer?.id,data.takes.map(x=>x.id),data.ffmpeg,data.presets.relay]);
  if (key === actionKey) { drawReel(); return; }
  const base = "/media/" + t.id + "/";
  const a = $("source"), b = $("result"), stillEl = $("still");
  const first = base + "video", second = m ? base + m.id + "/video" : peer ? "/media/"+peer.id+"/video" : null;
  let srcChanged = false;
  if (image) {
    pendingAutoplay = false;
    autoplaySerial++;
    const imgUrl = base + "image";
    if (stillEl.getAttribute("src") !== imgUrl) {
      const token = ++mediaSwapSerial;
      stopPreviewAudio();
      stopVideoPlayers();
      stillEl.src = imgUrl;
      const reveal = () => {
        if (token !== mediaSwapSerial) return;
        requestAnimationFrame(() => { if (token === mediaSwapSerial) hideStageHold(true); });
      };
      const safety = setTimeout(reveal, 1200);
      const done = () => { clearTimeout(safety); reveal(); };
      if (typeof stillEl.decode === "function") stillEl.decode().then(done, done);
      else if (stillEl.complete) done();
      else { stillEl.addEventListener("load", done, { once: true }); stillEl.addEventListener("error", done, { once: true }); }
    }
  } else if (a.getAttribute("src") !== first) {
    const token = ++mediaSwapSerial;
    stopPreviewAudio();
    stillEl.removeAttribute("src");
    a.poster = base + "thumb";
    a.src = first;
    a.load();
    srcChanged = true;
    if (!isSideBySide) {
      let finished = false;
      const reveal = () => {
        if (finished || token !== mediaSwapSerial) return;
        finished = true;
        hideStageHold(true);
      };
      const safety = setTimeout(reveal, 800);
      const done = () => { clearTimeout(safety); reveal(); };
      const waitFrame = () => {
        if (finished || token !== mediaSwapSerial) return;
        if (a.readyState >= 2 && a.videoWidth > 0) {
          if (typeof a.requestVideoFrameCallback === "function") {
            a.requestVideoFrameCallback(() => {
              if (a.readyState >= 2 && a.videoWidth > 0) done();
              else a.addEventListener("loadeddata", () => requestAnimationFrame(done), { once: true });
            });
          } else {
            requestAnimationFrame(() => requestAnimationFrame(done));
          }
        } else {
          a.addEventListener("loadeddata", waitFrame, { once: true });
        }
      };
      waitFrame();
      a.addEventListener("error", done, { once: true });
    }
  }
  if (b.getAttribute("src") !== second) {
    a.pause();
    b.pause();
    if (second) b.src = second;
    else { b.removeAttribute("src"); b.load(); }
  }
  if (!image && (srcChanged || pendingAutoplay)) {
    pendingAutoplay = false;
    scheduleAutoplay(a, first);
  }
  preloadAdjacentTakes(t.id);
  $("other").hidden = !(m||peer);
  actionKey = key;
  $("originalTag").textContent = "样片 " + short(t.id) + " · " + size(t);
  $("masterTag").textContent = m ? "派生 " + short(m.id) + " · " + size(m) : peer ? "样片 "+short(peer.id)+" · "+size(peer) : "";
  $("spec").textContent = image ? size(t) + " / PNG" : [size(t),Number(t.fps).toFixed(2) + " FPS",time(t.duration),t.has_audio ? "含音轨" : "无音轨"].join("  /  ");
  const target = $("actions");
  target.replaceChildren();

  const topBody = make("div", null, "side-scroll");
  const set = fields => act("take", {id:t.id,fields});

  // 1. Prompt & metadata section (top of right inspector, matching reference)
  const promptText = (t.prompt || t.request?.prompt || "").trim();
  const promptSection = make("div", null, "side-section side-prompt");
  const pHead = make("div", null, "row side-head");
  pHead.append(make("span", promptText ? "创意描述" : [t.project, t.scene, t.shot].join(" / "), "side-title"));
  if (promptText) {
    const headBtns = make("div", null, "side-head-btns");
    const savePBtn = button("存为常用", () => saveCurrentPrompt(promptText, image ? "image" : "video"), "bookmark", "copy-prompt");
    const copyBtn = button("复制提示词", async () => {
      await copyText(promptText);
      copyBtn.replaceChildren(icon("check"), document.createTextNode("已复制"));
      copyBtn.classList.add("copied");
      notice("已复制提示词");
      setTimeout(() => {
        if (copyBtn.isConnected) {
          copyBtn.replaceChildren(icon("copy"), document.createTextNode("复制提示词"));
          copyBtn.classList.remove("copied");
        }
      }, 1600);
    }, "copy", "copy-prompt");
    headBtns.append(savePBtn, copyBtn);
    pHead.append(headBtns);
  }
  promptSection.append(pHead);
  if (promptText) {
    const pBox = make("div", null, "prompt-box");
    pBox.append(make("p", promptText, "prompt-text"));
    promptSection.append(pBox);
  }
  const metaLine = make("div", null, "side-meta");
  const metaTags = [
    [t.project, t.scene, t.shot].join(" / "),
    size(t),
    image ? "PNG" : time(t.duration),
    t.request?.preset ? (presetNames[t.request.preset]?.split(" · ")[0] || t.request.preset) : "",
    t.seed != null ? "Seed " + t.seed : ""
  ].filter(Boolean);
  for (const tag of metaTags) metaLine.append(make("span", tag, "meta-chip"));
  promptSection.append(metaLine);
  topBody.append(promptSection);

  // 2. Categorized inspector actions
  const ctrlSection = make("div", null, "side-section side-controls");

  // 2a. Mark, inspect & primary download
  const markGroup = make("div", null, "side-group");
  closeOpenRatingMenu();
  const markRow = make("div", null, "side-grid-3");
  const fav = button(t.favorite ? "已收藏" : "收藏", () => set({favorite:!t.favorite}), "heart");
  fav.setAttribute("aria-pressed",String(t.favorite));
  markRow.append(
    fav,
    buildRatingControl(t, set),
    button("参数",()=>openPanel("meta"),"info")
  );
  markGroup.append(markRow);
  if (image) {
    const download = link("下载图片",base+"image","primary side-btn-full");
    download.download = "H3-"+t.id+".png";
    markGroup.append(download);
  }
  ctrlSection.append(markGroup);

  // 2b. Parameter reuse
  if (promptText) {
    const reuseGroup = make("div", null, "side-group");
    reuseGroup.append(make("span", "参数复用", "side-group-label"));
    const reuseRow = make("div", null, t.seed != null ? "side-grid-2" : "side-stack");
    reuseRow.append(button("复制参数",()=>copyRequest(t,false)));
    if (t.seed != null) reuseRow.append(button("同种子复现",()=>copyRequest(t,true)));
    reuseGroup.append(reuseRow);
    ctrlSection.append(reuseGroup);
  }

  // 2c. Derivative creation / comparison / audio / upscale
  if (image) {
    const sendGroup = make("div", null, "side-group videoTransfer");
    sendGroup.setAttribute('role','group'); sendGroup.setAttribute('aria-label','将生成图载入视频');
    sendGroup.append(make("span", "用于视频创作", "side-group-label"));
    const i2vBtn = button("用此图生成视频", () => sendToVideo(t, "i2v"), null, "choice side-btn-full");
    i2vBtn.dataset.sendVideo = "i2v";
    i2vBtn.title = "载入原图到" + modeNames.i2v + "，不会自动提交生成任务";
    const subRow = make("div", null, "side-grid-2");
    for (const [next, title] of [['fl2va','加入首尾帧'],['ref2va','加入多参考']]) {
      const action = button(title, () => sendToVideo(t, next));
      action.dataset.sendVideo = next;
      action.title = '载入原图到' + modeNames[next] + '，不会自动提交生成任务';
      subRow.append(action);
    }
    sendGroup.append(i2vBtn, subRow);
    ctrlSection.append(sendGroup);
  } else {
    const others = data.takes.filter(x=>x.id!==t.id&&!still(x));
    if (others.length || t.has_audio) {
      const mediaGroup = make("div", null, "side-group");
      mediaGroup.append(make("span", "对比与音频", "side-group-label"));
      if (others.length) {
        const cmp = make("div", null, "side-stack");
        cmp.append(select('选择对比样片',[['','对比其他样片'],...others.map(x=>[x.id,x.scene+' / '+x.shot+' · '+short(x.id)+' · '+time(x.duration)])],peer?.id||'',id=>{mid=undefined;compareId=id;viewer();}));
        if (peer) cmp.append(button('交换左右',()=>{compareId=t.id;picked=peer.id;viewer();library();},null,"side-btn-full"));
        mediaGroup.append(cmp);
      }
      if (t.has_audio) {
        const audioBar = make("div", null, "audio-bar");
        const fill = make("span", null, "audio-bar-fill");
        const playBtn = make("button", null, "audio-play");
        playBtn.type = "button";
        playBtn.setAttribute("aria-pressed", "false");
        const playIconSlot = icon("play");
        const labelEl = make("span", "试听原音轨", "audio-label");
        playBtn.append(playIconSlot, labelEl);
        let trackAudio = null, anchorTime = 0, anchorPerf = 0, lastNative = -1, shownTime = 0, lastSec = -1;
        const stopLoop = () => {
          if (previewAudioRaf) { cancelAnimationFrame(previewAudioRaf); previewAudioRaf = 0; }
        };
        const stepProgress = now => {
          if (!trackAudio || trackAudio.paused || trackAudio.ended || previewAudio !== trackAudio) {
            previewAudioRaf = 0;
            return;
          }
          const dur = Number.isFinite(trackAudio.duration) && trackAudio.duration > 0 ? trackAudio.duration : 0;
          const nativeCur = trackAudio.currentTime;
          if (nativeCur !== lastNative) {
            lastNative = nativeCur;
            anchorTime = nativeCur;
            anchorPerf = now;
          }
          const rate = trackAudio.playbackRate || 1;
          const delta = Math.min(0.28, Math.max(0, (now - anchorPerf) / 1000) * rate);
          const est = nativeCur > 0 || anchorTime > 0 ? anchorTime + delta : 0;
          shownTime = Math.max(shownTime, dur ? Math.min(dur, est) : est);
          if (dur > 0) fill.style.transform = `scaleX(${(shownTime / dur).toFixed(4)})`;
          const sec = Math.floor(shownTime);
          if (sec !== lastSec) {
            lastSec = sec;
            labelEl.textContent = "试听中 · " + formatClock(shownTime) + (dur ? " / " + formatClock(dur) : "");
          }
          previewAudioRaf = requestAnimationFrame(stepProgress);
        };
        const syncAudioState = () => {
          const playing = !!(trackAudio && !trackAudio.paused && !trackAudio.ended);
          audioBar.classList.toggle("is-playing", playing);
          playBtn.setAttribute("aria-pressed", String(playing));
          const useEl = playBtn.querySelector("use");
          if (useEl) useEl.setAttribute("href", playing ? "#i-pause" : "#i-play");
          if (playing) {
            lastNative = trackAudio.currentTime;
            anchorTime = lastNative;
            anchorPerf = performance.now();
            if (lastNative === 0) shownTime = 0;
            lastSec = -1;
            stopLoop();
            previewAudioRaf = requestAnimationFrame(stepProgress);
          } else {
            stopLoop();
            lastSec = -1;
            labelEl.textContent = "试听原音轨";
            if (!trackAudio || trackAudio.ended || trackAudio.currentTime === 0) {
              shownTime = 0;
              lastNative = -1;
              fill.style.transform = "scaleX(0)";
            } else if (Number.isFinite(trackAudio.duration) && trackAudio.duration > 0) {
              shownTime = trackAudio.currentTime;
              fill.style.transform = `scaleX(${Math.min(1, shownTime / trackAudio.duration).toFixed(4)})`;
            }
          }
        };
        playBtn.onclick = () => {
          if (trackAudio && !trackAudio.paused) {
            trackAudio.pause();
            syncAudioState();
            return;
          }
          if (!trackAudio) {
            stopPreviewAudio();
            trackAudio = new Audio(base + "audio");
            trackAudio.preload = "auto";
            previewAudio = trackAudio;
            trackAudio.addEventListener("play", syncAudioState);
            trackAudio.addEventListener("pause", syncAudioState);
            trackAudio.addEventListener("ended", () => {
              stopLoop();
              fill.style.transform = "scaleX(1)";
              setTimeout(() => {
                if (trackAudio && trackAudio.paused) {
                  trackAudio.currentTime = 0;
                  shownTime = 0;
                  lastNative = -1;
                  syncAudioState();
                }
              }, 160);
            });
            trackAudio.addEventListener("error", () => { notice("原音轨加载失败", true); syncAudioState(); });
          } else if (previewAudio !== trackAudio) {
            stopPreviewAudio();
            previewAudio = trackAudio;
          }
          for (const id of ["source", "result"]) {
            const v = $(id);
            if (v && !v.paused) v.pause();
          }
          const p = trackAudio.play();
          if (p && typeof p.catch === "function") p.catch(() => notice("无法播放原音轨", true));
        };
        const audioDl = make("a", null, "audio-dl");
        audioDl.href = base + "audio";
        audioDl.download = short(t.id) + ".wav";
        audioDl.setAttribute("aria-label", "下载原音轨");
        audioDl.append(icon("download"), make("span", "下载原音轨", "audio-dl-text"));
        audioDl.onclick = e => e.stopPropagation();
        audioBar.append(fill, playBtn, audioDl);
        mediaGroup.append(audioBar);
      }
      ctrlSection.append(mediaGroup);
    }
    if (t.locked || t.masters?.length) {
      const masterGroup = make("div", null, "side-group");
      masterGroup.append(make("span", "高清与验收", "side-group-label"));
      if (t.locked) {
        const twice = dimLabel(t.width*2, t.height*2);
        const choices = [["x2","Lanczos · " + twice],["1080p","Lanczos · " + dimLabel(1920, 1080)],["1440p","Lanczos · " + dimLabel(2560, 1440)]];
        if (data.presets.relay) {
          choices.push(["relay","RelayVSR · ComfyUI · " + twice]);
          if(data.runtime?.tela) choices.push(['tela-relay','RelayVSR · teLa · '+twice]);
        }
        const upscaleHint = make('p','','side-hint');
        const fit = select('比例适配',[['pad','等比加边'],['crop','居中裁切']],'pad',v=>upscaleHint.textContent=v==='pad'?'等比加黑边，保留完整画面':'居中裁切以填满画幅'); fit.hidden = true;
        const resolution = select("高清输出方式与尺寸",choices,"x2",value => {
          fit.hidden=['x2','relay','tela-relay'].includes(value); fit.value='pad';
          create.disabled=!data.ffmpeg||value.endsWith('relay')&&(t.width*t.height>1344*768||t.frames>362);
          upscaleHint.textContent = create.disabled?'超出 RelayVSR 支持的尺寸或帧数上限':!fit.hidden?'等比加黑边，可切换居中裁切':value.endsWith('relay') ? "RelayVSR 为生成式超分，建议核对细节" : '';
        });
        const create = button("创建高清版本",()=>act("master",{id:t.id,size:resolution.value==='tela-relay'?'relay':resolution.value,engine:resolution.value==='tela-relay'?'tela':'comfyui',fit:fit.value},"高清任务已加入队列"),"next","choice side-btn-full");
        create.disabled = !data.ffmpeg;
        const upStack = make("div", null, "side-stack upscale-bar");
        upStack.append(resolution, fit, create);
        masterGroup.append(upStack, upscaleHint);
      }
      if (t.masters?.length) {
        const list = [["","仅预览原始样片"],...t.masters.map(v => [v.id,short(v.id) + ' · ' + (v.method==='RelayVSR X2'?'RelayVSR '+(v.workflow?.engine==='tela'?'teLa':'ComfyUI'):'Lanczos') + ' · ' + size(v) + " · " + labels[v.status]])];
        masterGroup.append(select("选择对照版本",list,m?.id||"",id => choose(t.id,id)));
        if (m) {
          const mark = status => act("review",{id:t.id,mid:m.id,status});
          const reviewGrid = make("div", null, "side-grid-2");
          reviewGrid.append(button("对照图",()=>openPanel("contact")));
          if (m.status !== "rejected") reviewGrid.append(button("退回",()=>mark("rejected")));
          if (m.status !== "needs_review") reviewGrid.append(button("重新验收",()=>mark("needs_review")));
          if (m.status === "passed") {
            const out = link("导出正片","/export/"+t.id+"/"+m.id,"primary");
            out.download = short(m.id)+".mp4";
            reviewGrid.append(out);
          } else reviewGrid.append(button("验收通过",()=>mark("passed"),null,"primary"));
          masterGroup.append(reviewGrid, make("p","使用左侧播放器同步控制，核对无误后验收","side-hint"));
        }
      }
      ctrlSection.append(masterGroup);
    }
  }
  topBody.append(ctrlSection);

  // 3. Bottom pinned lock & file management footer (mounted in #sideFooterDock below #viewerNav)
  const lock = button(t.locked ? "已锁定" : image ? "锁定图片" : "锁定样片", () => {
    if (confirm("锁定后无法解除。继续锁定这" + (image ? "张图片" : "条样片") + "？")) return set({locked:true});
  }, "lock", t.locked ? "" : "choice");
  lock.disabled = t.locked;
  const record = mediaKey(t.id,m?.id);
  const selected = (m ? "派生版本 " : image ? "图片 " : "原始样片 ") + short(m?.id || t.id);
  const actions = make("div", null, "bar recordActions");
  actions.append(lock);
  management(actions,record,selected,record);

  target.append(topBody);
  const footerDock = $("sideFooterDock");
  if (footerDock) {
    footerDock.hidden = false;
    footerDock.replaceChildren(actions);
  }
  drawReel();
}
function syncPlayers(play = false) {
  const a = $("source"), b = $("result");
  if ($("other").hidden || !b.readyState) return;
  b.muted = true;
  b.playbackRate = a.playbackRate;
  if (play || a.paused || a.seeking || Math.abs(a.currentTime - b.currentTime) > .08) b.currentTime = Math.min(a.currentTime,b.duration||a.currentTime);
  if (a.paused || a.ended) b.pause();
  else if (b.paused && !b.ended) b.play().catch(() => notice("派生版本无法自动播放，请暂停后重新播放。",true));
}

function openPanel(which) {
  panel = which;
  $("title").textContent = {models:"模型与设备",queue:"任务队列",meta:"作品参数",contact:"原片与派生版本对照",hidden:"已删除记录",profiles:"个人预设与版本"}[which];
  if (which === "hidden") hiddenItems = null;
  drawPanel();
  if (!$("panel").open) $("panel").showModal();
  $("panel").scrollTop = 0;
  if (which === "models") schedulePoll(0);
  if (which === "hidden") run(loadHidden);
}
function summaryOf(models) {
  const sum = key => models.reduce((total,m)=>total + m[key],0);
  const total = sum("bytes"), received = sum("received");
  const percent = total ? (received*100/total).toFixed(2) + "%" : "";
  return {total, received, percent, text:mb(received) + " / " + mb(total) + " · " + percent};
}
function updateModelPanel() {
  const box = $("details");
  box.querySelector(".device").textContent = $("gpu").textContent;
  box.querySelector(".totalSpeed").textContent = aggregateSpeed(data.models);
  const all = summaryOf(data.models);
  box.querySelector(".allProgress").max = all.total || 1;
  box.querySelector(".allProgress").value = all.received;
  box.querySelector(".allSummary").textContent = all.total ? "全部清单（含可选模型） · " + all.text : "暂无模型清单";
  const rows = box.querySelectorAll(".modelRow");
  data.models.forEach((f,i)=>{
    const row=rows[i], done=f.received>=f.bytes, active=f.received>0&&!done&&!f.verified;
    const label=row.querySelector(".modelState");
    label.textContent=" · "+(f.verified ? "校验通过" : done ? "待校验" : !active ? "未下载" :
      !online ? "连接中断" : f.bps == null ? "测速中" : f.bps>0 ? "下载中" : "暂无传输");
    label.className="modelState "+(f.verified || (online && f.bps>0) ? "ok":"muted");
    row.querySelector("progress").value=f.received;
    row.querySelector(".downloadSize").textContent=mb(f.received)+" / "+mb(f.bytes)+" · "+(100*f.received/f.bytes).toFixed(2)+"%";
    row.querySelector(".fileSpeed").textContent=active && online ? speedText(f.bps) : "";
  });
}
function drawPanel() {
  const box = $("details");
  const content = document.createDocumentFragment();
  const section = title => {
    const item = make("article");
    item.append(make("strong",title));
    content.append(item);
    return item;
  };
  if (panel === "models") {
    const eng = section("本机服务");
    const speedRow=make("div",null,"row speedRow");
    speedRow.append(make("span","模型下载总速度"),make("strong",null,"totalSpeed ok"));
    const allProgress = progress(0,1,"全部清单下载进度");
    allProgress.className = "allProgress";
    eng.append(speedRow,allProgress,make("small",null,"allSummary"),make("p",$("gpu").textContent,"device"),make("p","ComfyUI " + (data.comfy ? "在线":"未连接") + "  /  FFmpeg " + (data.ffmpeg ? "已就绪":"未就绪")));
    const source = data.models[0];
    if (source?.repo) eng.append(make("p",source.repo + " · " + source.revision, "code"));
    if (data.comfy) {
      const a = link("打开 ComfyUI 高级节点工作台","http://127.0.0.1:8188/");
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      const row = make("div",null,"bar");
      row.append(a);
      eng.append(row);
    }
    runtimePanel(section);
    for (const f of data.models) {
      const item = section((modelNames[f.phase] || "模型文件") + (["ref","image","zimage","relay","pi"].includes(f.phase) ? " · 可选" : ""));
      item.className="modelRow";
      const row=make("div",null,"row wrap");
      row.append(make("small",null,"downloadSize"),make("strong",null,"fileSpeed ok"));
      item.append(make("span",null,"modelState"),make("p",f.path,"code"));
      if (f.repo){const sourceInfo=make('small',f.repo+' · '+short(f.revision),'code');sourceInfo.title=f.revision+' · SHA-256 '+f.sha256;item.append(sourceInfo);}
      item.append(progress(f.received,f.bytes,f.path),row);
    }
    if (!data.models.length) section("暂无模型清单");
  } else if(panel==="profiles"){profileList(section);
  } else if (panel === "queue") {
    content.append(button("已删除记录",()=>openPanel("hidden")));
    if (!data.jobs.length) section("当前没有任务");
    const rank={running:0,queued:1};
    for (const j of [...data.jobs].sort((x,y)=>(rank[x.status]??2)-(rank[y.status]??2)||(x.status==='queued'?x.created-y.created:y.created-x.created))) {
      const found = data.takes.find(t => t.id === j.take_id);
      const name = j.kind === "generate" && (still(found) || ["image","zimage"].includes(j.preset) || stillMode(j.mode)) ? "生成图片" : labels[j.kind]||j.kind;
      const title = [name,engineName[j.engine],modeNames[j.mode],j.preset,short(j.id)].filter(Boolean).join(' · ');
      const item = section(title);
      item.append(make("p",[labels[j.status]||j.status,j.stage,time(j.elapsed), j.seed != null ? "Seed "+j.seed : ""].filter(Boolean).join(" / ")));
      if(j.progress){const p=j.progress;item.append(progress(p.value,p.max,p.label),make('small',p.label+' · '+p.value+' / '+p.max+' · '+Math.round(100*p.value/p.max)+'%'));}
      if(j.error){const log=make('details');log.dataset.job=j.id;log.open=!!box.querySelector(`details[open][data-job="${j.id}"]`);log.append(make('summary','错误日志 · '+j.stage),make('pre',j.id+'\n'+new Date(j.end*1000).toLocaleString()+'\n'+j.error));item.append(make('p',String(j.error),'warn'),log);}
      const actions = make("div",null,"bar");
      if (j.status === "queued" || (j.status === "running" && j.prompt_id))
        actions.append(button("取消",()=>act("cancel",{id:j.id},"已请求取消")));
      if (["failed","cancelled"].includes(j.status))
        actions.append(button("重试",()=>act("retry",{id:j.id},"已提交重试")));
      const result = j.take_id ? mediaKey(j.take_id,j.master_id) : null;
      if (j.status === "succeeded" && found && (!j.master_id || found.masters?.some(m=>m.id === j.master_id)))
        actions.append(button("查看结果",()=>{ $("panel").close(); choose(j.take_id,j.master_id); }, "next"));
      if (["succeeded","failed","cancelled"].includes(j.status))
        management(actions,{job_id:j.id},title,result);
      if (actions.childElementCount) item.append(actions);
    }
  } else if (panel === "hidden") {
    content.append(make("p","仅从列表隐藏，本地文件仍保留，可随时恢复。"));
    if (!hiddenItems) section("正在读取…");
    else if (!hiddenItems.length) section("没有可恢复的记录");
    else for (const entry of hiddenItems) {
      const item = section(entry.label);
      const row = make("div",null,"bar");
      management(row,recordKey(entry),entry.label,entry.id ? mediaKey(entry.id,entry.mid) : null,true);
      item.append(row);
    }
  } else if (panel === "meta") {
    const t = take();
    if (!t) return;
    const info = section([t.project,t.scene,t.shot].join(" / "));
    const spec = still(t) ? [size(t),"PNG"] : [size(t),t.frames + " 帧",time(t.duration),t.has_audio ? "含音轨":"无音轨"];
    if (t.seed != null) spec.push("Seed "+t.seed);
    else if (!still(t)) spec.push("导入视频");
    info.append(make("p",(still(t)?"图片 ":"样片 ") + t.id,"code"),make("p",spec.join(" / ")));
    info.append(make('p',[engineName[t.backend]||t.backend,t.version,t.torch_build,t.elapsed&&time(t.elapsed)].filter(Boolean).join(' · ')));
    if (t.prompt) info.append(make("pre", t.prompt));
    if (t.request) info.append(make("pre",JSON.stringify(t.request,null,2)));
    if (t.sha256) info.append(make("p","SHA256 "+t.sha256,"code"));
  } else if (panel === "contact") {
    const img = make("img");
    img.src = "/media/"+picked+"/"+mid+"/contact";
    img.alt = "多帧对照，左侧为原片，右侧为派生版本";
    section("左侧为原片，右侧为派生版本").append(img);
  }
  box.replaceChildren(content);
  if (panel === "models") updateModelPanel();
}

function status() {
  const g = data.gpu;
  $("gpu").textContent = !online ? "已与本地服务断开，正在重连" : g?.name ?
    [g.name, "显存 " + gb(g.used) + " / " + gb(g.total) + " GiB", g.temp!=null?Number(g.temp).toFixed(1)+" °C":"",g.power!=null?Math.round(g.power)+" W":"",
      "可用内存 " + gb(g.ram_free) + " GiB"].filter(Boolean).join("　·　") : "设备数据暂时不可用";
  const first = data.models.filter(m => ["base","turbo"].includes(m.phase));
  const phase = data.models.find(m => !m.verified && m.bps > 0)?.phase ||
    data.models.find(m => !m.verified && m.received > 0)?.phase;
  const primary = first.some(m=>!m.verified);
  const group = primary ? first : phase ? data.models.filter(m => m.phase === phase) : [];
  const groupName = primary ? "首批模型" : modelNames[phase] || "模型";
  const {total, received, percent, text} = summaryOf(group);
  const waiting = total > 0;
  $("connection").textContent = !online ? "连接中断" : data.comfy ? "GPU 服务在线" : "GPU 服务未就绪";
  $("connection").className = online && data.comfy ? "ok" : "warn";
  $("openModels").textContent = waiting ? groupName + " " + percent + " · " + aggregateSpeed(data.models) + "  ›" : "查看模型  ›";
  $("pending").textContent = data.jobs.filter(isActive).length;
  $("headline").textContent = !online ? "等待本地服务" : waiting ? "正在准备 MiniMax H3" : "等待选取作品";
  $("stageStatus").textContent = !online ? "等待连接本地工作台" : waiting ?
    groupName + "  " + text :
    "输入描述开始生成，或导入本地 MP4";
  const active=data.jobs.find(j=>j.status==='running');
  if(active){$('connection').textContent=[engineName[active.engine]||'本机',active.progress?`${active.progress.label} ${active.progress.value}/${active.progress.max}`:active.stage,Math.floor(active.elapsed/60)+' 分 '+Math.floor(active.elapsed%60)+' 秒'].join(' · ');}
  $('stageProgress').hidden = !waiting || !online;
  $("stageProgress").value = total ? received/total : 0;
  availability();
}
async function refresh() {
  const serial = ++requestId;
  let update;
  try { update = await api("state"); }
  catch {
    if (serial === requestId) {
      online = false; samples.clear(); status();
      if (panel === "models") updateModelPanel();
    }
    return;
  }
  if (serial !== requestId) return;
  const previous = data;
  data = update;
  sizesFor($("preset").value);
  stateFetchedAt = performance.now();
  measureSpeeds(data.models,performance.now());
  online = true;
  if (uiStatePending) queueMicrotask(flushUiState);
  const uiChanged = syncServerUiState(data.ui_state);
  if (uiChanged) {
    const hiddenSet = hiddenProjectsSet();
    if (!revealHiddenProjects) {
      if (lastByProject && hiddenSet.has(lastByProject)) {
        if ($("byProject")) $("byProject").value = "";
        lastByProject = "";
      }
      if (lastProject && lastProject !== ALL_PROJECT && hiddenSet.has(lastProject)) {
        if ($("project")) $("project").value = ALL_PROJECT;
        lastProject = ALL_PROJECT;
      }
      if (viewerOpen) {
        const curT = take();
        if (curT && hiddenSet.has(curT.project)) closeViewer(true);
      }
    }
    if ($("byProject")) $("byProject").dataset.key = "";
    renderSavedPrompts();
  }
  if(!initialized){initialized=true;formKey='';if(!bestRoute('turbo8').valid.length){const first=['pi4','pi2','base'].find(p=>bestRoute(p).valid.length);if(first)$('preset').value=first;}restoreDraftSettings();}
  const done = data.jobs.filter(j => activeJobs.has(j.id) && !isActive(j));
  activeJobs = new Set(data.jobs.filter(isActive).map(j=>j.id));
  const failed = done.find(j => j.status === "failed");
  if (failed) notice(failed.error || "任务失败，请查看队列", true);
  const derived = done.find(j => j.take_id === picked && j.master_id && j.status === "succeeded");
  if (derived && !panel && $("source").paused && !mid) mid = derived.master_id;
  if (viewerOpen && pickedJobId) {
    const j = activeJob();
    if (j && j.status === "succeeded" && j.take_id) {
      choose(j.take_id, j.master_id);
      return;
    }
    if (!j || !isActive(j)) {
      closeViewer();
    }
  } else if (viewerOpen && !take()) {
    if (data.takes.length) { picked = data.takes[0].id; mid = undefined; compareId = ""; }
    else closeViewer();
  }
  if (mid && !master(take())) mid = undefined;
  syncProjectSelects();
  pruneSelection();
  status();
  viewer();
  library();
  if (viewerOpen) drawReel();
  if (panel === "models") {
    if (previous.runtime?.telaParked!==data.runtime?.telaParked || previous.runtime?.telaRunning!==data.runtime?.telaRunning || previous.comfy!==data.comfy || previous.ffmpeg!==data.ffmpeg || previous.models.length!==data.models.length) drawPanel();
    else updateModelPanel();
  }
  if (panel === "queue" && (working || !$('details').contains(document.activeElement))) drawPanel();
}
for (const b of $("modes").children) b.onclick = () => changeMode(b.dataset.mode);
for (const b of $("mediaModes").querySelectorAll("button"))
  b.onclick = () => { if (stillMode(mode) !== (b.dataset.type === "image")) changeMode(defaults[b.dataset.type]); };
for (const id of ['prompt','count','seed','scene','shot']) $(id).oninput = () => { availability(); if (['prompt','count'].includes(id)) saveDraft(); };
if ($("promptModeToggle")) $("promptModeToggle").onclick = () => setTrackMode(!trackMode);
if ($("savePromptBtn")) $("savePromptBtn").onclick = () => saveCurrentPrompt();
for (const id of ["trackPicture", "trackSound", "trackMusic"]) {
  if ($(id)) $(id).oninput = syncFromTracks;
}
if ($("matchRefRatio")) {
  $("matchRefRatio").onclick = () => {
    if (!bestRefResolution) return;
    $("resolution").value = bestRefResolution;
    lastSize[sizing] = bestRefResolution;
    tier = "";
    availability();
    saveDraft();
    notice("已匹配原图画幅 " + dimLabel(bestRefResolution));
  };
}
if ($("refList")) {
  $("refList").addEventListener("wheel", e => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && $("refList").scrollWidth > $("refList").clientWidth) {
      e.preventDefault();
      $("refList").scrollLeft += e.deltaY;
    }
  }, { passive: false });
}
if ($("refPreviewDialog")) {
  $("refPreviewDialog").onclick = e => { if (e.target === $("refPreviewDialog")) $("refPreviewDialog").close(); };
  $("closeRefPreview").onclick = () => $("refPreviewDialog").close();
  $("refPreviewDialog").onclose = () => {
    if ($("refPreviewImg")) $("refPreviewImg").removeAttribute("src");
    const vid = $("refPreviewVideo");
    if (vid) { vid.pause(); vid.removeAttribute("src"); vid.load(); }
  };
}
$("project").onchange = () => {
  if ($("project").value === NEW_PROJECT) { openNewProjectDialog($("project")); return; }
  lastProject = $("project").value || ALL_PROJECT;
  syncTopProjectLabel();
  availability();
};
if ($("projectBtn")) {
  $("projectBtn").onclick = e => {
    e.stopPropagation();
    if (topProjectMenuOpen) closeTopProjectMenu();
    else openTopProjectMenu();
  };
}
if ($("moveTarget")) {
  $("moveTarget").onchange = () => {
    if ($("moveTarget").value === NEW_PROJECT) { openNewProjectDialog($("moveTarget")); return; }
    lastMoveTarget = $("moveTarget").value;
  };
}
if ($("newProjectForm")) {
  $("newProjectForm").onsubmit = e => {
    e.preventDefault();
    const val = $("newProjectName").value.trim();
    if (!validProjectName(val)) {
      $("newProjectError").textContent = "限 1–40 个汉字、字母、数字、空格、横线或下划线";
      return;
    }
    if (val === ALL_PROJECT) {
      $("newProjectError").textContent = "「全部项目」为内置分组，请使用其他项目名";
      return;
    }
    addSavedProject(val);
    const target = projectDialogTarget || $("project");
    projectDialogTarget = null;
    syncProjectSelects(target === $("project") ? val : undefined);
    if (target === $("byProject")) {
      $("byProject").dataset.key = "";
      filters();
      $("byProject").value = val;
      lastByProject = val;
      syncByProjectLabel();
      setCreateProject(val);
      library();
    } else if (target === $("project")) {
      setCreateProject(val);
      if ($("byProject")) { $("byProject").dataset.key = ""; library(); }
    } else {
      target.value = val;
      lastMoveTarget = val;
      if ($("byProject")) { $("byProject").dataset.key = ""; library(); }
    }
    $("newProjectDialog").close();
    availability();
    syncSelectionUI();
    notice(`已创建项目「${val}」`);
  };
  const restoreProjectTarget = () => {
    if (projectDialogTarget) {
      projectDialogTarget.value = projectDialogTarget === $("project") ? lastProject :
        projectDialogTarget === $("byProject") ? lastByProject : lastMoveTarget;
      projectDialogTarget = null;
      syncTopProjectLabel();
      syncByProjectLabel();
      availability();
    }
  };
  $("cancelNewProject").onclick = () => { restoreProjectTarget(); $("newProjectDialog").close(); };
  $("newProjectDialog").onclose = restoreProjectTarget;
}
if ($("toggleSelect")) {
  $("toggleSelect").onclick = () => {
    if (selectMode || selectedIds.size > 0) {
      selectMode = false; selectedIds.clear();
    } else {
      selectMode = true;
    }
    syncSelectionUI();
  };
}
if ($("selectAll")) {
  $("selectAll").onclick = () => {
    const allSelected = lastVisibleList.length > 0 && lastVisibleList.every(id => selectedIds.has(id));
    if (allSelected) {
      for (const id of lastVisibleList) selectedIds.delete(id);
    } else {
      for (const id of lastVisibleList) selectedIds.add(id);
    }
    syncSelectionUI();
  };
}
if ($("clearSelection")) {
  $("clearSelection").onclick = () => {
    selectedIds.clear(); selectMode = false; syncSelectionUI();
  };
}
if ($("batchMove")) $("batchMove").onclick = () => run(batchMove);
if ($("batchHide")) $("batchHide").onclick = () => run(batchHide);
if ($("batchPurge")) $("batchPurge").onclick = () => run(batchPurge);
if ($("prevTake")) $("prevTake").onclick = () => stepTake(-1);
if ($("nextTake")) $("nextTake").onclick = () => stepTake(1);
if ($("closeViewer")) $("closeViewer").onclick = () => closeViewer();
if ($("viewerBackdrop")) {
  $("viewerBackdrop").onclick = e => { if (e.target === $("viewerBackdrop")) closeViewer(); };
}
if ($("viewerReel")) {
  $("viewerReel").addEventListener("wheel", e => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      $("viewerReel").scrollLeft += e.deltaY;
    }
  }, { passive: false });
}
document.addEventListener("keydown", e => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (document.querySelector("dialog[open]")) return;
  if (!viewerOpen) return;
  if (e.key === "Escape") { e.preventDefault(); closeViewer(); return; }
  const tag = document.activeElement?.tagName;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.activeElement?.isContentEditable) return;
  if (e.key === "PageUp" || e.key === "PageDown") {
    const ids = stepList();
    if (ids.length <= 1) return;
    e.preventDefault();
    stepTake(e.key === "PageUp" ? -1 : 1);
    return;
  }
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    if (tag === "AUDIO" || pickedJobId || $("player").hidden) return;
    const v = $("source");
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    e.preventDefault();
    const step = v.duration > 30 ? 5 : v.duration > 12 ? 2 : 1;
    const next = v.currentTime + (e.key === "ArrowRight" ? step : -step);
    v.currentTime = Math.max(0, Math.min(v.duration, next));
  }
});
syncProjectSelects();
restoreDraftText();
syncPromptModeUI();
renderSavedPrompts();
for (const id of ['resolution','frames','engine','preset',...knobs]) $(id).oninput = ()=>{if(id==='resolution')lastSize[sizing]=$('resolution').value;tier='';if(['engine','preset'].includes(id)||['resolution','frames'].includes(id)&&$('engine').value==='auto'&&knobs.every(k=>currentParams()[k]===baseParams($('preset').value,routeEngine)[k]))formKey='';availability();if(['resolution','frames','preset'].includes(id))saveDraft();};
for(const b of $('tiers').children)b.onclick=()=>setTier(b.dataset.tier);
for(const e of hierarchySelects()) e.onchange = () => {
  if (e.id === "byProject") {
    if (e.value === NEW_PROJECT) { openNewProjectDialog(e); return; }
    lastByProject = e.value;
    syncByProjectLabel();
    setCreateProject(e.value || ALL_PROJECT);
  }
  library();
};
if ($("byProjectBtn")) {
  $("byProjectBtn").onclick = e => {
    e.stopPropagation();
    if (projectMenuOpen) closeByProjectMenu();
    else openByProjectMenu();
  };
}
document.addEventListener("pointerdown", e => {
  if (projectMenuOpen && !$("byProjectWrap")?.contains(e.target)) closeByProjectMenu();
  if (topProjectMenuOpen && !$("projectWrap")?.contains(e.target)) closeTopProjectMenu();
  if (openRatingMenu && !openRatingMenu.wrap.contains(e.target)) closeOpenRatingMenu();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && openRatingMenu) { e.preventDefault(); e.stopImmediatePropagation(); closeOpenRatingMenu(); return; }
  if (e.key === "Escape" && topProjectMenuOpen) { e.preventDefault(); closeTopProjectMenu(); return; }
  if (e.key === "Escape" && projectMenuOpen) { e.preventDefault(); closeByProjectMenu(); }
});
$('resetCompute').onclick=()=>{formKey='';availability();}; $('saveProfile').onclick=()=>run(()=>saveProfile());$('profiles').onclick=()=>openPanel('profiles');
$("setup").onsubmit = e => { e.preventDefault(); run(submit); };
$("search").oninput = library;
$("filter").onchange = () => {
  const v = $("filter").value;
  mediaFilter = (v === "video" || v === "image") ? v : "all";
  favOnly = v === "favorite";
  lockOnly = v === "locked";
  starFilters.clear();
  library();
};
if ($("typeFilter")) {
  for (const b of $("typeFilter").querySelectorAll("button"))
    b.onclick = () => { mediaFilter = b.dataset.media; library(); };
}
if ($("filterFavorite")) $("filterFavorite").onclick = () => { favOnly = !favOnly; library(); };
if ($("filterLocked")) $("filterLocked").onclick = () => { lockOnly = !lockOnly; library(); };
if ($("ratingFilter")) {
  for (const b of $("ratingFilter").querySelectorAll("button"))
    b.onclick = () => {
      const s = +b.dataset.star;
      if (starFilters.has(s)) starFilters.delete(s); else starFilters.add(s);
      library();
    };
}
const ZOOM_STEPS = [
  ["compact", 1],
  ["compact", 2],
  ["compact", 3],
  ["large", 1],
  ["large", 2],
  ["large", 3]
];
function setCardScale(next) {
  const num = Number(next);
  const clamped = Math.max(1, Math.min(3, Number.isFinite(num) ? num : 2));
  if (clamped === cardScale) return;
  cardScale = clamped;
  animateGridLayout(syncViewDensityUI);
  queueMicrotask(() => { try { localStorage.setItem(CARD_SCALE_KEY, String(cardScale)); } catch {} });
}
function stepZoomWheel(dir) {
  const curIdx = ZOOM_STEPS.findIndex(([d, s]) => d === viewDensity && s === cardScale);
  const idx = curIdx >= 0 ? curIdx : 1;
  const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + dir));
  if (nextIdx === idx) return;
  const [nextDensity, nextScale] = ZOOM_STEPS[nextIdx];
  viewDensity = nextDensity;
  cardScale = nextScale;
  animateGridLayout(syncViewDensityUI);
  queueMicrotask(() => {
    try {
      localStorage.setItem(VIEW_DENSITY_KEY, viewDensity);
      localStorage.setItem(CARD_SCALE_KEY, String(cardScale));
    } catch {}
  });
}
if ($("cardScale")) {
  $("cardScale").oninput = () => setCardScale($("cardScale").value);
  const sliderPill = $("cardScale").closest(".density-slider") || $("cardScale");
  let lastWheelAt = 0;
  sliderPill.addEventListener("wheel", e => {
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (!delta) return;
    e.preventDefault();
    const now = performance.now();
    if (now - lastWheelAt < 90) return;
    lastWheelAt = now;
    stepZoomWheel(delta < 0 ? 1 : -1);
  }, { passive: false });
}
if ($("viewDensity")) {
  for (const b of $("viewDensity").querySelectorAll("button")) {
    b.onclick = () => {
      const next = b.dataset.density === "large" ? "large" : "compact";
      if (next === viewDensity) return;
      viewDensity = next;
      animateGridLayout(syncViewDensityUI);
      queueMicrotask(() => { try { localStorage.setItem(VIEW_DENSITY_KEY, viewDensity); } catch {} });
    };
  }
}
if ($("resetFilters")) {
  $("resetFilters").onclick = () => {
    mediaFilter = "all"; favOnly = false; lockOnly = false; starFilters.clear();
    $("search").value = "";
    lastByProject = "";
    revealHiddenProjects = false;
    for (const s of hierarchySelects()) s.value = "";
    syncByProjectLabel();
    setCreateProject(ALL_PROJECT);
    library();
  };
}
setInterval(() => { if (!document.hidden && $("takes").querySelector(".job-card")) updateJobTimers(); }, 500);
$("models").onclick = $("openModels").onclick = () => openPanel("models");
$("queue").onclick = () => openPanel("queue");
$("hiddenList").onclick = () => openPanel("hidden");
$("close").onclick = () => $("panel").close();
$("panel").onclose = () => {
  panel = "";
  if ($("panel").contains($("notice"))) document.body.append($("notice"));
  $("details").replaceChildren();
};
$("addRef").onclick = () => $("refFiles").click();
for (const b of document.querySelectorAll(".import")) b.onclick = () => $("importFile").click();
for (const id of ["refFiles","importFile"]) $(id).onchange = e => {
  const files = [...e.target.files];
  e.target.value = "";
  run(() => upload(files,id === "importFile"));
};
for (const event of ["dragover","drop"]) document.addEventListener(event, e=>e.preventDefault());
$("addRef").ondragover = e => { e.preventDefault(); $("addRef").classList.add("drag"); };
$("addRef").ondragleave = () => $("addRef").classList.remove("drag");
$("addRef").ondrop = e => {
  e.preventDefault();
  $("addRef").classList.remove("drag");
  run(() => upload([...e.dataTransfer.files],false));
};
for (const event of ["play","pause","seeked","ratechange","timeupdate","ended"]) {
  $("source").addEventListener(event, () => syncPlayers(event === "play" || event === "seeked"));
}
$("result").onloadedmetadata = () => syncPlayers(true);
for (const id of ["source","result"]) $(id).onerror = () => {
  if ($(id).getAttribute("src")) notice("浏览器无法播放此视频，请检查文件和解码支持。",true);
};
let timer;
function schedulePoll(delay) {
  clearTimeout(timer);
  timer=setTimeout(poll,delay);
}
async function poll() {
  if ($("purgeDialog").open && $("destroy").disabled) return;
  await run(refresh);
  schedulePoll(document.hidden ? 8000 : panel === "models" ? 1000 : 2500);
}
document.addEventListener("visibilitychange",()=>{ if (!document.hidden) schedulePoll(0); });
poll();
})();
