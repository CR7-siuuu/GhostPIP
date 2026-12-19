(() => {
  "use strict";

  const { CORNERS, isValidDodge } = globalThis.GhostPiPSettings;

  const isTop = (corner) => corner[0] === "T";
  const isLeft = (corner) => corner[1] === "L";

  const REACHABLE = {
    free: () => true,
    vertical: (from, to) => isLeft(from) === isLeft(to),
    horizontal: (from, to) => isTop(from) === isTop(to),
  };

  function cornerRect(corner, size, area, inset) {
    const l = isLeft(corner) ? area.l + inset : area.r - inset - size.w;
    const t = isTop(corner) ? area.t + inset : area.b - inset - size.h;
    return { l, t, r: l + size.w, b: t + size.h };
  }

  function nearestCorner(rect, area) {
    const top = rect.t + rect.b <= area.t + area.b;
    const left = rect.l + rect.r <= area.l + area.r;
    return (top ? "T" : "B") + (left ? "L" : "R");
  }

  function initialState(corner) {
    return { corner, hoverSince: null, lastMoveAt: -Infinity, outsideHomeSince: null, faded: false };
  }

  const containsWithMargin = (rect, margin, p) =>
    p.x >= rect.l - margin && p.x < rect.r + margin && p.y >= rect.t - margin && p.y < rect.b + margin;

  const nearAreaEdge = (p, area, d) =>
    p.x < area.l + d || p.x >= area.r - d || p.y < area.t + d || p.y >= area.b - d;

  const distSqToCenter = (rect, p) => {
    const dx = (rect.l + rect.r) / 2 - p.x;
    const dy = (rect.t + rect.b) / 2 - p.y;
    return dx * dx + dy * dy;
  };

  // Half-open rectangles may touch at an edge. Offsets slide along a reachable
  // screen edge, including past adjacent blockers, without changing the axis.
  const overlaps = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
  const blocked = (rect, list) => list?.some((b) => overlaps(rect, b)) ?? false;

  function safeTarget(from, activeRect, input, cfg) {
    const { size, area, cursor, safeZones, obstacles } = input;
    const inset = cfg.edgeInsetPx;
    const origin = cursor ?? { x: (activeRect.l + activeRect.r) / 2, y: (activeRect.t + activeRect.b) / 2 };
    let best = null;
    let bestDist = -1;
    function consider(corner, rect, offset) {
      if (rect.l < area.l + inset || rect.t < area.t + inset ||
          rect.r > area.r - inset || rect.b > area.b - inset ||
          (cursor && containsWithMargin(rect, cfg.marginPx, cursor)) ||
          blocked(rect, safeZones) || blocked(rect, obstacles)) return;
      const dist = distSqToCenter(rect, origin);
      if (dist > bestDist) {
        best = { corner, targetRect: offset ? rect : null };
        bestDist = dist;
      }
    }
    const corners = CORNERS.filter((c) => cfg.allowed.includes(c) && REACHABLE[cfg.axis](from, c));
    for (const c of corners) consider(c, cornerRect(c, size, area, inset), false);
    if (best) return best;
    for (const c of corners) {
      const anchor = cornerRect(c, size, area, inset);
      const slot = (l, t) => consider(c, { l, t, r: l + size.w, b: t + size.h }, true);
      for (const list of [safeZones, obstacles]) {
        for (const b of list ?? []) {
          if (cfg.axis !== "horizontal" && anchor.l < b.r && b.l < anchor.r) {
            slot(anchor.l, b.t - size.h);
            slot(anchor.l, b.b);
          }
          if (cfg.axis !== "vertical" && anchor.t < b.b && b.t < anchor.b) {
            slot(b.l - size.w, anchor.t);
            slot(b.r, anchor.t);
          }
        }
      }
    }
    return best;
  }

  function step(state, input, cfg) {
    const { now, cursor, size, area, rect } = input;
    const s = { ...state };
    const rectOf = (corner) => cornerRect(corner, size, area, cfg.edgeInsetPx);
    const activeRect = rect ?? rectOf(s.corner);
    const covers = (corner) => containsWithMargin(rectOf(corner), cfg.marginPx, cursor);
    const coversActive = () => containsWithMargin(activeRect, cfg.marginPx, cursor);

    const stay = () => ({ state: s, action: { type: "stay" } });
    const fade = (on) => {
      s.faded = on;
      return { state: s, action: { type: "fade", on } };
    };
    const moveTo = (corner, targetRect = null) => {
      s.corner = corner;
      s.lastMoveAt = now;
      s.hoverSince = null;
      s.outsideHomeSince = null;
      s.faded = false;
      if (targetRect) {
        s.offset = true;
        return { state: s, action: { type: "move", corner, targetRect } };
      }
      delete s.offset;
      return { state: s, action: { type: "move", corner } };
    };

    if (!cfg.enabled) {
      s.hoverSince = null;
      return s.faded ? fade(false) : stay();
    }
    const cooledDown = now - s.lastMoveAt >= cfg.cooldownMs;
    const protectedOverlap = cfg.style === "move" && cooledDown && !input.customPos &&
      (blocked(activeRect, input.safeZones) || blocked(activeRect, input.obstacles));
    if (protectedOverlap) {
      const best = safeTarget(s.corner, activeRect, input, cfg);
      if (best) return moveTo(best.corner, best.targetRect);
    }
    if (cursor === null || input.avoidOnly) {
      s.hoverSince = null;
      return s.faded ? fade(false) : stay();
    }
    if (cfg.ignoreScreenEdgePx > 0 && nearAreaEdge(cursor, area, cfg.ignoreScreenEdgePx)) {
      s.hoverSince = null;
      return s.faded && !coversActive() ? fade(false) : stay();
    }

    if (coversActive()) {
      s.hoverSince ??= now;
      if (now - s.hoverSince < cfg.hoverDelayMs || !cooledDown) return stay();
      if (cfg.style === "move" && (input.safeZones?.length || input.obstacles?.length)) {
        if (!protectedOverlap) {
          const best = safeTarget(s.corner, activeRect, input, cfg);
          if (best) return moveTo(best.corner, best.targetRect);
        }
      } else if (cfg.style === "move") {
        let best = null;
        let bestDist = -1;
        for (const c of CORNERS) {
          if (c === s.corner || !cfg.allowed.includes(c) || !REACHABLE[cfg.axis](s.corner, c) || covers(c)) continue;
          const d = distSqToCenter(rectOf(c), cursor);
          if (d > bestDist) {
            best = c;
            bestDist = d;
          }
        }
        if (best !== null) return moveTo(best);
      }
      return s.faded ? stay() : fade(true);
    }

    s.hoverSince = null;
    if (s.faded) return fade(false);

    if (!cfg.autoReturn || (s.corner === cfg.home && !s.offset) || !cfg.allowed.includes(cfg.home) || !cooledDown) return stay();
    if (covers(cfg.home) || blocked(rectOf(cfg.home), input.safeZones) || blocked(rectOf(cfg.home), input.obstacles)) {
      s.outsideHomeSince = null;
      return stay();
    }
    s.outsideHomeSince ??= now;
    return now - s.outsideHomeSince >= cfg.returnDelayMs ? moveTo(cfg.home) : stay();
  }

  globalThis.GhostPiPDodge = Object.freeze({
    CORNERS,
    isValidDodge,
    cornerRect,
    nearestCorner,
    initialState,
    step,
  });
})();
