const tokenInput = document.querySelector("#token");
const profileSelect = document.querySelector("#profile");
const startButton = document.querySelector("#start");
const stopButton = document.querySelector("#stop");
const statusLabel = document.querySelector("#status");

let socket = null;
let stream = null;
const peers = new Map();
const queuedCandidates = new Map();
const pendingViewers = new Set();

const query = new URLSearchParams(location.search);
const token = query.get("token") || localStorage.getItem("brave-control-token") || "";
const initialProfile = query.get("profile") || localStorage.getItem("brave-stream-profile") || "multi";
tokenInput.value = token;
profileSelect.value = initialProfile;

const profiles = {
  multi: {
    label: "Multi",
    description: "540p24 2Mbps",
    width: 960,
    height: 540,
    frameRate: 24,
    maxBitrate: 2_000_000,
    scaleResolutionDownBy: 1,
    contentHint: "motion",
    degradationPreference: "maintain-framerate",
  },
  fast: {
    label: "Fast",
    description: "720p60 6Mbps",
    width: 1280,
    height: 720,
    frameRate: 60,
    maxBitrate: 6_000_000,
    scaleResolutionDownBy: 1,
    contentHint: "motion",
    degradationPreference: "maintain-framerate",
  },
  balanced: {
    label: "Balanced",
    description: "1080p45 11Mbps",
    width: 1920,
    height: 1080,
    frameRate: 45,
    maxBitrate: 11_000_000,
    scaleResolutionDownBy: 1,
    contentHint: "detail",
    degradationPreference: "balanced",
  },
  game: {
    label: "Game",
    description: "1080p60 13Mbps",
    width: 1920,
    height: 1080,
    frameRate: 60,
    maxBitrate: 13_000_000,
    scaleResolutionDownBy: 1,
    contentHint: "detail",
    degradationPreference: "balanced",
  },
  sharp: {
    label: "Sharp",
    description: "1440p45 14Mbps",
    width: 2560,
    height: 1440,
    frameRate: 45,
    maxBitrate: 14_000_000,
    scaleResolutionDownBy: 1,
    contentHint: "detail",
    degradationPreference: "maintain-resolution",
  },
};

function selectedProfile() {
  return profiles[profileSelect.value] || profiles.fast;
}

function setStatus(text, isError = false) {
  statusLabel.textContent = text;
  statusLabel.classList.toggle("error", isError);
}

function websocketUrl() {
  const nextToken = tokenInput.value.trim();
  localStorage.setItem("brave-control-token", nextToken);
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}/ws?token=${encodeURIComponent(nextToken)}`;
}

function rtcConfig() {
  return {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
    ],
  };
}

function connectSocket() {
  if (socket && socket.readyState === WebSocket.OPEN) return;

  socket = new WebSocket(websocketUrl());

  socket.addEventListener("open", () => {
    setStatus("Connected");
    if (stream) send({ type: "role", role: "host" });
  });

  socket.addEventListener("close", () => {
    setStatus("Disconnected");
    closeAllPeers();
  });

  socket.addEventListener("message", async (event) => {
    const message = JSON.parse(event.data);

    if (message.type === "rtc-viewer") {
      pendingViewers.add(message.peerId);
      if (stream) await createOffer(message.peerId);
      return;
    }

    if (message.type === "rtc-answer") {
      const peer = peers.get(message.peerId);
      if (peer) {
        await peer.setRemoteDescription(message.answer);
        const queue = queuedCandidates.get(message.peerId) || [];
        queuedCandidates.delete(message.peerId);
        for (const candidate of queue) {
          await peer.addIceCandidate(candidate).catch(() => {});
        }
      }
      return;
    }

    if (message.type === "rtc-viewer-candidate") {
      const peer = peers.get(message.peerId);
      if (peer && message.candidate) {
        if (peer.remoteDescription) {
          await peer.addIceCandidate(message.candidate).catch(() => {});
        } else {
          const queue = queuedCandidates.get(message.peerId) || [];
          queue.push(message.candidate);
          queuedCandidates.set(message.peerId, queue);
        }
      }
      return;
    }

    if (message.type === "rtc-viewer-left") {
      closePeer(message.peerId);
    }
  });
}

function send(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify(message));
}

async function startSharing() {
  connectSocket();
  localStorage.setItem("brave-stream-profile", profileSelect.value);
  const profile = selectedProfile();

  stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      frameRate: { ideal: profile.frameRate, max: profile.frameRate },
      width: { ideal: profile.width, max: profile.width },
      height: { ideal: profile.height, max: profile.height },
    },
    audio: false,
  });

  const [track] = stream.getVideoTracks();
  track.contentHint = profile.contentHint;
  await track.applyConstraints({
    frameRate: { ideal: profile.frameRate, max: profile.frameRate },
    width: { ideal: profile.width, max: profile.width },
    height: { ideal: profile.height, max: profile.height },
  }).catch(() => {});

  track.addEventListener("ended", () => {
    stopSharing();
  });

  setStatus(`Sharing ${profile.label} ${profile.description}: ${track.label || "selected Brave screen"}`);
  send({ type: "role", role: "host" });

  for (const peerId of pendingViewers) {
    await createOffer(peerId);
  }
}

async function createOffer(peerId) {
  if (!stream) return;

  closePeer(peerId);

  const peer = new RTCPeerConnection(rtcConfig());
  peers.set(peerId, peer);

  const profile = selectedProfile();

  for (const track of stream.getTracks()) {
    const sender = peer.addTrack(track, stream);
    if (track.kind === "video") {
      await tuneVideoSender(sender, profile);
    }
  }

  peer.addEventListener("icecandidate", (event) => {
    if (!event.candidate) return;
    send({
      type: "rtc-candidate",
      peerId,
      candidate: event.candidate,
    });
  });

  peer.addEventListener("connectionstatechange", () => {
    if (peer.connectionState === "failed" || peer.connectionState === "closed") {
      closePeer(peerId);
    }
  });

  const offer = await peer.createOffer({
    offerToReceiveAudio: false,
    offerToReceiveVideo: false,
  });
  await peer.setLocalDescription(offer);

  send({
    type: "rtc-offer",
    peerId,
    offer,
  });
}

async function tuneVideoSender(sender, profile) {
  const parameters = sender.getParameters();
  parameters.degradationPreference = profile.degradationPreference;
  parameters.encodings = parameters.encodings?.length ? parameters.encodings : [{}];
  parameters.encodings[0] = {
    ...parameters.encodings[0],
    maxBitrate: profile.maxBitrate,
    maxFramerate: profile.frameRate,
    scaleResolutionDownBy: profile.scaleResolutionDownBy,
  };

  await sender.setParameters(parameters).catch(() => {});
}

function closePeer(peerId) {
  const peer = peers.get(peerId);
  if (peer) peer.close();
  peers.delete(peerId);
  queuedCandidates.delete(peerId);
}

function closeAllPeers() {
  for (const peerId of peers.keys()) closePeer(peerId);
}

function stopSharing() {
  send({ type: "host-stop" });
  closeAllPeers();

  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }

  setStatus("Stopped");
}

startButton.addEventListener("click", async () => {
  try {
    await startSharing();
  } catch (error) {
    setStatus(error.message, true);
  }
});

stopButton.addEventListener("click", stopSharing);

profileSelect.addEventListener("change", () => {
  localStorage.setItem("brave-stream-profile", profileSelect.value);
});

if (tokenInput.value) {
  connectSocket();
}
