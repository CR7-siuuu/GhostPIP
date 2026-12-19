// Only mark embedded chats. SOOP uses the same path for broadcasts and chat popouts.
if (window.top !== window) {
  const isSoop = location.hostname === "play.sooplive.com" || location.hostname === "play.sooplive.co.kr";
  if (!isSoop || new URLSearchParams(location.search).get("vtype") === "chat") {
    document.documentElement.setAttribute("data-ghostpip-embed", "");
  }
}
