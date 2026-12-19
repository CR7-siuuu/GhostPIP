(() => {
  "use strict";

  const Protocol = globalThis.GhostPiPProtocol;
  const Subtitles = globalThis.GhostPiPSubtitles;
  const boostVideoSdp = Protocol.boostVideoSdp;

  function createMediaSender(video, {
    onSubtitle, canSkipAd, triggerSkipAd, getChatUrl, isLiveHint, allowSeek, getTabMuted, nav,
  } = {}) {
    const capCanvas = document.createElement("canvas");
    const capCtx = capCanvas.getContext("2d", { alpha: false });
    let alive = true;
    let senderPort = null;
    let receiversActive = false;
    let needsFrames = false;
    let keepAlivePc1 = null;
    let keepAlivePc2 = null;
    let keepAliveSink = null;
    let keepAliveTracks = [];
    let currentSubtitle = "";
    let lastMediaSentAt = 0;
    let lastMediaKey = "";
    const rtcPeers = new Map();
    // A new source may have no tracks until loadeddata. Keep receiver subscriptions across that gap.
    const rtcPortIds = new Set();
    let videoAc = new AbortController();

    function getMediaState() {
      const state = Protocol.readVideoMediaState(video, {
        isLiveHint: Boolean(isLiveHint?.()),
        allowSeek: allowSeek ? Boolean(allowSeek()) : true,
        tabMuted: Boolean(getTabMuted?.()),
      });
      return { ...state, nav: nav?.getState(), hasAd: Boolean(canSkipAd?.(video)) };
    }

    function pushMediaState(force = false, portId = null) {
      if (!alive || !senderPort) return;
      const now = performance.now();
      if (!force && now - lastMediaSentAt < 220) return;
      const state = getMediaState();
      const key = `${state.paused ? 1 : 0}|${Math.round(state.currentTime * 4)}|${Math.round((state.duration ?? -1) * 2)}|${Math.round(state.seekEnd)}|${Math.round(state.volume * 100)}|${state.muted ? 1 : 0}|${state.isLive ? 1 : 0}`;
      const mediaKey = key + "|" + state.hasAd + "|" + JSON.stringify(state.nav);
      if (!force && mediaKey === lastMediaKey) return;
      lastMediaSentAt = now;
      lastMediaKey = mediaKey;
      const msg = { type: "MEDIA_STATE", state };
      if (portId) msg.portId = portId;
      try {
        senderPort.postMessage(msg);
      } catch {}
    }

    function stopRtcPeer(portId) {
      const entry = rtcPeers.get(portId);
      if (!entry) return;
      rtcPeers.delete(portId);
      try {
        entry.pc.close();
      } catch {}
      try {
        entry.track.stop();
      } catch {}
    }

    function stopAllRtcPeers() {
      for (const portId of [...rtcPeers.keys()]) stopRtcPeer(portId);
    }

    function stopKeepAlive() {
      stopAllRtcPeers();
      if (keepAlivePc1) {
        keepAlivePc1.close();
        keepAlivePc1 = null;
      }
      if (keepAlivePc2) {
        keepAlivePc2.close();
        keepAlivePc2 = null;
      }
      if (keepAliveSink) {
        keepAliveSink.srcObject = null;
        keepAliveSink = null;
      }
      for (const tr of keepAliveTracks) tr.stop();
      keepAliveTracks = [];
    }

    // Chromium's WebMediaPlayerImpl suspends the video decoder when a tab is hidden unless an active
    // captureStream() WebRTC sink is attached while the tab is still visible.
    async function startKeepAlive() {
      stopKeepAlive();
      if (!alive || video.mediaKeys) return;
      try {
        const stream = video.captureStream();
        for (const tr of stream.getAudioTracks()) tr.stop();
        keepAliveTracks = stream.getVideoTracks();
        if (!keepAliveTracks.length) return;
        for (const tr of keepAliveTracks) tr.contentHint = "detail";
        const pc1 = new RTCPeerConnection();
        const pc2 = new RTCPeerConnection();
        keepAlivePc1 = pc1;
        keepAlivePc2 = pc2;
        pc1.onicecandidate = (e) => e.candidate && pc2.addIceCandidate(e.candidate).catch(() => {});
        pc2.onicecandidate = (e) => e.candidate && pc1.addIceCandidate(e.candidate).catch(() => {});
        const sink = document.createElement("video");
        sink.muted = true;
        sink.playsInline = true;
        keepAliveSink = sink;
        pc2.ontrack = (e) => {
          sink.srcObject = e.streams[0] ?? new MediaStream([e.track]);
          sink.play().catch(() => {});
        };
        for (const tr of keepAliveTracks) pc1.addTrack(tr, stream);
        const offer = await pc1.createOffer();
        await pc1.setLocalDescription(offer);
        await pc2.setRemoteDescription(offer);
        const answer = await pc2.createAnswer();
        await pc2.setLocalDescription(answer);
        await pc1.setRemoteDescription(answer);
      } catch {}
    }

    async function startRtcSender(portId = 0) {
      stopRtcPeer(portId);
      if (!alive || !senderPort || video.mediaKeys) return;
      try {
        const baseTrack = keepAliveTracks[0];
        if (!baseTrack) return;
        const track = baseTrack.clone();
        track.contentHint = "detail";
        const pc = new RTCPeerConnection();
        rtcPeers.set(portId, { pc, track });
        pc.onicecandidate = (e) => {
          if (e.candidate && senderPort && rtcPeers.get(portId)?.pc === pc) {
            try {
              senderPort.postMessage({ type: "RTC_CANDIDATE", candidate: e.candidate.toJSON(), portId });
            } catch {}
          }
        };
        const stream = new MediaStream([track]);
        const sender = pc.addTrack(track, stream);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        try {
          const params = sender.getParameters();
          params.degradationPreference = "maintain-resolution";
          if (!params.encodings?.length) params.encodings = [{}];
          params.encodings[0].maxBitrate = 12_000_000;
          params.encodings[0].maxFramerate = 60;
          params.encodings[0].scaleResolutionDownBy = 1;
          await sender.setParameters(params);
        } catch {}
        if (rtcPeers.get(portId)?.pc === pc && senderPort) {
          senderPort.postMessage({ type: "RTC_OFFER", sdp: boostVideoSdp(pc.localDescription.sdp), portId });
          if (currentSubtitle) {
            senderPort.postMessage({ type: "SUBTITLE", text: currentSubtitle, portId });
          }
          pushMediaState(true, portId);
        }
      } catch {}
    }

    function snapshotFrame(targetW = 640) {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return null;
      const desiredW = Math.max(480, Math.min(1280, Number(targetW) || 640));
      const cw = Math.min(desiredW, vw);
      const ch = Math.max(1, Math.round((cw * vh) / vw));
      if (capCanvas.width !== cw || capCanvas.height !== ch) {
        capCanvas.width = cw;
        capCanvas.height = ch;
      }
      try {
        capCtx.drawImage(video, 0, 0, cw, ch);
        const dataUrl = capCanvas.toDataURL("image/jpeg", 0.88);
        return { type: "FRAME", dataUrl, vw, vh, hasAd: Boolean(canSkipAd?.(video)) };
      } catch {
        return null;
      }
    }

    function captureFrame(targetW, portId = null) {
      if (!alive || !senderPort || !needsFrames) return;
      const frame = snapshotFrame(targetW);
      if (frame) {
        if (portId) frame.portId = portId;
        try {
          senderPort.postMessage(frame);
        } catch {}
      }
    }

    function connectSender() {
      if (!alive || senderPort) return;
      try {
        const port = chrome.runtime.connect({ name: "ghostpip-sender" });
        senderPort = port;
        port.onMessage.addListener((msg) => {
          if (!alive || senderPort !== port) return;
          const portId = msg?.portId || 0;
          if (msg?.type === "PULL_FRAME") {
            captureFrame(msg.targetW, portId);
          } else if (msg?.type === "RTC_INIT") {
            rtcPortIds.add(portId);
            startRtcSender(portId);
          } else if (msg?.type === "RTC_ANSWER" && msg.sdp) {
            rtcPeers.get(portId)?.pc.setRemoteDescription({ type: "answer", sdp: boostVideoSdp(msg.sdp) }).catch(() => {});
          } else if (msg?.type === "RTC_CANDIDATE" && msg.candidate) {
            rtcPeers.get(portId)?.pc.addIceCandidate(msg.candidate).catch(() => {});
          } else if (msg?.type === "RTC_CLOSE") {
            rtcPortIds.delete(portId);
            stopRtcPeer(portId);
          } else if (msg?.type === "SKIP_AD") {
            triggerSkipAd?.(video);
          } else if (msg?.type === "RECEIVERS") {
            receiversActive = Boolean(msg.active);
            needsFrames = receiversActive && Boolean(msg.needsFrames);
            if (needsFrames) captureFrame(640);
            if (receiversActive) pushMediaState(true);
          }
        });
        port.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          if (senderPort === port) {
            senderPort = null;
            receiversActive = false;
            needsFrames = false;
            rtcPortIds.clear();
            stopAllRtcPeers();
          }
        });
        if (currentSubtitle) {
          try {
            port.postMessage({ type: "SUBTITLE", text: currentSubtitle });
          } catch {}
        }
        pushMediaState(true);
      } catch {}
    }

    const subObs = Subtitles?.observe?.(
      () => video,
      (text) => {
        currentSubtitle = text;
        onSubtitle?.(text);
        if (alive && senderPort) {
          try {
            senderPort.postMessage({ type: "SUBTITLE", text });
          } catch {}
        }
      },
    );

    const onLoadedData = () => {
      if (!alive) return;
      nav?.reset();
      // Capture happens synchronously before the keep-alive peer negotiates its connection.
      startKeepAlive();
      for (const pid of rtcPortIds) startRtcSender(pid);
      subObs?.refresh?.();
      pushMediaState(true);
    };
    const IMMEDIATE_EVENTS = ["play", "pause", "volumechange", "durationchange", "seeked", "loadedmetadata", "ended"];
    const THROTTLED_EVENTS = ["timeupdate", "progress"];
    function bindVideo() {
      const options = { signal: videoAc.signal };
      const onMediaEvent = (e) => {
        nav?.checkAutoAdvance();
        pushMediaState(IMMEDIATE_EVENTS.includes(e.type));
      };
      for (const ev of [...IMMEDIATE_EVENTS, ...THROTTLED_EVENTS]) video.addEventListener(ev, onMediaEvent, options);
      video.addEventListener("loadeddata", onLoadedData, options);
    }

    function rebindVideo(nextVideo) {
      if (!alive || !nextVideo?.isConnected) return;
      videoAc.abort();
      videoAc = new AbortController();
      video = nextVideo;
      bindVideo();
      onLoadedData();
    }

    bindVideo();
    startKeepAlive();
    connectSender();

    const frameWarmTimer = setInterval(() => {
      if (alive && senderPort && receiversActive) {
        if (needsFrames) captureFrame(640);
        pushMediaState(false);
      }
    }, 220);

    function querySource() {
      connectSender();
      const vw = video.videoWidth || 0;
      const vh = video.videoHeight || 0;
      const ratio = vw > 0 && vh > 0 ? vh / vw : 9 / 16;
      return {
        ok: true,
        ratio,
        vw,
        vh,
        chatUrl: getChatUrl?.() ?? null,
        frame: snapshotFrame(640),
        subtitle: currentSubtitle,
        mediaState: getMediaState(),
      };
    }

    function stop() {
      if (!alive) return;
      alive = false;
      clearInterval(frameWarmTimer);
      subObs?.stop?.();
      videoAc.abort();
      rtcPortIds.clear();
      if (senderPort) {
        try {
          senderPort.disconnect();
        } catch {}
        senderPort = null;
      }
      stopKeepAlive();
    }

    return {
      connectSender,
      querySource,
      snapshotFrame,
      getSubtitle: () => currentSubtitle,
      getMediaState,
      rebindVideo,
      showHud(text) {
        try {
          senderPort?.postMessage({ type: "MEDIA_HUD", text });
        } catch {}
      },
      pushMediaState: () => pushMediaState(true),
      stop,
    };
  }

  globalThis.GhostPiPRelay = Object.freeze({
    boostVideoSdp,
    createMediaSender,
  });
})();
