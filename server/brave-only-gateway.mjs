#!/usr/bin/env node
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const publicDir = path.join(rootDir, "public");
const execFileAsync = promisify(execFile);
const currentProfileName = process.env.BRAVE_PROFILE_NAME || "default";

const config = {
  host: process.env.BRAVE_GATEWAY_HOST || "127.0.0.1",
  port: Number(process.env.BRAVE_GATEWAY_PORT || 8787),
  token: process.env.BRAVE_GATEWAY_TOKEN || crypto.randomBytes(18).toString("base64url"),
  cdpOrigin: process.env.BRAVE_CDP_ORIGIN || `http://${process.env.BRAVE_REMOTE_HOST || "127.0.0.1"}:${process.env.BRAVE_REMOTE_PORT || 9222}`,
  fallbackWidth: Number(process.env.BRAVE_VIEW_WIDTH || 1280),
  fallbackHeight: Number(process.env.BRAVE_VIEW_HEIGHT || 720),
  frameQuality: Number(process.env.BRAVE_FRAME_QUALITY || 66),
  maxStreamWidth: Number(process.env.BRAVE_MAX_STREAM_WIDTH || 960),
  maxStreamHeight: Number(process.env.BRAVE_MAX_STREAM_HEIGHT || 540),
  maxDevicePixelRatio: Number(process.env.BRAVE_MAX_DEVICE_PIXEL_RATIO || 1),
  everyNthFrame: Number(process.env.BRAVE_EVERY_NTH_FRAME || 4),
  minFrameIntervalMs: Number(process.env.BRAVE_MIN_FRAME_INTERVAL_MS || 83),
  syncViewportToClient: process.env.BRAVE_SYNC_VIEWPORT_TO_CLIENT === "1",
  maxClientBuffer: Number(process.env.BRAVE_MAX_CLIENT_BUFFER || 5_000_000),
  forcePageFit: process.env.BRAVE_FORCE_PAGE_FIT === "1",
  canvasWebRtc: process.env.BRAVE_CANVAS_WEBRTC !== "0",
  canvasStreamFps: Number(process.env.BRAVE_CANVAS_STREAM_FPS || 30),
  canvasMaxBitrate: Number(process.env.BRAVE_CANVAS_MAX_BITRATE || 4_000_000),
};

const mimeTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".json", "application/json; charset=utf-8"],
]);

function jsonResponse(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function sameToken(candidate) {
  if (!candidate) return false;
  const expected = Buffer.from(config.token);
  const actual = Buffer.from(candidate);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function tokenFromRequest(req, url) {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) return auth.slice("Bearer ".length);
  return req.headers["x-brave-token"] || url.searchParams.get("token");
}

function requireApiToken(req, res, url) {
  if (sameToken(tokenFromRequest(req, url))) return true;
  jsonResponse(res, 401, { ok: false, error: "Unauthorized" });
  return false;
}

function parseCdpPort(origin) {
  try {
    return Number(new URL(origin).port);
  } catch {
    return Number(process.env.BRAVE_REMOTE_PORT || 9222);
  }
}

function parseHostPort(hostHeader) {
  if (!hostHeader) return { hostname: "127.0.0.1", port: String(config.port) };
  if (hostHeader.startsWith("[")) {
    const index = hostHeader.indexOf("]");
    return {
      hostname: hostHeader.slice(1, index),
      port: hostHeader.slice(index + 2) || String(config.port),
    };
  }

  const [hostname, port] = hostHeader.split(":");
  return { hostname, port: port || String(config.port) };
}

function safeProfileName(name) {
  return /^[A-Za-z0-9._-]+$/.test(name);
}

async function readOptional(filePath) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return "";
  }
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function checkProcess(pid) {
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

function checkTcp(host, port) {
  const targetHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: targetHost, port, timeout: 600 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
}

function trimValue(value) {
  return String(value || "").trim();
}

async function parseManagedProfiles() {
  const configPath = path.join(rootDir, ".brave-profiles");
  const configExists = await exists(configPath);
  if (!configExists) return { configPath, configExists, profiles: [] };

  const raw = await fs.readFile(configPath, "utf8");
  const profiles = [];

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const [name, cdpPort, gatewayPort, proxy, startUrl] = line.split("|").map(trimValue);
    if (!name) continue;
    profiles.push({
      name,
      kind: "managed",
      cdpHost: "127.0.0.1",
      cdpPort: Number(cdpPort),
      gatewayHost: process.env.BRAVE_GATEWAY_HOST || config.host,
      gatewayPort: Number(gatewayPort),
      proxy: proxy || "direct",
      startUrl: startUrl || "",
      profileHome: path.join(rootDir, ".brave-remote", "profiles", name),
      userDataDir: path.join(rootDir, ".brave-remote", "profiles", name, "user-data"),
    });
  }

  return { configPath, configExists, profiles };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function assertConfigValue(field, value, maxLength = 500) {
  if (/[|\r\n]/.test(value)) {
    throw new Error(`${field} cannot contain pipe or newline characters.`);
  }
  if (value.length > maxLength) {
    throw new Error(`${field} is too long.`);
  }
}

function normalizeProfileConfig(input) {
  const name = trimValue(input?.name);
  const proxy = trimValue(input?.proxy) || "direct";
  const startUrl = trimValue(input?.startUrl);
  const cdpPort = Number(input?.cdpPort);
  const gatewayPort = Number(input?.gatewayPort);

  if (!safeProfileName(name)) {
    throw new Error(`Invalid profile name: ${name || "(blank)"}`);
  }
  if (!Number.isInteger(cdpPort) || cdpPort < 1024 || cdpPort > 65535) {
    throw new Error(`Invalid CDP port for ${name}.`);
  }
  if (!Number.isInteger(gatewayPort) || gatewayPort < 1024 || gatewayPort > 65535) {
    throw new Error(`Invalid gateway port for ${name}.`);
  }

  assertConfigValue("proxy", proxy, 300);
  assertConfigValue("startUrl", startUrl, 1000);

  return { name, cdpPort, gatewayPort, proxy, startUrl };
}

function normalizeProfilesConfig(inputProfiles) {
  if (!Array.isArray(inputProfiles)) {
    throw new Error("profiles must be an array.");
  }
  if (inputProfiles.length > 20) {
    throw new Error("Too many profiles.");
  }

  const seenNames = new Set();
  const seenCdpPorts = new Set();
  const seenGatewayPorts = new Set();

  return inputProfiles.map((input) => {
    const profile = normalizeProfileConfig(input);

    if (seenNames.has(profile.name)) throw new Error(`Duplicate profile name: ${profile.name}`);
    if (seenCdpPorts.has(profile.cdpPort)) throw new Error(`Duplicate CDP port: ${profile.cdpPort}`);
    if (seenGatewayPorts.has(profile.gatewayPort)) throw new Error(`Duplicate gateway port: ${profile.gatewayPort}`);

    seenNames.add(profile.name);
    seenCdpPorts.add(profile.cdpPort);
    seenGatewayPorts.add(profile.gatewayPort);
    return profile;
  });
}

function serializeProfilesConfig(profiles) {
  const header = [
    "# Extra Brave profiles managed by dashboard.",
    "# The current default profile remains configured by .env.",
    "# name|cdp_port|gateway_port|proxy|start_url",
  ];
  const lines = profiles.map((profile) => [
    profile.name,
    profile.cdpPort,
    profile.gatewayPort,
    profile.proxy || "direct",
    profile.startUrl || "",
  ].join("|"));

  return `${[...header, ...lines].join("\n")}\n`;
}

async function saveProfilesConfig(inputProfiles) {
  const profiles = normalizeProfilesConfig(inputProfiles);
  const target = path.join(rootDir, ".brave-profiles");
  await fs.writeFile(target, serializeProfilesConfig(profiles), "utf8");
  return { path: target, count: profiles.length };
}

async function hydrateProfileStatus(profile, requestHost, dashboardToken) {
  const gatewayTokenFile = profile.kind === "default"
    ? path.join(rootDir, ".brave-remote", "gateway-token")
    : path.join(profile.profileHome, "gateway-token");
  const bravePidFile = profile.kind === "default"
    ? path.join(rootDir, ".brave-remote", "brave.pid")
    : path.join(profile.profileHome, "brave.pid");
  const gatewayPidFile = profile.kind === "default"
    ? path.join(rootDir, ".brave-remote", "gateway.pid")
    : path.join(profile.profileHome, "gateway.pid");

  const [gatewayTokenRaw, bravePidRaw, gatewayPidRaw] = await Promise.all([
    readOptional(gatewayTokenFile),
    readOptional(bravePidFile),
    readOptional(gatewayPidFile),
  ]);

  const gatewayToken = gatewayTokenRaw.trim() || dashboardToken;
  const cdpListening = await checkTcp(profile.cdpHost, profile.cdpPort);
  const gatewayListening = await checkTcp(profile.gatewayHost, profile.gatewayPort);
  const { hostname } = parseHostPort(requestHost);
  const remoteHost = profile.gatewayHost === "127.0.0.1" || profile.gatewayHost === "localhost"
    ? profile.gatewayHost
    : hostname;

  return {
    ...profile,
    cdpListening,
    gatewayListening,
    bravePid: bravePidRaw.trim(),
    bravePidRunning: checkProcess(bravePidRaw.trim()),
    gatewayPid: gatewayPidRaw.trim(),
    gatewayPidRunning: checkProcess(gatewayPidRaw.trim()),
    tokenPresent: Boolean(gatewayToken),
    remoteUrl: gatewayToken
      ? `http://${remoteHost}:${profile.gatewayPort}/?token=${encodeURIComponent(gatewayToken)}&stream=canvas&quality=66&fps=12&dpr=1`
      : "",
  };
}

async function dashboardState(req) {
  const cdpPort = parseCdpPort(config.cdpOrigin);
  const defaultProfile = {
    name: "default",
    kind: "default",
    cdpHost: "127.0.0.1",
    cdpPort,
    gatewayHost: config.host,
    gatewayPort: config.port,
    proxy: "from .env / current process",
    startUrl: "",
    profileHome: path.join(rootDir, ".brave-remote"),
    userDataDir: path.join(rootDir, ".brave-remote", "profile"),
  };

  const managed = await parseManagedProfiles();
  const profiles = [defaultProfile, ...managed.profiles];
  const hydrated = await Promise.all(
    profiles.map((profile) => hydrateProfileStatus(profile, req.headers.host, config.token)),
  );
  const current = hydrated.find((profile) => (
    profile.cdpPort === cdpPort && profile.gatewayPort === config.port
  )) || hydrated[0];

  return {
    ok: true,
    currentProfileName: current?.name || "default",
    serverProfileName: currentProfileName,
    currentCdpOrigin: config.cdpOrigin,
    currentGatewayPort: config.port,
    profilesConfigPath: managed.configPath,
    profilesConfigExists: managed.configExists,
    profiles: hydrated,
  };
}

async function runScript(scriptName, args = []) {
  const scriptPath = path.join(rootDir, "scripts", scriptName);
  const { stdout, stderr } = await execFileAsync(scriptPath, args, {
    cwd: rootDir,
    timeout: 45000,
    maxBuffer: 1024 * 1024,
    env: process.env,
  });

  return { stdout, stderr };
}

function runDetachedScript(scriptName, args = []) {
  const scriptPath = path.join(rootDir, "scripts", scriptName);
  const child = spawn(scriptPath, args, {
    cwd: rootDir,
    detached: true,
    env: process.env,
    stdio: "ignore",
  });
  child.unref();
}

function runDetachedShell(command) {
  const child = spawn("/bin/bash", ["-lc", command], {
    cwd: rootDir,
    detached: true,
    env: process.env,
    stdio: "ignore",
  });
  child.unref();
}

function scheduleGatewayStop(profileName, action) {
  setTimeout(() => {
    if (profileName === "default") {
      if (action === "stopStack") {
        runDetachedShell("./scripts/stop-brave-tab-control.sh; ./scripts/stop-brave-cdp.sh");
      } else {
        runDetachedScript("stop-brave-tab-control.sh");
      }
      return;
    }

    runDetachedScript(
      action === "stopStack" ? "stop-brave-profile-stack.sh" : "stop-brave-profile-gateway.sh",
      [profileName],
    );
  }, 250);
}

function stopsCurrentGateway(profileName, action) {
  return (action === "stopGateway" || action === "stopStack")
    && profileName === currentProfileName;
}

async function dashboardAction(profileName, action) {
  if (!safeProfileName(profileName)) {
    throw new Error(`Invalid profile name: ${profileName}`);
  }

  if (profileName === "default") {
    const map = {
      startGateway: ["start-brave-tab-control.sh", []],
      stopGateway: ["stop-brave-tab-control.sh", []],
      startBrave: ["start-brave-cdp.sh", []],
      stopBrave: ["stop-brave-cdp.sh", []],
    };

    if (action === "startStack") {
      const brave = await runScript("start-brave-cdp.sh");
      const gateway = await runScript("start-brave-tab-control.sh");
      return {
        stdout: [brave.stdout, gateway.stdout].filter(Boolean).join("\n"),
        stderr: [brave.stderr, gateway.stderr].filter(Boolean).join("\n"),
      };
    }

    if (action === "stopStack") {
      const gateway = await runScript("stop-brave-tab-control.sh");
      const brave = await runScript("stop-brave-cdp.sh");
      return {
        stdout: [gateway.stdout, brave.stdout].filter(Boolean).join("\n"),
        stderr: [gateway.stderr, brave.stderr].filter(Boolean).join("\n"),
      };
    }

    const entry = map[action];
    if (!entry) throw new Error(`Unsupported action: ${action}`);
    return runScript(entry[0], entry[1]);
  }

  const map = {
    startStack: ["start-brave-profile-stack.sh", [profileName]],
    stopStack: ["stop-brave-profile-stack.sh", [profileName]],
    startGateway: ["start-brave-profile-gateway.sh", [profileName]],
    stopGateway: ["stop-brave-profile-gateway.sh", [profileName]],
    startBrave: ["start-brave-profile.sh", [profileName]],
    stopBrave: ["stop-brave-profile.sh", [profileName]],
  };
  const entry = map[action];
  if (!entry) throw new Error(`Unsupported action: ${action}`);
  return runScript(entry[0], entry[1]);
}

async function initProfilesConfig() {
  const target = path.join(rootDir, ".brave-profiles");
  if (await exists(target)) return { created: false, path: target };
  await fs.copyFile(path.join(rootDir, ".brave-profiles.example"), target);
  return { created: true, path: target };
}

function normalizeUrl(input) {
  const value = String(input || "").trim();
  if (!value) return "about:blank";
  if (/^(about|http|https|file|data|chrome|brave):/i.test(value)) return value;
  return `https://${value}`;
}

function modifiersFrom(input) {
  return (input.altKey ? 1 : 0)
    | (input.ctrlKey ? 2 : 0)
    | (input.metaKey ? 4 : 0)
    | (input.shiftKey ? 8 : 0);
}

function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

function fitPageExpression() {
  return `(() => {
    const styleId = "brave-remote-force-page-fit";
    let style = document.getElementById(styleId);
    if (!style) {
      style = document.createElement("style");
      style.id = styleId;
      document.documentElement.appendChild(style);
    }

    style.textContent = [
      "html, body { width: 100vw !important; height: 100vh !important; min-width: 100vw !important; min-height: 100vh !important; margin: 0 !important; overflow: hidden !important; background: #000 !important; }",
      "#root, #app, #game, .game, .app, canvas { max-width: none !important; max-height: none !important; }",
      "canvas { width: 100vw !important; height: 100vh !important; display: block !important; }"
    ].join("\\n");

    for (const element of [document.documentElement, document.body]) {
      element.style.width = "100vw";
      element.style.height = "100vh";
      element.style.margin = "0";
      element.style.overflow = "hidden";
    }

    for (const element of document.querySelectorAll("#root, #app, #game, .game, .app")) {
      element.style.width = "100vw";
      element.style.height = "100vh";
      element.style.maxWidth = "none";
      element.style.maxHeight = "none";
    }

    for (const canvas of document.querySelectorAll("canvas")) {
      canvas.style.width = "100vw";
      canvas.style.height = "100vh";
      canvas.style.maxWidth = "none";
      canvas.style.maxHeight = "none";
      canvas.style.display = "block";
    }

    window.dispatchEvent(new Event("resize"));
    setTimeout(() => window.dispatchEvent(new Event("resize")), 100);
    setTimeout(() => window.dispatchEvent(new Event("resize")), 500);

    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      canvases: Array.from(document.querySelectorAll("canvas")).map((canvas) => {
        const rect = canvas.getBoundingClientRect();
        return { width: Math.round(rect.width), height: Math.round(rect.height) };
      }),
    };
  })()`;
}

function canvasHostExpression(options) {
  const payload = JSON.stringify({
    bindingName: options.bindingName,
    fps: clamp(options.fps, 1, 60),
    maxBitrate: clamp(options.maxBitrate, 100_000, 50_000_000),
  });

  return `(() => {
    const options = ${payload};
    const source = "brave-remote-canvas";
    const existing = window.__braveRemoteCanvasHost;
    const host = existing || {
      stream: null,
      canvas: null,
      peers: new Map(),
      queuedCandidates: new Map(),
    };

    host.options = options;

    host.send = (message) => {
      const binding = window[options.bindingName];
      if (typeof binding !== "function") return;
      try {
        binding(JSON.stringify({ source, ...message }));
      } catch (error) {
        // The CDP binding can disappear during navigation; fallback will recover.
      }
    };

    host.canvasInfo = () => Array.from(document.querySelectorAll("canvas")).map((canvas, index) => {
      const rect = canvas.getBoundingClientRect();
      return {
        index,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        backingWidth: canvas.width,
        backingHeight: canvas.height,
        visible: rect.width > 1 && rect.height > 1,
      };
    });

    host.pickCanvas = () => {
      const candidates = host.canvasInfo()
        .filter((item) => item.visible)
        .sort((a, b) => (b.width * b.height) - (a.width * a.height));
      if (candidates.length === 0) return null;
      return document.querySelectorAll("canvas")[candidates[0].index];
    };

    host.ensureStream = async () => {
      const activeTrack = host.stream?.getVideoTracks?.()[0];
      if (host.stream && activeTrack && activeTrack.readyState === "live") return host.stream;

      const canvas = host.pickCanvas();
      if (!canvas) {
        throw new Error("게임 canvas를 찾지 못했습니다.");
      }
      if (typeof canvas.captureStream !== "function") {
        throw new Error("이 canvas는 captureStream을 지원하지 않습니다.");
      }

      const stream = canvas.captureStream(options.fps);
      const [track] = stream.getVideoTracks();
      if (!track) {
        throw new Error("canvas 영상 트랙을 만들지 못했습니다.");
      }

      track.contentHint = "motion";
      track.addEventListener("ended", () => {
        host.stream = null;
        host.canvas = null;
        for (const peerId of Array.from(host.peers.keys())) {
          host.stopPeer(peerId);
        }
      });

      host.stream = stream;
      host.canvas = canvas;
      const rect = canvas.getBoundingClientRect();
      host.send({
        type: "canvas-rtc-status",
        message: "Canvas WebRTC 준비됨",
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        canvases: host.canvasInfo(),
      });
      return stream;
    };

    host.tuneSender = async (sender) => {
      const parameters = sender.getParameters();
      parameters.degradationPreference = "balanced";
      parameters.encodings = parameters.encodings?.length ? parameters.encodings : [{}];
      parameters.encodings[0] = {
        ...parameters.encodings[0],
        maxBitrate: options.maxBitrate,
        maxFramerate: options.fps,
        scaleResolutionDownBy: 1,
      };
      await sender.setParameters(parameters).catch(() => {});
    };

    host.stopPeer = (peerId) => {
      const id = String(peerId);
      const peer = host.peers.get(id);
      if (peer) peer.close();
      host.peers.delete(id);
      host.queuedCandidates.delete(id);
      host.send({ type: "canvas-rtc-peer-closed", peerId: id });
    };

    host.stopAll = () => {
      for (const peerId of Array.from(host.peers.keys())) host.stopPeer(peerId);
      if (host.stream) {
        for (const track of host.stream.getTracks()) track.stop();
      }
      host.stream = null;
      host.canvas = null;
    };

    host.startPeer = async (peerId) => {
      const id = String(peerId);
      try {
        const stream = await host.ensureStream();
        host.stopPeer(id);

        const peer = new RTCPeerConnection({
          iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
        });
        host.peers.set(id, peer);

        for (const track of stream.getTracks()) {
          const sender = peer.addTrack(track, stream);
          if (track.kind === "video") await host.tuneSender(sender);
        }

        peer.addEventListener("icecandidate", (event) => {
          if (!event.candidate) return;
          host.send({
            type: "canvas-rtc-candidate",
            peerId: id,
            candidate: event.candidate,
          });
        });

        peer.addEventListener("connectionstatechange", () => {
          if (
            peer.connectionState === "failed"
            || peer.connectionState === "closed"
            || peer.connectionState === "disconnected"
          ) {
            host.stopPeer(id);
          }
        });

        const offer = await peer.createOffer({
          offerToReceiveAudio: false,
          offerToReceiveVideo: false,
        });
        await peer.setLocalDescription(offer);

        host.send({
          type: "canvas-rtc-offer",
          peerId: id,
          offer,
        });
      } catch (error) {
        host.send({
          type: "canvas-rtc-error",
          peerId: id,
          message: error?.message || String(error),
          canvases: host.canvasInfo(),
        });
      }
    };

    host.receive = async (message) => {
      const id = String(message?.peerId || "");
      if (message?.type === "start-peer") {
        await host.startPeer(id);
        return;
      }
      if (message?.type === "stop-peer") {
        host.stopPeer(id);
        return;
      }
      if (message?.type === "stop-all") {
        host.stopAll();
        return;
      }

      const peer = host.peers.get(id);
      if (!peer) return;

      if (message?.type === "rtc-answer" && message.answer) {
        await peer.setRemoteDescription(message.answer);
        const queue = host.queuedCandidates.get(id) || [];
        host.queuedCandidates.delete(id);
        for (const candidate of queue) {
          await peer.addIceCandidate(candidate).catch(() => {});
        }
        return;
      }

      if (message?.type === "rtc-viewer-candidate" && message.candidate) {
        if (peer.remoteDescription) {
          await peer.addIceCandidate(message.candidate).catch(() => {});
        } else {
          const queue = host.queuedCandidates.get(id) || [];
          queue.push(message.candidate);
          host.queuedCandidates.set(id, queue);
        }
      }
    };

    window.__braveRemoteCanvasHost = host;
    window.__braveRemoteReceive = (message) => host.receive(message);

    host.send({
      type: "canvas-rtc-ready",
      href: location.href,
      canvases: host.canvasInfo(),
    });

    return {
      ok: true,
      href: location.href,
      canvases: host.canvasInfo(),
    };
  })()`;
}

function canvasHostCommandExpression(message) {
  return `(() => {
    const host = window.__braveRemoteCanvasHost;
    if (!host || typeof host.receive !== "function") {
      return { ok: false, error: "Canvas WebRTC host is not injected." };
    }
    Promise.resolve(host.receive(${JSON.stringify(message)})).catch((error) => {
      if (typeof host.send === "function") {
        host.send({
          type: "canvas-rtc-error",
          peerId: ${JSON.stringify(String(message.peerId || ""))},
          message: error?.message || String(error),
        });
      }
    });
    return { ok: true };
  })()`;
}

function mouseButton(button) {
  switch (button) {
    case 0:
      return "left";
    case 1:
      return "middle";
    case 2:
      return "right";
    case 3:
      return "back";
    case 4:
      return "forward";
    default:
      return "none";
  }
}

async function cdpFetch(pathname, options = {}) {
  const response = await fetch(`${config.cdpOrigin}${pathname}`, options);
  if (!response.ok) {
    throw new Error(`CDP HTTP ${response.status} for ${pathname}`);
  }
  return response.json();
}

async function findOrCreatePageTarget() {
  const targets = await cdpFetch("/json/list");
  const page = targets.find((target) => (
    target.type === "page"
    && target.webSocketDebuggerUrl
    && !String(target.url || "").startsWith("devtools://")
    && !String(target.url || "").includes(`:${config.port}/`)
    && !String(target.url || "").includes(`:${config.port}?`)
  ));

  if (page) return page;

  try {
    return await cdpFetch(`/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" });
  } catch {
    return cdpFetch(`/json/new?${encodeURIComponent("about:blank")}`);
  }
}

class CdpConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.callbacks = new Map();
    this.eventHandlers = new Set();
  }

  async connect() {
    if (typeof WebSocket === "undefined") {
      throw new Error("Node.js WebSocket support is required. Use Node 22 or newer.");
    }

    this.ws = new WebSocket(this.wsUrl);

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out connecting to Brave CDP WebSocket")), 10000);

      this.ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });

      this.ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("Failed to connect to Brave CDP WebSocket"));
      }, { once: true });
    });

    this.ws.addEventListener("message", (event) => this.handleMessage(event.data));
    this.ws.addEventListener("close", () => this.rejectAll(new Error("Brave CDP WebSocket closed")));
  }

  onEvent(handler) {
    this.eventHandlers.add(handler);
  }

  async handleMessage(data) {
    let text;
    if (typeof data === "string") {
      text = data;
    } else if (Buffer.isBuffer(data)) {
      text = data.toString("utf8");
    } else if (data instanceof ArrayBuffer) {
      text = Buffer.from(data).toString("utf8");
    } else if (typeof data?.arrayBuffer === "function") {
      text = Buffer.from(await data.arrayBuffer()).toString("utf8");
    } else {
      text = String(data);
    }

    const message = JSON.parse(text);

    if (message.id) {
      const callback = this.callbacks.get(message.id);
      if (!callback) return;
      this.callbacks.delete(message.id);

      if (message.error) {
        callback.reject(new Error(message.error.message || "CDP command failed"));
      } else {
        callback.resolve(message.result);
      }
      return;
    }

    for (const handler of this.eventHandlers) handler(message);
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Brave CDP WebSocket is not connected"));
    }

    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });

    return new Promise((resolve, reject) => {
      this.callbacks.set(id, { resolve, reject });
      this.ws.send(payload);
    });
  }

  rejectAll(error) {
    for (const callback of this.callbacks.values()) callback.reject(error);
    this.callbacks.clear();
  }

  close() {
    this.rejectAll(new Error("Brave CDP WebSocket closed"));
    if (this.ws) this.ws.close();
  }
}

class BraveTabController {
  constructor() {
    this.cdp = null;
    this.connecting = null;
    this.viewportWidth = config.fallbackWidth;
    this.viewportHeight = config.fallbackHeight;
    this.clientStreamWidth = 0;
    this.clientStreamHeight = 0;
    this.clientQuality = config.frameQuality;
    this.clientEveryNthFrame = Math.max(1, Math.round(config.everyNthFrame));
    this.clientMinFrameIntervalMs = config.minFrameIntervalMs;
    this.screencasting = false;
    this.lastFrameSentAt = 0;
    this.reloadedForClientViewport = false;
    this.frameHandlers = new Set();
    this.statusHandlers = new Set();
    this.canvasSignalHandlers = new Set();
    this.canvasBindingName = "__braveRemoteCanvasSignal";
    this.canvasBindingAdded = false;
    this.canvasHostInjected = false;
    this.canvasPeers = new Set();
  }

  onFrame(handler) {
    this.frameHandlers.add(handler);
  }

  onStatus(handler) {
    this.statusHandlers.add(handler);
  }

  onCanvasSignal(handler) {
    this.canvasSignalHandlers.add(handler);
  }

  emitStatus(status) {
    for (const handler of this.statusHandlers) handler(status);
  }

  emitCanvasSignal(signal) {
    for (const handler of this.canvasSignalHandlers) handler(signal);
  }

  async ensureConnected() {
    if (this.cdp) return;
    if (this.connecting) return this.connecting;

    this.connecting = this.connect();

    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  async connect() {
    this.emitStatus({ state: "connecting", message: "Connecting to Brave" });
    const target = await findOrCreatePageTarget();
    this.cdp = new CdpConnection(target.webSocketDebuggerUrl);
    await this.cdp.connect();

    this.cdp.onEvent((message) => {
      if (message.method === "Runtime.bindingCalled") {
        this.handleCanvasBinding(message.params).catch((error) => {
          this.emitStatus({ state: "canvas-error", message: error.message });
        });
        return;
      }

      if (message.method === "Page.loadEventFired") {
        if (config.forcePageFit) {
          this.fitPageToViewport().catch(() => {});
        }
        if (this.canvasPeers.size > 0) {
          this.canvasHostInjected = false;
          setTimeout(() => {
            this.restartCanvasPeers().catch((error) => {
              this.emitStatus({ state: "canvas-error", message: error.message });
            });
          }, 500);
        }
        return;
      }

      if (message.method !== "Page.screencastFrame") return;
      const { data, metadata, sessionId } = message.params;

      this.cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});

      this.viewportWidth = metadata.deviceWidth || this.viewportWidth;
      this.viewportHeight = metadata.deviceHeight || this.viewportHeight;

      const now = Date.now();
      if (
        this.clientMinFrameIntervalMs > 0
        && this.lastFrameSentAt > 0
        && now - this.lastFrameSentAt < this.clientMinFrameIntervalMs
      ) {
        return;
      }
      this.lastFrameSentAt = now;

      const frame = {
        type: "frame",
        data,
        width: this.viewportWidth,
        height: this.viewportHeight,
        pageScaleFactor: metadata.pageScaleFactor || 1,
      };

      for (const handler of this.frameHandlers) handler(frame);
    });

    await this.cdp.send("Page.enable");
    await this.cdp.send("Runtime.enable");
    await this.addCanvasBinding();
    await this.cdp.send("Page.bringToFront");
    await this.cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
    if (config.forcePageFit) {
      await this.fitPageToViewport();
    }

    this.emitStatus({
      state: "connected",
      message: "Connected",
      targetUrl: target.url,
      width: this.viewportWidth,
      height: this.viewportHeight,
    });
  }

  async navigate(url) {
    await this.ensureConnected();
    await this.cdp.send("Page.navigate", { url: normalizeUrl(url) });
  }

  async reload() {
    await this.ensureConnected();
    await this.cdp.send("Page.reload", { ignoreCache: false });
  }

  async startScreencast(options = {}) {
    await this.ensureConnected();

    if (this.screencasting) return;

    await this.cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: clamp(options.quality || this.clientQuality || config.frameQuality, 1, 100),
      maxWidth: options.maxWidth || config.maxStreamWidth,
      maxHeight: options.maxHeight || config.maxStreamHeight,
      everyNthFrame: Math.max(1, Math.round(options.everyNthFrame || this.clientEveryNthFrame || config.everyNthFrame)),
    });

    this.screencasting = true;
  }

  async stopScreencast() {
    if (!this.cdp || !this.screencasting) return;
    await this.cdp.send("Page.stopScreencast").catch(() => {});
    this.screencasting = false;
  }

  async disconnect() {
    if (this.connecting) {
      await this.connecting.catch(() => {});
    }

    if (!this.cdp) return;
    await this.stopScreencast();
    if (config.syncViewportToClient) {
      await this.cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
    }
    this.cdp.close();
    this.cdp = null;
    this.clientStreamWidth = 0;
    this.clientStreamHeight = 0;
    this.clientQuality = config.frameQuality;
    this.clientEveryNthFrame = Math.max(1, Math.round(config.everyNthFrame));
    this.clientMinFrameIntervalMs = config.minFrameIntervalMs;
    this.reloadedForClientViewport = false;
    this.canvasBindingAdded = false;
    this.canvasHostInjected = false;
    this.canvasPeers.clear();
    this.emitStatus({ state: "idle", message: "No remote clients" });
  }

  async fitPageToViewport() {
    await this.ensureConnected();
    await this.cdp.send("Runtime.evaluate", {
      expression: fitPageExpression(),
      returnByValue: true,
    });
  }

  async addCanvasBinding() {
    if (!config.canvasWebRtc || this.canvasBindingAdded) return;
    await this.cdp.send("Runtime.addBinding", {
      name: this.canvasBindingName,
    }).catch((error) => {
      if (!String(error.message || "").includes("already exists")) throw error;
    });
    this.canvasBindingAdded = true;
  }

  async injectCanvasHost() {
    if (!config.canvasWebRtc) {
      throw new Error("Canvas WebRTC is disabled.");
    }

    await this.ensureConnected();
    await this.addCanvasBinding();

    const result = await this.cdp.send("Runtime.evaluate", {
      expression: canvasHostExpression({
        bindingName: this.canvasBindingName,
        fps: config.canvasStreamFps,
        maxBitrate: config.canvasMaxBitrate,
      }),
      awaitPromise: true,
      returnByValue: true,
    });

    this.canvasHostInjected = true;
    return result?.result?.value || {};
  }

  async sendCanvasHostMessage(message) {
    await this.ensureConnected();
    if (!this.canvasHostInjected) await this.injectCanvasHost();
    return this.cdp.send("Runtime.evaluate", {
      expression: canvasHostCommandExpression(message),
      awaitPromise: false,
      returnByValue: true,
    });
  }

  async startCanvasPeer(peerId) {
    if (!config.canvasWebRtc) return false;
    const id = String(peerId);
    this.canvasPeers.add(id);
    await this.injectCanvasHost();
    await this.sendCanvasHostMessage({ type: "start-peer", peerId: id });
    return true;
  }

  async stopCanvasPeer(peerId) {
    const id = String(peerId);
    this.canvasPeers.delete(id);
    if (!this.cdp || !this.canvasHostInjected) return;
    await this.sendCanvasHostMessage({ type: "stop-peer", peerId: id }).catch(() => {});
  }

  async stopAllCanvasPeers() {
    this.canvasPeers.clear();
    if (!this.cdp || !this.canvasHostInjected) return;
    await this.sendCanvasHostMessage({ type: "stop-all" }).catch(() => {});
  }

  async routeCanvasViewerMessage(message) {
    const peerId = String(message.peerId || "");
    if (!peerId) return;
    await this.sendCanvasHostMessage({
      type: message.type,
      peerId,
      answer: message.answer,
      candidate: message.candidate,
    });
  }

  async restartCanvasPeers() {
    if (!config.canvasWebRtc || this.canvasPeers.size === 0) return;
    await this.injectCanvasHost();
    for (const peerId of this.canvasPeers) {
      await this.sendCanvasHostMessage({ type: "start-peer", peerId });
    }
  }

  async handleCanvasBinding(params) {
    if (params?.name !== this.canvasBindingName) return;
    let signal;
    try {
      signal = JSON.parse(params.payload || "{}");
    } catch {
      return;
    }
    if (signal.source !== "brave-remote-canvas") return;
    if (signal.width && signal.height) {
      this.viewportWidth = signal.width;
      this.viewportHeight = signal.height;
    } else if (Array.isArray(signal.canvases) && signal.canvases.length > 0) {
      const [largest] = signal.canvases
        .filter((canvas) => canvas.visible)
        .sort((a, b) => (b.width * b.height) - (a.width * a.height));
      if (largest?.width && largest?.height) {
        this.viewportWidth = largest.width;
        this.viewportHeight = largest.height;
      }
    }
    this.emitCanvasSignal(signal);
  }

  async updateClientViewport(input) {
    await this.ensureConnected();
    const width = clamp(input.width, 320, 8192);
    const height = clamp(input.height, 240, 8192);
    const devicePixelRatio = clamp(input.devicePixelRatio || 1, 1, Math.max(1, config.maxDevicePixelRatio));
    const streamWidth = Math.round(Math.min(config.maxStreamWidth, width * devicePixelRatio));
    const streamHeight = Math.round(Math.min(config.maxStreamHeight, height * devicePixelRatio));
    const quality = clamp(input.quality || config.frameQuality, 1, 100);
    const everyNthFrame = Math.max(1, Math.round(clamp(input.everyNthFrame || config.everyNthFrame, 1, 10)));
    const minFrameIntervalMs = Math.max(0, Math.round(clamp(input.minFrameIntervalMs || config.minFrameIntervalMs, 0, 1000)));
    const viewportChanged = width !== this.clientWidth || height !== this.clientHeight;
    const streamChanged = streamWidth !== this.clientStreamWidth || streamHeight !== this.clientStreamHeight;
    const qualityChanged = quality !== this.clientQuality
      || everyNthFrame !== this.clientEveryNthFrame
      || minFrameIntervalMs !== this.clientMinFrameIntervalMs;

    if (!viewportChanged && !streamChanged && !qualityChanged) return;

    this.clientWidth = width;
    this.clientHeight = height;
    this.clientStreamWidth = streamWidth;
    this.clientStreamHeight = streamHeight;
    this.clientQuality = quality;
    this.clientEveryNthFrame = everyNthFrame;
    this.clientMinFrameIntervalMs = minFrameIntervalMs;

    if (config.syncViewportToClient && viewportChanged) {
      await this.cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
        screenWidth: width,
        screenHeight: height,
      });
      this.viewportWidth = width;
      this.viewportHeight = height;
      this.lastFrameSentAt = 0;

      if (config.forcePageFit) {
        await this.fitPageToViewport();
      }

      if (input.reloadOnSync && !this.reloadedForClientViewport) {
        this.reloadedForClientViewport = true;
        await this.cdp.send("Page.reload", { ignoreCache: false }).catch(() => {});
      }
    }

    if (input.screencast === false) {
      await this.stopScreencast();
      return;
    }

    if (streamChanged || qualityChanged) {
      await this.stopScreencast();
      await this.startScreencast({
        maxWidth: streamWidth,
        maxHeight: streamHeight,
        quality,
        everyNthFrame,
      });
    }
  }

  async dispatchMouse(input) {
    await this.ensureConnected();

    const typeMap = {
      move: "mouseMoved",
      down: "mousePressed",
      up: "mouseReleased",
      wheel: "mouseWheel",
    };

    const type = typeMap[input.kind];
    if (!type) return;

    const params = {
      type,
      x: clamp(input.x, 0, this.viewportWidth),
      y: clamp(input.y, 0, this.viewportHeight),
      modifiers: modifiersFrom(input),
      button: type === "mouseMoved" || type === "mouseWheel" ? "none" : mouseButton(input.button),
      buttons: Number(input.buttons || 0),
      clickCount: input.kind === "down" || input.kind === "up" ? 1 : 0,
    };

    if (type === "mouseWheel") {
      params.deltaX = Number(input.deltaX || 0);
      params.deltaY = Number(input.deltaY || 0);
    }

    await this.cdp.send("Input.dispatchMouseEvent", params);
  }

  async dispatchKey(input) {
    await this.ensureConnected();

    const type = input.kind === "up" ? "keyUp" : "keyDown";
    const keyCode = Number(input.keyCode || input.which || 0);
    const printable = typeof input.key === "string" && input.key.length === 1;
    const withText = printable && !input.ctrlKey && !input.metaKey && !input.altKey && type === "keyDown";

    await this.cdp.send("Input.dispatchKeyEvent", {
      type,
      key: String(input.key || ""),
      code: String(input.code || ""),
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      text: withText ? input.key : undefined,
      unmodifiedText: withText ? input.key : undefined,
      autoRepeat: Boolean(input.repeat),
      modifiers: modifiersFrom(input),
      isKeypad: Number(input.location || 0) === 3,
    });
  }
}

class BrowserPeer {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.messageHandlers = new Set();
    this.closeHandlers = new Set();

    socket.on("data", (chunk) => this.read(chunk));
    socket.on("close", () => this.close());
    socket.on("error", () => this.close());
  }

  onMessage(handler) {
    this.messageHandlers.add(handler);
  }

  onClose(handler) {
    this.closeHandlers.add(handler);
  }

  read(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2) {
      const first = this.buffer[0];
      const second = this.buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (this.buffer.length < offset + 2) return;
        length = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (this.buffer.length < offset + 8) return;
        const longLength = this.buffer.readBigUInt64BE(offset);
        if (longLength > BigInt(Number.MAX_SAFE_INTEGER)) {
          this.socket.destroy();
          return;
        }
        length = Number(longLength);
        offset += 8;
      }

      const maskLength = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLength + length) return;

      let payload = this.buffer.subarray(offset + maskLength, offset + maskLength + length);

      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload);
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index % 4];
        }
      }

      this.buffer = this.buffer.subarray(offset + maskLength + length);

      if (opcode === 0x8) {
        this.close();
        return;
      }

      if (opcode === 0x9) {
        this.writeFrame(0xA, payload);
        continue;
      }

      if (opcode !== 0x1) continue;

      const text = payload.toString("utf8");
      for (const handler of this.messageHandlers) handler(text);
    }
  }

  send(data) {
    if (this.closed || this.socket.destroyed) return;
    const payload = Buffer.from(JSON.stringify(data));
    this.writeFrame(0x1, payload);
  }

  sendBinary(meta, body) {
    if (this.closed || this.socket.destroyed) return;

    const metaPayload = Buffer.from(JSON.stringify(meta));
    const metaHeader = Buffer.allocUnsafe(4);
    metaHeader.writeUInt32BE(metaPayload.length, 0);
    this.writeFrameParts(0x2, 4 + metaPayload.length + body.length, [
      metaHeader,
      metaPayload,
      body,
    ]);
  }

  frameHeader(opcode, payloadLength) {
    let header;
    if (payloadLength < 126) {
      header = Buffer.from([0x80 | opcode, payloadLength]);
    } else if (payloadLength < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(payloadLength, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payloadLength), 2);
    }

    return header;
  }

  writeFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    this.writeFrameParts(opcode, payload.length, [payload]);
  }

  writeFrameParts(opcode, payloadLength, parts) {
    if (this.closed || this.socket.destroyed) return;

    this.socket.cork();
    this.socket.write(this.frameHeader(opcode, payloadLength));
    for (const part of parts) this.socket.write(part);
    this.socket.uncork();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const handler of this.closeHandlers) handler();
    if (!this.socket.destroyed) this.socket.destroy();
  }
}

const controller = new BraveTabController();
const peers = new Set();
const viewers = new Set();
let hostPeer = null;
let nextPeerId = 1;

function broadcast(payload, skipBufferedFrames = false) {
  for (const peer of peers) {
    if (skipBufferedFrames && peer.socket.writableLength > config.maxClientBuffer) continue;
    peer.send(payload);
  }
}

function broadcastFrame(frame) {
  const frameViewers = [];
  for (const peer of viewers) {
    if (peer.rtcActive || peer.closed || peer.socket.destroyed) continue;
    if (peer.socket.writableLength > config.maxClientBuffer) continue;
    frameViewers.push(peer);
  }

  if (frameViewers.length === 0) return;

  const jpeg = Buffer.from(frame.data, "base64");
  const meta = {
    type: "frame",
    width: frame.width,
    height: frame.height,
    pageScaleFactor: frame.pageScaleFactor,
  };

  for (const peer of frameViewers) peer.sendBinary(meta, jpeg);
}

controller.onFrame((frame) => broadcastFrame(frame));
controller.onStatus((status) => broadcast({ type: "status", ...status }));

function sendToHost(message) {
  if (hostPeer && !hostPeer.closed) hostPeer.send(message);
}

function findPeer(peerId) {
  for (const peer of peers) {
    if (peer.id === peerId) return peer;
  }
  return null;
}

function useJpegFallback(peer, reason = "") {
  peer.allowCanvasRtc = false;
  peer.canvasRtcFailed = true;
  peer.rtcActive = false;
  controller.stopCanvasPeer(peer.id).catch(() => {});
  if (reason) peer.send({ type: "status", message: reason });
  peer.send({ type: "rtc-host-disconnected" });

  if (!peer.lastViewport) return;
  controller.updateClientViewport({
    ...peer.lastViewport,
    screencast: true,
    forceScreencast: true,
  }).catch((error) => {
    peer.send({ type: "error", message: error.message });
  });
}

function canvasSignalSize(signal) {
  if (signal.width && signal.height) {
    return { width: signal.width, height: signal.height };
  }
  if (!Array.isArray(signal.canvases)) return null;
  const [largest] = signal.canvases
    .filter((canvas) => canvas.visible)
    .sort((a, b) => (b.width * b.height) - (a.width * a.height));
  if (!largest?.width || !largest?.height) return null;
  return { width: largest.width, height: largest.height };
}

controller.onCanvasSignal((signal) => {
  if (signal.type === "canvas-rtc-ready") {
    const size = canvasSignalSize(signal);
    for (const viewer of viewers) {
      if (viewer.allowCanvasRtc) {
        if (size) viewer.send({ type: "rtc-meta", ...size });
        viewer.send({ type: "status", message: "Canvas WebRTC 준비 중" });
      }
    }
    return;
  }

  if (signal.type === "canvas-rtc-status") {
    const target = signal.peerId ? findPeer(String(signal.peerId)) : null;
    const size = canvasSignalSize(signal);
    const message = {
      type: "status",
      message: signal.message || "Canvas WebRTC",
    };
    if (target) {
      if (size) target.send({ type: "rtc-meta", ...size });
      target.send(message);
    } else {
      for (const viewer of viewers) {
        if (viewer.allowCanvasRtc) {
          if (size) viewer.send({ type: "rtc-meta", ...size });
          viewer.send(message);
        }
      }
    }
    return;
  }

  if (signal.type === "canvas-rtc-offer") {
    const viewer = findPeer(String(signal.peerId));
    if (!viewer || !viewer.allowCanvasRtc) return;
    viewer.send({
      type: "rtc-offer",
      peerId: String(signal.peerId),
      offer: signal.offer,
    });
    return;
  }

  if (signal.type === "canvas-rtc-candidate") {
    const viewer = findPeer(String(signal.peerId));
    if (!viewer || !viewer.allowCanvasRtc) return;
    viewer.send({
      type: "rtc-candidate",
      peerId: String(signal.peerId),
      candidate: signal.candidate,
    });
    return;
  }

  if (signal.type === "canvas-rtc-error") {
    const viewer = findPeer(String(signal.peerId));
    if (!viewer) return;
    useJpegFallback(
      viewer,
      `Canvas WebRTC 실패, JPEG로 전환: ${signal.message || "unknown error"}`,
    );
    return;
  }

  if (signal.type === "canvas-rtc-peer-closed") {
    const viewer = findPeer(String(signal.peerId));
    if (!viewer || !viewer.allowCanvasRtc) return;
    viewer.rtcActive = false;
    viewer.send({ type: "rtc-host-disconnected" });
  }
});

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";

  const filePath = path.normalize(path.join(publicDir, pathname));
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  try {
    const body = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    res.writeHead(200, {
      "content-type": mimeTypes.get(ext) || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/api/config") {
    jsonResponse(res, 200, {
      viewWidth: config.fallbackWidth,
      viewHeight: config.fallbackHeight,
      authRequired: true,
    });
    return;
  }

  if (url.pathname === "/api/dashboard") {
    if (!requireApiToken(req, res, url)) return;
    try {
      jsonResponse(res, 200, await dashboardState(req));
    } catch (error) {
      jsonResponse(res, 500, { ok: false, error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/dashboard/init-profiles" && req.method === "POST") {
    if (!requireApiToken(req, res, url)) return;
    try {
      jsonResponse(res, 200, { ok: true, ...(await initProfilesConfig()) });
    } catch (error) {
      jsonResponse(res, 500, { ok: false, error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/dashboard/profiles-config" && req.method === "POST") {
    if (!requireApiToken(req, res, url)) return;
    try {
      const body = await readJsonBody(req);
      jsonResponse(res, 200, { ok: true, ...(await saveProfilesConfig(body.profiles)) });
    } catch (error) {
      jsonResponse(res, 400, { ok: false, error: error.message });
    }
    return;
  }

  const actionMatch = url.pathname.match(/^\/api\/dashboard\/profiles\/([^/]+)\/([^/]+)$/);
  if (actionMatch && req.method === "POST") {
    if (!requireApiToken(req, res, url)) return;
    const [, profileName, action] = actionMatch;
    const decodedProfileName = decodeURIComponent(profileName);
    try {
      if (stopsCurrentGateway(decodedProfileName, action)) {
        scheduleGatewayStop(decodedProfileName, action);
        jsonResponse(res, 200, {
          ok: true,
          disconnecting: true,
          stdout: "Gateway stop scheduled. This dashboard connection will close.",
          stderr: "",
        });
        return;
      }

      const result = await dashboardAction(decodedProfileName, action);
      jsonResponse(res, 200, { ok: true, ...result });
    } catch (error) {
      jsonResponse(res, 500, { ok: false, error: error.message });
    }
    return;
  }

  await serveStatic(req, res);
});

server.on("upgrade", async (req, socket) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname !== "/ws" || !sameToken(url.searchParams.get("token"))) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }

  const accept = crypto
    .createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");

  socket.write([
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "\r\n",
  ].join("\r\n"));

  const peer = new BrowserPeer(socket);
  peer.id = String(nextPeerId++);
  peers.add(peer);

  peer.send({
    type: "hello",
    width: controller.viewportWidth,
    height: controller.viewportHeight,
  });

  peer.onClose(() => {
    peers.delete(peer);
    viewers.delete(peer);
    controller.stopCanvasPeer(peer.id).catch(() => {});

    if (hostPeer === peer) {
      hostPeer = null;
      for (const viewer of viewers) {
        viewer.rtcActive = false;
        viewer.send({ type: "rtc-host-disconnected" });
      }
    } else {
      sendToHost({ type: "rtc-viewer-left", peerId: peer.id });
    }

    if (viewers.size === 0) {
      controller.disconnect().catch((error) => {
        console.error(`Brave 화면 캡처 중지 실패: ${error.message}`);
      });
    }
  });

  peer.onMessage(async (text) => {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      peer.send({ type: "error", message: "Invalid JSON" });
      return;
    }

    try {
      if (message.type === "role") {
        if (message.role === "host") {
          hostPeer = peer;
          peer.role = "host";
          await controller.stopAllCanvasPeers();
          await controller.stopScreencast();
          for (const viewer of viewers) {
            viewer.allowCanvasRtc = false;
            viewer.rtcActive = false;
            viewer.send({ type: "rtc-host-disconnected" });
            hostPeer.send({ type: "rtc-viewer", peerId: viewer.id });
          }
        } else {
          peer.role = "viewer";
          peer.allowCanvasRtc = config.canvasWebRtc
            && message.streamMode !== "jpeg"
            && message.streamMode !== "cdp"
            && !hostPeer;
          peer.canvasRtcFailed = false;
          viewers.add(peer);
          if (hostPeer) {
            sendToHost({ type: "rtc-viewer", peerId: peer.id });
          } else if (peer.allowCanvasRtc) {
            peer.send({ type: "status", message: "Canvas WebRTC 준비 중" });
            controller.startCanvasPeer(peer.id).catch((error) => {
              useJpegFallback(peer, `Canvas WebRTC 실패, JPEG로 전환: ${error.message}`);
            });
          }
        }
      } else if (message.type === "host-stop") {
        if (hostPeer === peer) {
          hostPeer = null;
          for (const viewer of viewers) {
            viewer.rtcActive = false;
            viewer.send({ type: "rtc-host-disconnected" });
          }
        }
      } else if (message.type === "rtc-offer" || message.type === "rtc-candidate") {
        const viewer = findPeer(message.peerId);
        if (viewer) viewer.send(message);
      } else if (message.type === "rtc-answer" || message.type === "rtc-viewer-candidate") {
        if (hostPeer) {
          sendToHost(message);
        } else if (peer.allowCanvasRtc) {
          await controller.routeCanvasViewerMessage(message);
        }
      } else if (message.type === "rtc-active") {
        peer.rtcActive = true;
        await controller.stopScreencast();
      } else if (message.type === "rtc-inactive") {
        peer.rtcActive = false;
      } else if (message.type === "navigate") {
        await controller.navigate(message.url);
      } else if (message.type === "reload") {
        await controller.reload();
      } else if (message.type === "viewport") {
        peer.lastViewport = { ...message };
        message.screencast = Boolean(message.forceScreencast)
          || (!hostPeer && (!peer.allowCanvasRtc || peer.canvasRtcFailed));
        await controller.updateClientViewport(message);
      } else if (message.type === "fit-page") {
        await controller.fitPageToViewport();
      } else if (message.type === "mouse") {
        await controller.dispatchMouse(message);
      } else if (message.type === "key") {
        await controller.dispatchKey(message);
      }
    } catch (error) {
      peer.send({ type: "error", message: error.message });
    }
  });

  peer.send({ type: "peer-id", peerId: peer.id });
});

server.on("error", (error) => {
  console.error(`Brave 탭 게이트웨이 시작 실패: ${config.host}:${config.port}`);
  console.error(error.message);
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  const url = `http://${config.host}:${config.port}/?token=${encodeURIComponent(config.token)}`;
  console.log(`Brave 탭 게이트웨이: ${url}`);
  console.log(`Brave CDP 주소: ${config.cdpOrigin}`);
  if (config.host === "127.0.0.1" || config.host === "localhost") {
    console.log("이 게이트웨이는 로컬 전용입니다. 외부 기기에서는 Tailscale 또는 터널이 필요합니다.");
  } else {
    console.log("Tailscale 같은 같은 네트워크의 외부 기기에서 접속할 수 있습니다.");
  }
});
