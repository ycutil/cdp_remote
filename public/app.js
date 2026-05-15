const tokenInput = document.querySelector("#token");
const connectButton = document.querySelector("#connect");
const urlInput = document.querySelector("#url");
const goButton = document.querySelector("#go");
const reloadButton = document.querySelector("#reload");
const fullscreenButton = document.querySelector("#fullscreen");
const statusLabel = document.querySelector("#status");
const stage = document.querySelector("#stage");
const video = document.querySelector("#screen-video");
const canvas = document.querySelector("#screen");
const context = canvas.getContext("2d", { alpha: false });

let socket = null;
let rtcPeer = null;
const pendingRtcCandidates = [];
let rtcActive = false;
let rtcTimeout = null;
let connected = false;
let remoteWidth = 1280;
let remoteHeight = 720;
let latestImage = null;
let frameRect = { x: 0, y: 0, width: 1280, height: 720 };
let lastMoveSent = 0;
let frameSequence = 0;
let forceNextScreencast = false;
let decodingFrame = false;
let pendingBinaryFrame = null;

const query = new URLSearchParams(location.search);
let fitMode = query.get("fit") || "stretch";
const viewportMode = query.get("viewport") || "canvas";
const reloadOnSync = query.get("reload") === "1";
const qualityMode = query.get("quality") || "";
const streamMode = query.get("stream") || "canvas";
const requestedDpr = Number(query.get("dpr") || "");
const requestedFps = Number(query.get("fps") || "");
const pointerMoveIntervalMs = Number(query.get("inputInterval") || 24);
let urlToken = query.get("token");
if (urlToken && urlToken.includes("?")) {
  const [cleanToken, extraQuery] = urlToken.split("?", 2);
  const extraParams = new URLSearchParams(extraQuery);
  urlToken = cleanToken;
  fitMode = extraParams.get("fit") || fitMode;
}

if (urlToken) {
  tokenInput.value = urlToken;
  localStorage.setItem("brave-control-token", urlToken);
} else {
  tokenInput.value = localStorage.getItem("brave-control-token") || "";
}

const showControls = query.get("controls") === "1" || !tokenInput.value;
document.body.classList.toggle("controls", showControls);

setStatus("Idle");
drawEmpty();

function setStatus(text, isError = false) {
  statusLabel.textContent = text;
  statusLabel.classList.toggle("error", isError);
}

function drawEmpty() {
  resizeCanvas();
  context.fillStyle = "#050607";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#8f98a3";
  context.font = `${Math.max(14, 16 * window.devicePixelRatio)}px system-ui, sans-serif`;
  context.textAlign = "center";
  context.fillText("Disconnected", canvas.width / 2, canvas.height / 2);
}

function websocketUrl() {
  const token = tokenInput.value.trim();
  localStorage.setItem("brave-control-token", token);
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}/ws?token=${encodeURIComponent(token)}`;
}

function connect() {
  if (socket) socket.close();
  closeRtc();

  setStatus("Connecting");
  socket = new WebSocket(websocketUrl());
  socket.binaryType = "arraybuffer";
  socket.addEventListener("open", () => {
    connected = true;
    connectButton.textContent = "Disconnect";
    connectButton.classList.add("primary");
    canvas.focus();
    setStatus("Connected");
    send({ type: "role", role: "viewer", streamMode });
    sendViewport();
  });

  socket.addEventListener("close", () => {
    connected = false;
    connectButton.textContent = "Connect";
    connectButton.classList.remove("primary");
    closeRtc();
    setStatus("Disconnected");
  });

  socket.addEventListener("error", () => {
    setStatus("Connection error", true);
  });

  socket.addEventListener("message", async (event) => {
    if (typeof event.data === "string") {
      handleMessage(JSON.parse(event.data));
      return;
    }

    await handleBinaryFrame(event.data);
  });
}

function disconnect() {
  if (socket) socket.close();
  socket = null;
}

function send(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify(message));
}

function handleMessage(message) {
  if (message.type === "hello") {
    remoteWidth = message.width || remoteWidth;
    remoteHeight = message.height || remoteHeight;
    return;
  }

  if (message.type === "rtc-offer") {
    acceptRtcOffer(message).catch((error) => {
      setStatus(error.message, true);
      closeRtc();
      sendViewport();
    });
    return;
  }

  if (message.type === "rtc-candidate") {
    if (rtcPeer && message.candidate) {
      if (rtcPeer.remoteDescription) {
        rtcPeer.addIceCandidate(message.candidate).catch(() => {});
      } else {
        pendingRtcCandidates.push(message.candidate);
      }
    }
    return;
  }

  if (message.type === "rtc-host-disconnected") {
    closeRtc();
    sendViewport();
    return;
  }

  if (message.type === "rtc-meta") {
    remoteWidth = message.width || remoteWidth;
    remoteHeight = message.height || remoteHeight;
    return;
  }

  if (message.type === "status") {
    setStatus(message.message || message.state || "Ready");
    return;
  }

  if (message.type === "error") {
    setStatus(message.message || "Error", true);
    return;
  }

  if (message.type === "frame") {
    drawFrame(message);
  }
}

function rtcConfig() {
  return {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
    ],
  };
}

async function acceptRtcOffer(message) {
  closeRtc();

  rtcPeer = new RTCPeerConnection(rtcConfig());
  setStatus("WebRTC connecting");

  rtcTimeout = setTimeout(() => {
    if (rtcActive) return;
    setStatus("WebRTC fallback");
    closeRtc();
    forceNextScreencast = true;
    sendViewport();
  }, 7000);

  rtcPeer.addEventListener("track", (event) => {
    const [stream] = event.streams;
    video.srcObject = stream;
    video.play().catch(() => {});

    video.onloadedmetadata = () => {
      rtcActive = true;
      if (rtcTimeout) clearTimeout(rtcTimeout);
      rtcTimeout = null;
      document.body.classList.add("rtc");
      setStatus("WebRTC");
      send({ type: "rtc-active" });
    };
  });

  rtcPeer.addEventListener("icecandidate", (event) => {
    if (!event.candidate) return;
    send({
      type: "rtc-viewer-candidate",
      peerId: message.peerId,
      candidate: event.candidate,
    });
  });

  rtcPeer.addEventListener("connectionstatechange", () => {
    if (!rtcPeer) return;
    if (
      rtcPeer.connectionState === "failed"
      || rtcPeer.connectionState === "closed"
      || rtcPeer.connectionState === "disconnected"
    ) {
      closeRtc();
      forceNextScreencast = true;
      sendViewport();
    }
  });

  await rtcPeer.setRemoteDescription(message.offer);
  while (pendingRtcCandidates.length > 0) {
    await rtcPeer.addIceCandidate(pendingRtcCandidates.shift()).catch(() => {});
  }
  const answer = await rtcPeer.createAnswer();
  await rtcPeer.setLocalDescription(answer);

  send({
    type: "rtc-answer",
    peerId: message.peerId,
    answer,
  });
}

function closeRtc() {
  if (rtcTimeout) clearTimeout(rtcTimeout);
  rtcTimeout = null;

  if (rtcActive) {
    send({ type: "rtc-inactive" });
  }
  rtcActive = false;

  document.body.classList.remove("rtc");
  video.srcObject = null;

  if (rtcPeer) {
    rtcPeer.close();
    rtcPeer = null;
  }

  pendingRtcCandidates.length = 0;
}

function setLatestImage(image) {
  if (latestImage && typeof latestImage.close === "function") {
    latestImage.close();
  }

  latestImage = image;
  renderLatestFrame();
}

function drawFrame(frame) {
  remoteWidth = frame.width || remoteWidth;
  remoteHeight = frame.height || remoteHeight;

  const image = new Image();
  image.addEventListener("load", () => {
    setLatestImage(image);
  }, { once: true });
  image.src = `data:image/jpeg;base64,${frame.data}`;
}

async function handleBinaryFrame(data) {
  if (decodingFrame) {
    pendingBinaryFrame = data;
    return;
  }

  decodingFrame = true;
  try {
    await decodeBinaryFrame(data);
  } finally {
    decodingFrame = false;
    if (pendingBinaryFrame) {
      const nextFrame = pendingBinaryFrame;
      pendingBinaryFrame = null;
      handleBinaryFrame(nextFrame);
    }
  }
}

async function decodeBinaryFrame(data) {
  const buffer = data instanceof ArrayBuffer ? data : await data.arrayBuffer();
  const view = new DataView(buffer);
  const metaLength = view.getUint32(0);
  const metaBytes = new Uint8Array(buffer, 4, metaLength);
  const imageBytes = new Uint8Array(buffer, 4 + metaLength);
  const meta = JSON.parse(new TextDecoder().decode(metaBytes));

  remoteWidth = meta.width || remoteWidth;
  remoteHeight = meta.height || remoteHeight;

  const sequence = ++frameSequence;
  const blob = new Blob([imageBytes], { type: "image/jpeg" });

  if ("createImageBitmap" in window) {
    const bitmap = await createImageBitmap(blob);
    if (sequence === frameSequence) {
      setLatestImage(bitmap);
    } else {
      bitmap.close();
    }
    return;
  }

  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.addEventListener("load", () => {
    URL.revokeObjectURL(url);
    if (sequence === frameSequence) setLatestImage(image);
  }, { once: true });
  image.src = url;
}

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));

  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

function renderLatestFrame() {
  resizeCanvas();

  context.fillStyle = "#050607";
  context.fillRect(0, 0, canvas.width, canvas.height);

  if (!latestImage) return;

  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.width / dpr;
  const cssHeight = canvas.height / dpr;
  const sourceWidth = latestImage.naturalWidth || latestImage.width || remoteWidth;
  const sourceHeight = latestImage.naturalHeight || latestImage.height || remoteHeight;
  const scale = fitMode === "cover"
    ? Math.max(cssWidth / sourceWidth, cssHeight / sourceHeight)
    : Math.min(cssWidth / sourceWidth, cssHeight / sourceHeight);

  let drawCssWidth = sourceWidth * scale;
  let drawCssHeight = sourceHeight * scale;
  let drawCssX = (cssWidth - drawCssWidth) / 2;
  let drawCssY = (cssHeight - drawCssHeight) / 2;

  if (fitMode === "stretch" || fitMode === "fill") {
    drawCssX = 0;
    drawCssY = 0;
    drawCssWidth = cssWidth;
    drawCssHeight = cssHeight;
  }

  frameRect = {
    x: drawCssX,
    y: drawCssY,
    width: drawCssWidth,
    height: drawCssHeight,
  };

  context.drawImage(
    latestImage,
    Math.round(drawCssX * dpr),
    Math.round(drawCssY * dpr),
    Math.round(drawCssWidth * dpr),
    Math.round(drawCssHeight * dpr),
  );
}

function sendViewport() {
  const rect = canvas.getBoundingClientRect();
  const width = viewportMode === "screen" ? window.screen.width : rect.width;
  const height = viewportMode === "screen" ? window.screen.height : rect.height;
  const numericQuality = Number(qualityMode);

  const forceScreencast = forceNextScreencast;
  forceNextScreencast = false;

  send({
    type: "viewport",
    width: Math.round(width),
    height: Math.round(height),
    devicePixelRatio: Number.isFinite(requestedDpr) && requestedDpr > 0
      ? requestedDpr
      : window.devicePixelRatio || 1,
    quality: Number.isFinite(numericQuality) && numericQuality > 0
      ? numericQuality
      : undefined,
    minFrameIntervalMs: Number.isFinite(requestedFps) && requestedFps > 0
      ? Math.max(0, Math.round(1000 / requestedFps))
      : undefined,
    reloadOnSync,
    forceScreencast,
  });

  if (!rtcActive) {
    remoteWidth = Math.round(width);
    remoteHeight = Math.round(height);
  }
  frameRect = {
    x: 0,
    y: 0,
    width: canvas.getBoundingClientRect().width,
    height: canvas.getBoundingClientRect().height,
  };
}

function pointForEvent(event) {
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left - frameRect.x;
  const y = event.clientY - rect.top - frameRect.y;

  return {
    x: Math.min(remoteWidth, Math.max(0, (x / frameRect.width) * remoteWidth)),
    y: Math.min(remoteHeight, Math.max(0, (y / frameRect.height) * remoteHeight)),
  };
}

function mousePayload(kind, event) {
  const point = pointForEvent(event);
  return {
    type: "mouse",
    kind,
    x: point.x,
    y: point.y,
    button: event.button,
    buttons: event.buttons,
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  };
}

function isTypingTarget(target) {
  return target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement;
}

function keyPayload(kind, event) {
  return {
    type: "key",
    kind,
    key: event.key,
    code: event.code,
    keyCode: event.keyCode,
    which: event.which,
    location: event.location,
    repeat: event.repeat,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  };
}

connectButton.addEventListener("click", () => {
  if (connected) {
    disconnect();
  } else {
    connect();
  }
});

goButton.addEventListener("click", () => {
  send({ type: "navigate", url: urlInput.value });
  canvas.focus();
});

urlInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  send({ type: "navigate", url: urlInput.value });
  canvas.focus();
});

reloadButton.addEventListener("click", () => {
  send({ type: "reload" });
  canvas.focus();
});

fullscreenButton.addEventListener("click", async () => {
  await toggleFullscreen();
});

async function toggleFullscreen() {
  if (document.fullscreenElement) {
    await document.exitFullscreen();
  } else {
    await stage.requestFullscreen();
    canvas.focus();
  }
}

canvas.addEventListener("pointerdown", (event) => {
  if (!connected) return;
  event.preventDefault();
  canvas.focus();
  canvas.setPointerCapture(event.pointerId);
  send(mousePayload("down", event));
});

canvas.addEventListener("pointerup", (event) => {
  if (!connected) return;
  event.preventDefault();
  send(mousePayload("up", event));
});

canvas.addEventListener("pointermove", (event) => {
  if (!connected) return;
  const now = performance.now();
  if (now - lastMoveSent < pointerMoveIntervalMs) return;
  lastMoveSent = now;
  send(mousePayload("move", event));
});

canvas.addEventListener("wheel", (event) => {
  if (!connected) return;
  event.preventDefault();
  send(mousePayload("wheel", event));
}, { passive: false });

canvas.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

canvas.addEventListener("dblclick", async (event) => {
  event.preventDefault();
  await toggleFullscreen();
});

window.addEventListener("resize", () => {
  renderLatestFrame();
  sendViewport();
});

document.addEventListener("fullscreenchange", () => {
  renderLatestFrame();
  sendViewport();
  canvas.focus();
});

window.addEventListener("keydown", (event) => {
  if (!connected || isTypingTarget(event.target)) return;
  event.preventDefault();
  send(keyPayload("down", event));
});

window.addEventListener("keyup", (event) => {
  if (!connected || isTypingTarget(event.target)) return;
  event.preventDefault();
  send(keyPayload("up", event));
});

if (tokenInput.value) {
  connect();
}
