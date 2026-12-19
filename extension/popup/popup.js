(() => {
  const Settings = globalThis.GhostPiPSettings;
  const { t, apply: applyI18n } = globalThis.GhostPiPI18n;
  applyI18n();
  const DEFAULT_ENGINE = {
    connected: false,
    installed: false,
    engineVersion: null,
    elevated: false,
    hotkeyErrors: [],
    protocolMismatch: false,
  };

  const els = {
    modeBadge: document.getElementById("modeBadge"),
    engineWarning: document.getElementById("engineWarning"),
    enabled: document.getElementById("enabled"),
    clickThrough: document.getElementById("clickThrough"),
    dodgeEnabled: document.getElementById("dodgeEnabled"),
    peekEnabled: document.getElementById("peekEnabled"),
    mediaEnabled: document.getElementById("mediaEnabled"),
    showChat: document.getElementById("showChat"),
    allSites: document.getElementById("allSites"),
    allSitesHint: document.getElementById("allSitesHint"),
    opacity: document.getElementById("opacity"),
    opacityValue: document.getElementById("opacityValue"),
    wheelSubHint: document.getElementById("wheelSubHint"),
    toggleMute: document.getElementById("toggleMute"),
    kbdClickThrough: document.getElementById("kbdClickThrough"),
    kbdDodge: document.getElementById("kbdDodge"),
    kbdPeek: document.getElementById("kbdPeek"),
    kbdMute: document.getElementById("kbdMute"),
    tipHold: document.getElementById("tipHold"),
    tipElevated: document.getElementById("tipElevated"),
    hotkeyBtns: [...document.querySelectorAll("button[data-hotkey]")],
    resetHotkeys: document.getElementById("resetHotkeys"),
    corners: [...document.querySelectorAll("input[data-corner]")],
    home: document.getElementById("home"),
    axis: document.getElementById("axis"),
    style: document.getElementById("style"),
    autoReturn: document.getElementById("autoReturn"),
    peekKey: document.getElementById("peekKey"),
    peekIdleOpacity: document.getElementById("peekIdleOpacity"),
    peekActiveOpacity: document.getElementById("peekActiveOpacity"),
    seekSec: document.getElementById("seekSec"),
    wheelVolume: document.getElementById("wheelVolume"),
    autoAdvanceShorts: document.getElementById("autoAdvanceShorts"),
    hold: document.getElementById("hold"),
    engineBanner: document.getElementById("engineBanner"),
    reviewCard: document.getElementById("reviewCard"),
    reviewAction: document.getElementById("reviewAction"),
    reviewDismiss: document.getElementById("reviewDismiss"),
  };
  const byId = (id) => document.getElementById(id);
  const presetButtons = [...document.querySelectorAll("#presetBar [data-preset]")];
  const profileSelect = byId("profilePreset");
  const processInput = byId("profileProcess");
  processInput.placeholder = t("profilePlaceholder");
  const presetName = (id) => [...profileSelect.options].find((opt) => opt.value === id)?.textContent;
  const quickZones = {
    left: { x: 0, y: 0.72, w: 0.22, h: 0.28 },
    right: { x: 0.78, y: 0.72, w: 0.22, h: 0.28 },
    bar: { x: 0.25, y: 0.84, w: 0.5, h: 0.16 },
  };
  const zoneButtons = [...document.querySelectorAll("#zoneActions [data-zone]")];
  const zoneScreen = byId("zoneScreen");
  const zoneDraft = byId("zoneDraft");
  let zoneDrag = null;
  let lastAppPending = false;
  let pendingPatches = 0;

  if (els.seekSec) {
    for (const opt of els.seekSec.options) {
      opt.textContent = t("mediaSeekSec", [opt.value]);
    }
  }

  const ALL_SITES_ORIGINS = ["http://*/*", "https://*/*"];
  let recordingTarget = null;
  let opacityTimer = null;
  let reviewPrompt = { visible: false, url: null };

  let state = {
    settings: Settings.merge(undefined),
    engine: { ...DEFAULT_ENGINE },
    diagnostics: { pipCount: 0, boundPipCount: 0, extensionVersion: chrome.runtime.getManifest().version },
    allSitesGranted: true,
  };

  async function refreshAllSitesPerm() {
    try {
      if (chrome.permissions?.contains) {
        state.allSitesGranted = await chrome.permissions.contains({ origins: ALL_SITES_ORIGINS });
      }
    } catch {}
  }

  function send(msg) {
    return chrome.runtime.sendMessage({ v: 1, ...msg });
  }

  function selectNearestOption(selectEl, targetNum) {
    if (!selectEl) return;
    const exact = String(targetNum);
    if ([...selectEl.options].some((o) => o.value === exact)) {
      selectEl.value = exact;
      return;
    }
    let bestVal = selectEl.options[0]?.value ?? exact;
    let bestDist = Infinity;
    for (const opt of selectEl.options) {
      const dist = Math.abs(Number(opt.value) - targetNum);
      if (dist < bestDist) {
        bestDist = dist;
        bestVal = opt.value;
      }
    }
    selectEl.value = bestVal;
  }

  function render() {
    const { settings, engine } = state;
    const { dodge, media, peek, hotkeys } = settings;
    const isEnabled = Boolean(settings.enabled);

    document.body.toggleAttribute("data-disabled", !isEnabled);
    document.querySelector(".settings").inert = !isEnabled;
    els.modeBadge.textContent = !isEnabled ? t("badgeOff") : engine.connected ? t("engineConnected") :
      engine.errorReason === "forbidden" ? t("diagDenied") : engine.installed ? t("diagOffline") : t("guideEngineMissing");
    els.modeBadge.toggleAttribute("data-active", isEnabled && Boolean(engine.connected));
    els.modeBadge.toggleAttribute("data-disabled", !isEnabled);
    els.engineBanner.hidden = Boolean(engine.connected || engine.installed);
    if (els.reviewCard) els.reviewCard.hidden = !reviewPrompt.visible;

    const warnings = [];
    if (engine.errorReason === "forbidden") warnings.push(t("warnForbidden"));
    if (engine.protocolMismatch) {
      warnings.push(t("warnProtocol"));
    }
    if (Array.isArray(engine.hotkeyErrors) && engine.hotkeyErrors.length > 0) {
      warnings.push(t("warnHotkeyConflict", [engine.hotkeyErrors.join(", ")]));
    }
    els.engineWarning.hidden = warnings.length === 0;
    els.engineWarning.textContent = warnings.join(" · ");

    if (els.enabled) els.enabled.checked = isEnabled;
    els.clickThrough.checked = settings.clickThrough;
    els.dodgeEnabled.checked = dodge.enabled;
    if (els.peekEnabled) els.peekEnabled.checked = Boolean(peek.enabled);
    if (els.mediaEnabled) els.mediaEnabled.checked = Boolean(media.enabled);
    if (els.showChat) els.showChat.checked = Boolean(settings.showChat);
    els.allSites.checked = settings.allSites;
    if (els.allSitesHint) {
      const needsPerm = Boolean(settings.allSites && !state.allSitesGranted);
      els.allSitesHint.textContent = needsPerm ? t("allSitesNeedsPermission") : t("allSitesHint");
      els.allSitesHint.toggleAttribute("data-warn", needsPerm);
    }
    if (els.tipElevated) {
      els.tipElevated.hidden = !(engine.connected && engine.elevated === false);
    }

    showOpacity(Math.round(settings.opacity * 100));
    renderPresets();
    renderProfiles();
    renderZones();
    renderDiagnostics();

    for (const input of els.corners) {
      const corner = input.dataset.corner;
      const checked = dodge.allowed.includes(corner);
      input.checked = checked;
      const nextAllowed = dodge.allowed.filter((c) => c !== corner);
      input.disabled = checked && !Settings.isValidDodge(nextAllowed, dodge.axis, dodge.home);
    }

    for (const opt of els.home.options) {
      opt.disabled = !Settings.isValidDodge(dodge.allowed, dodge.axis, opt.value);
    }
    els.home.value = dodge.home;

    for (const opt of els.axis.options) {
      opt.disabled = !Settings.isValidDodge(dodge.allowed, opt.value, dodge.home);
    }
    els.axis.value = dodge.axis;

    els.style.value = dodge.style;
    els.autoReturn.checked = dodge.autoReturn;
    if (els.peekKey) els.peekKey.value = peek.key;
    selectNearestOption(els.peekIdleOpacity, peek.idleOpacity);
    selectNearestOption(els.peekActiveOpacity, peek.activeOpacity);
    if (els.seekSec) els.seekSec.value = String(media.seekSec);
    if (els.wheelVolume) els.wheelVolume.checked = Boolean(media.wheelVolume);
    if (els.autoAdvanceShorts) els.autoAdvanceShorts.checked = media.autoAdvanceShorts;
    els.hold.value = hotkeys.hold;
    if (els.wheelSubHint) {
      els.wheelSubHint.textContent = t("wheelHint", [hotkeys.hold]);
    }
    if (els.tipHold) {
      els.tipHold.textContent = t("tipHold", [hotkeys.hold]);
    }
    if (els.kbdClickThrough) els.kbdClickThrough.textContent = hotkeys.clickThrough;
    if (els.kbdDodge) els.kbdDodge.textContent = hotkeys.dodge;
    if (els.kbdPeek) els.kbdPeek.textContent = hotkeys.peek;
    if (els.kbdMute) els.kbdMute.textContent = hotkeys.mute;
    for (const btn of els.hotkeyBtns) {
      const key = btn.dataset.hotkey;
      const isRec = recordingTarget === key;
      btn.toggleAttribute("data-recording", isRec);
      btn.textContent = isRec ? t("hotkeyRecording") : hotkeys[key];
    }
  }

  function showOpacity(pct) {
    els.opacity.value = String(pct);
    els.opacity.style.setProperty("--fill", `${((pct - 10) / 90) * 100}%`);
    els.opacityValue.textContent = `${pct}%`;
  }

  function feedback(id, message = "", warn = false) {
    const el = byId(id);
    el.textContent = message;
    el.toggleAttribute("data-warn", warn);
  }

  function renderPresets() {
    const selected = Settings.detectPreset(state.settings);
    for (const button of presetButtons) {
      const active = button.dataset.preset === selected;
      button.toggleAttribute("data-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }

  for (const button of presetButtons) {
    button.addEventListener("click", () => {
      clearTimeout(opacityTimer);
      // Send just the patch so concurrent edits in another window survive.
      applyPatch(Settings.PRESETS[button.dataset.preset]);
    });
  }

  function removableItem(name, tag, remove) {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.className = "name";
    label.textContent = name;
    const badge = document.createElement("span");
    badge.className = "tag";
    badge.textContent = tag;
    const button = document.createElement("button");
    button.className = "remove-btn";
    button.type = "button";
    button.textContent = "×";
    button.title = t("itemRemove", [name]);
    button.setAttribute("aria-label", button.title);
    button.addEventListener("click", remove);
    li.append(label, badge, button);
    return li;
  }

  function renderProfiles() {
    const { enabled, rules } = state.settings.autoProfiles;
    byId("autoProfilesEnabled").checked = enabled;
    byId("profileCount").textContent = rules.length + " / " + Settings.MAX_RULES;
    byId("lastApp").disabled = !state.engine.connected || lastAppPending;
    byId("addProfile").disabled = rules.length >= Settings.MAX_RULES;
    const active = enabled && state.engine.activeProfile;
    byId("profileList").replaceChildren(...rules.map((rule) => {
      const item = removableItem(rule.process, presetName(rule.preset), () => {
        feedback("profileStatus");
        applyPatch({ autoProfiles: { rules: state.settings.autoProfiles.rules.filter((r) => r.id !== rule.id) } });
      });
      const matched = rule.id === active?.ruleId;
      item.toggleAttribute("data-active", matched);
      if (matched) item.setAttribute("aria-current", "true");
      return item;
    }));
  }

  byId("autoProfilesEnabled").addEventListener("change", (e) => applyPatch({ autoProfiles: { enabled: e.target.checked } }));
  byId("profileForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rules = state.settings.autoProfiles.rules;
    const process = Settings.normalizeProcess(processInput.value);
    if (!process) return feedback("profileStatus", t("profileInvalid"), true);
    if (rules.some((r) => Settings.processKey(r.process) === Settings.processKey(process))) {
      return feedback("profileStatus", t("profileDuplicate"), true);
    }
    if (rules.length >= Settings.MAX_RULES) return;
    const rule = { id: crypto.randomUUID(), process, preset: profileSelect.value };
    feedback("profileStatus");
    if (await applyPatch({ autoProfiles: { rules: [...rules, rule] } })) processInput.value = "";
  });

  byId("lastApp").addEventListener("click", async () => {
    lastAppPending = true;
    byId("lastApp").disabled = true;
    feedback("profileStatus");
    const result = await send({ type: "REQUEST_LAST_APP" }).catch(() => null);
    lastAppPending = false;
    byId("lastApp").disabled = !state.engine.connected;
    if (!result?.ok || !result.process) return feedback("profileStatus", t("profileUnavailable"), true);
    processInput.value = result.process;
    processInput.focus();
  });

  function positionZone(element, zone) {
    element.style.left = zone.x * 100 + "%";
    element.style.top = zone.y * 100 + "%";
    element.style.width = zone.w * 100 + "%";
    element.style.height = zone.h * 100 + "%";
  }

  const sameZone = (a, b) => ["x", "y", "w", "h"].every((key) => Math.abs(a[key] - b[key]) < 1e-6);
  function changeZones(safeZones) {
    feedback("zoneStatus");
    return applyPatch({ dodge: { safeZones } });
  }

  function addZone(zone) {
    const zones = state.settings.dodge.safeZones;
    if (zones.length >= Settings.MAX_ZONES) return feedback("zoneStatus", t("zoneFull"), true);
    if (zones.some((z) => sameZone(z, zone))) return feedback("zoneStatus", t("zoneDuplicate"), true);
    changeZones([...zones, { id: crypto.randomUUID(), ...zone }]);
  }

  function renderZones() {
    const { safeZones, home } = state.settings.dodge;
    byId("zoneHome").dataset.corner = home;
    byId("zoneCount").textContent = safeZones.length + " / " + Settings.MAX_ZONES;
    byId("clearZones").disabled = !safeZones.length;
    for (const button of zoneButtons) {
      button.disabled = safeZones.length >= Settings.MAX_ZONES ||
        safeZones.some((zone) => sameZone(zone, quickZones[button.dataset.zone]));
    }
    const boxes = [];
    const rows = safeZones.map((zone, i) => {
      const quick = zoneButtons.find((button) => sameZone(zone, quickZones[button.dataset.zone]));
      const num = String(i + 1);
      const name = quick ? num + " · " + quick.textContent : t("zoneName", [num]);
      const remove = () => changeZones(state.settings.dodge.safeZones.filter((z) => z.id !== zone.id));
      const box = document.createElement("button");
      box.type = "button";
      box.title = t("itemRemove", [name]);
      box.setAttribute("aria-label", box.title);
      if (zone.w >= 0.05 && zone.h >= 0.09) box.textContent = num;
      box.addEventListener("click", remove);
      positionZone(box, zone);
      boxes.push(box);
      return removableItem(name, Math.round(zone.w * 100) + "% × " + Math.round(zone.h * 100) + "%", remove);
    });
    byId("zoneLayer").replaceChildren(...boxes);
    byId("zoneList").replaceChildren(...rows);
  }

  for (const button of zoneButtons) button.addEventListener("click", () => addZone(quickZones[button.dataset.zone]));
  byId("clearZones").addEventListener("click", () => changeZones([]));

  function zonePoint(e) {
    const rect = zoneScreen.getBoundingClientRect();
    const unit = (n) => Math.min(1, Math.max(0, n));
    return { x: unit((e.clientX - rect.left) / rect.width), y: unit((e.clientY - rect.top) / rect.height) };
  }

  function drawnZone(e) {
    const end = zonePoint(e);
    return {
      x: Math.min(zoneDrag.x, end.x), y: Math.min(zoneDrag.y, end.y),
      w: Math.abs(zoneDrag.x - end.x), h: Math.abs(zoneDrag.y - end.y),
    };
  }

  zoneScreen.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !e.isPrimary || e.target.closest("button")) return;
    if (state.settings.dodge.safeZones.length >= Settings.MAX_ZONES) return feedback("zoneStatus", t("zoneFull"), true);
    zoneScreen.setPointerCapture(e.pointerId);
    zoneDrag = { ...zonePoint(e), pointerId: e.pointerId };
    feedback("zoneStatus");
  });
  zoneScreen.addEventListener("pointermove", (e) => {
    if (e.pointerId !== zoneDrag?.pointerId) return;
    zoneDraft.hidden = false;
    positionZone(zoneDraft, drawnZone(e));
  });
  function cancelZoneDrag() {
    zoneDrag = null;
    zoneDraft.hidden = true;
  }
  zoneScreen.addEventListener("lostpointercapture", cancelZoneDrag);
  zoneScreen.addEventListener("pointercancel", cancelZoneDrag);
  zoneScreen.addEventListener("pointerup", (e) => {
    if (e.pointerId !== zoneDrag?.pointerId) return;
    const zone = drawnZone(e);
    cancelZoneDrag();
    if (zone.w < 0.02 || zone.h < 0.02) return feedback("zoneStatus", t("zoneTooSmall"), true);
    addZone(zone);
  });

  function renderDiagnostics() {
    const { engine, diagnostics, settings } = state;
    const { connected, protocolMismatch, engineVersion, hotkeyErrors, activeProfile } = engine;
    const { pipCount, boundPipCount } = diagnostics;
    const unknown = t("diagUnknown");
    const row = (id, status, value) => {
      const field = byId(id);
      field.parentElement.dataset.status = status;
      field.textContent = value;
    };
    const denied = engine.errorReason === "forbidden";
    const offline = !settings.enabled ? t("badgeOff") : denied ? t("diagDenied") : t("diagOffline");
    row("diagEngine", connected ? "ok" : settings.enabled ? "error" : "warn",
      connected ? [t("engineConnected"), engineVersion].filter(Boolean).join(" · ") : offline);
    row("diagProtocol", protocolMismatch ? "error" : connected ? "ok" : "warn",
      protocolMismatch ? t("diagMismatch") : connected ? t("diagOk") : unknown);
    row("diagBindings", boundPipCount === pipCount ? "ok" : "warn", boundPipCount + " / " + pipCount);
    row("diagHotkeys", !connected || hotkeyErrors.length ? "warn" : "ok",
      !connected ? unknown : hotkeyErrors.length ? hotkeyErrors.join(", ") : t("diagOk"));
    const rule = settings.autoProfiles.rules.find((r) => r.id === activeProfile?.ruleId);
    const active = settings.autoProfiles.enabled && connected && activeProfile;
    row("diagProfile", connected ? "ok" : "warn", active ?
      [rule?.process, presetName(active.preset)].filter(Boolean).join(" · ") :
      !settings.autoProfiles.enabled ? t("badgeOff") : connected ? t("diagNone") : unknown);
    byId("diagReconnect").disabled = !settings.enabled;
    byId("diagRebind").disabled = !connected || boundPipCount >= pipCount;
  }

  // Never serialize the state, PiP records, app names, rule IDs, or free-form error strings.
  function clipboardDiagnostics() {
    const { engine, diagnostics, settings } = state;
    const version = (value) => typeof value === "string" && /^\d+(?:\.\d+){0,3}$/.test(value) ? value : null;
    const preset = engine.activeProfile?.preset;
    return {
      extensionVersion: version(diagnostics.extensionVersion),
      engine: {
        connected: Boolean(engine.connected),
        installed: Boolean(engine.installed),
        engineVersion: version(engine.engineVersion),
        elevated: typeof engine.elevated === "boolean" ? engine.elevated : null,
        protocolMismatch: Boolean(engine.protocolMismatch),
        errorReason: ["forbidden", "missing", "protocol_mismatch"].includes(engine.errorReason) ? engine.errorReason : null,
        hotkeyErrors: engine.hotkeyErrors.filter(Settings.isValidHotkey).map((key) => Settings.normalizeHotkey(key).combo),
        activeProfile: typeof preset === "string" && (preset === "hide" || Object.hasOwn(Settings.PRESETS, preset)) ? preset : null,
      },
      pipCount: Number.isSafeInteger(diagnostics.pipCount) ? diagnostics.pipCount : 0,
      boundPipCount: Number.isSafeInteger(diagnostics.boundPipCount) ? diagnostics.boundPipCount : 0,
      safeZoneCount: settings.dodge.safeZones.length,
      autoProfileCount: settings.autoProfiles.enabled ? settings.autoProfiles.rules.length : 0,
    };
  }

  let diagnosticRead = 0;
  async function refreshDiagnostics() {
    const read = ++diagnosticRead;
    const result = await send({ type: "GET_STATE" }).catch(() => null);
    if (!result?.diagnostics || read !== diagnosticRead) return;
    state.diagnostics = result.diagnostics;
    state.engine = { ...DEFAULT_ENGINE, ...result.diagnostics.engine };
    render();
  }

  els.modeBadge.addEventListener("click", () => {
    const details = byId("diagDetails");
    details.open = true;
    details.querySelector("summary").focus({ preventScroll: true });
    details.scrollIntoView({ block: "nearest" });
  });
  byId("diagDetails").addEventListener("toggle", (e) => {
    els.modeBadge.setAttribute("aria-expanded", String(e.target.open));
    if (e.target.open) refreshDiagnostics();
  });
  byId("diagReconnect").addEventListener("click", async () => {
    feedback("diagStatus", t("diagConnecting"));
    await send({ type: "RECONNECT_ENGINE" }).catch(() => null);
    await refreshDiagnostics();
    feedback("diagStatus");
  });
  byId("diagRebind").addEventListener("click", async () => {
    const res = await send({ type: "REBIND_PIPS" }).catch(() => null);
    feedback("diagStatus", res?.ok ? t("diagRetryCount", [String(res.count)]) : t("diagOffline"), !res?.ok);
    await refreshDiagnostics();
  });
  byId("diagCopy").addEventListener("click", async () => {
    try {
      const safeDiag = clipboardDiagnostics();
      await navigator.clipboard.writeText(JSON.stringify(safeDiag, null, 2));
      feedback("diagStatus", t("diagCopied"));
    } catch {
      feedback("diagStatus", t("diagCopyFailed"), true);
    }
  });

  async function applyPatch(partial) {
    const local = Settings.patch(state.settings, partial);
    if (local.ok) {
      state.settings = local.settings;
      render();
    }
    pendingPatches++;
    const res = await send({ type: "PATCH_SETTINGS", patch: partial }).finally(() => pendingPatches--);
    if (!pendingPatches && res?.settings) {
      state.settings = Settings.merge(res.settings);
      render();
    }
    return Boolean(res?.ok);
  }

  async function applyIntent(intent) {
    const res = await send({ type: "INTENT", intent });
    if (res?.settings) {
      state.settings = Settings.merge(res.settings);
      render();
    }
  }

  els.enabled?.addEventListener("change", () => applyPatch({ enabled: els.enabled.checked }));
  els.clickThrough.addEventListener("change", () => applyIntent("TOGGLE_CLICK_THROUGH"));
  els.dodgeEnabled.addEventListener("change", () => applyIntent("TOGGLE_DODGE"));
  els.peekEnabled?.addEventListener("change", () => applyPatch({ peek: { enabled: els.peekEnabled.checked } }));
  els.mediaEnabled?.addEventListener("change", () => applyPatch({ media: { enabled: els.mediaEnabled.checked } }));
  els.showChat?.addEventListener("change", () => applyPatch({ showChat: els.showChat.checked }));
  els.allSites.addEventListener("change", async () => {
    const want = els.allSites.checked;
    if (want && chrome.permissions?.request) {
      try {
        const granted = await chrome.permissions.request({ origins: ALL_SITES_ORIGINS });
        state.allSitesGranted = Boolean(granted);
        if (!granted) {
          els.allSites.checked = false;
          render();
          return;
        }
      } catch {
        await refreshAllSitesPerm();
      }
    }
    await applyPatch({ allSites: want });
  });
  els.allSitesHint?.parentElement?.parentElement?.addEventListener("click", async (e) => {
    if (e.target === els.allSites) return;
    if (state.settings.allSites && !state.allSitesGranted && chrome.permissions?.request) {
      e.preventDefault();
      try {
        const granted = await chrome.permissions.request({ origins: ALL_SITES_ORIGINS });
        state.allSitesGranted = Boolean(granted);
        render();
        if (granted) await applyPatch({ allSites: true });
      } catch {}
    }
  });

  els.opacity.addEventListener("input", () => {
    const val = Number(els.opacity.value);
    showOpacity(val);
    const local = Settings.patch(state.settings, { opacity: val / 100 });
    if (local.ok) state.settings = local.settings;
    renderPresets();
    clearTimeout(opacityTimer);
    opacityTimer = setTimeout(() => {
      send({ type: "PATCH_SETTINGS", patch: { opacity: val / 100 } });
    }, 80);
  });

  els.toggleMute.addEventListener("click", () => applyIntent("TOGGLE_MUTE"));

  for (const input of els.corners) {
    input.addEventListener("change", () => {
      const corner = input.dataset.corner;
      const current = state.settings.dodge.allowed;
      const nextAllowed = input.checked
        ? Settings.CORNERS.filter((c) => current.includes(c) || c === corner)
        : current.filter((c) => c !== corner);
      applyPatch({ dodge: { allowed: nextAllowed } });
    });
  }

  els.home.addEventListener("change", () => applyPatch({ dodge: { home: els.home.value } }));
  els.axis.addEventListener("change", () => applyPatch({ dodge: { axis: els.axis.value } }));
  els.style.addEventListener("change", () => applyPatch({ dodge: { style: els.style.value } }));
  els.autoReturn.addEventListener("change", () => applyPatch({ dodge: { autoReturn: els.autoReturn.checked } }));
  els.peekKey?.addEventListener("change", () => applyPatch({ peek: { key: els.peekKey.value } }));
  els.peekIdleOpacity?.addEventListener("change", () =>
    applyPatch({ peek: { idleOpacity: Number(els.peekIdleOpacity.value) } }),
  );
  els.peekActiveOpacity?.addEventListener("change", () =>
    applyPatch({ peek: { activeOpacity: Number(els.peekActiveOpacity.value) } }),
  );
  els.seekSec?.addEventListener("change", () => applyPatch({ media: { seekSec: Number(els.seekSec.value) } }));
  els.wheelVolume?.addEventListener("change", () =>
    applyPatch({ media: { wheelVolume: els.wheelVolume.checked } }),
  );
  els.autoAdvanceShorts?.addEventListener("change", () =>
    applyPatch({ media: { autoAdvanceShorts: els.autoAdvanceShorts.checked } }),
  );
  els.hold.addEventListener("change", () => applyPatch({ hotkeys: { hold: els.hold.value } }));

  for (const btn of els.hotkeyBtns) {
    btn.addEventListener("click", () => {
      const key = btn.dataset.hotkey;
      recordingTarget = recordingTarget === key ? null : key;
      render();
    });
  }

  window.addEventListener("keydown", (e) => {
    if (!recordingTarget) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") {
      recordingTarget = null;
      render();
      return;
    }
    const combo = Settings.formatKeyEvent(e);
    if (!combo) return;
    const target = recordingTarget;
    recordingTarget = null;
    applyPatch({ hotkeys: { [target]: combo } });
  }, true);

  els.resetHotkeys?.addEventListener("click", () => {
    recordingTarget = null;
    applyPatch({ hotkeys: { ...Settings.DEFAULTS.hotkeys } });
  });

  function hideReviewPrompt() {
    reviewPrompt.visible = false;
    render();
  }

  els.reviewDismiss.addEventListener("click", hideReviewPrompt);
  els.reviewAction.addEventListener("click", async () => {
    if (!reviewPrompt.visible) return;
    hideReviewPrompt();
    const { url } = reviewPrompt;
    if (typeof url !== "string" || !url.startsWith("https://") || /\s/.test(url)) return;
    try {
      const target = new URL(url);
      if (target.hostname.includes("%")) return;
      await chrome.tabs.create({ url: target.href });
    } catch {}
  });

  els.engineBanner.addEventListener("click", async () => {
    const res = await send({ type: "RECONNECT_ENGINE" });
    if (res?.engine) {
      state.engine = { ...DEFAULT_ENGINE, ...res.engine };
      render();
    }
    setTimeout(() => {
      if (!state.engine.connected) chrome.tabs.create({ url: chrome.runtime.getURL("guide/guide.html#engineCard") });
    }, 800);
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "PROFILE_PRESET_CHANGED") refreshDiagnostics();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings && !pendingPatches) {
      state.settings = Settings.merge(changes.settings.newValue);
      render();
    }
    if (area !== "session") return;
    if (changes.pip) {
      const sessions = Object.values(changes.pip.newValue ?? {});
      state.diagnostics.pipCount = sessions.length;
      state.diagnostics.boundPipCount = sessions.filter((p) => p.bound === true).length;
      renderDiagnostics();
    }
    if (changes.engine) {
      const nextEngine = changes.engine.newValue ?? {};
      state.engine = {
        ...DEFAULT_ENGINE,
        ...nextEngine,
        activeProfile: nextEngine.connected ? state.engine.activeProfile : null,
        installed: Boolean(nextEngine.connected || nextEngine.installed),
      };
      render();
    }
  });

  send({ type: "GET_STATE" }).then(async (res) => {
    if (!res) return;
    if (res.diagnostics) state.diagnostics = res.diagnostics;
    state.settings = Settings.merge(res.settings);
    const nextEngine = res.engine ?? {};
    state.engine = {
      ...DEFAULT_ENGINE,
      ...nextEngine,
      installed: Boolean(nextEngine.connected || nextEngine.installed),
    };
    if (typeof res.allSitesGranted === "boolean") {
      state.allSitesGranted = res.allSitesGranted;
    } else {
      await refreshAllSitesPerm();
    }
    render();

    const prompt = await send({ type: "CONSUME_REVIEW_PROMPT" }).catch(() => null);
    if (prompt?.show && prompt.reviewUrl) {
      reviewPrompt = { visible: true, url: prompt.reviewUrl };
      render();
    }
  });

  chrome.permissions?.onAdded?.addListener(async () => {
    await refreshAllSitesPerm();
    render();
  });
  chrome.permissions?.onRemoved?.addListener(async () => {
    await refreshAllSitesPerm();
    render();
  });
})();
