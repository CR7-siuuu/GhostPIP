(() => {
  "use strict";

  if (window.top === window) return;
  if (new URLSearchParams(location.search).get("vtype") !== "chat") return;

  // SOOP's popup borrows the broadcast tab's chat controller. Only pass the window
  // reference here: the frame's inline script hasn't set document.domain yet.
  let src;
  try {
    src = window.parent?.opener;
    if (!src) return;
    Object.defineProperty(window, "opener", { value: src, configurable: true, writable: true });
  } catch {
    return;
  }

  // SOOP wires its own close handler only for popups opened with window.open().
  let restored = false;
  function restore() {
    if (restored) return;
    restored = true;
    try {
      const ctrl = src.liveView?.controller;
      if (ctrl?.oChatPopupContainer && window.liveView && ctrl.oChatPopupContainer === window.liveView.Chat) {
        ctrl.setChatPopupMode();
      }
      if (window.liveView && src.popChat === window.liveView) {
        src.popChat = null;
        src.onbeforeunload = null;
      }
    } catch {
      // The broadcast tab may have closed or navigated away.
    }
  }
  window.addEventListener("pagehide", restore, { once: true });
  window.addEventListener("unload", restore, { once: true });
})();
