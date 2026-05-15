#!/usr/bin/env node
import crypto from "node:crypto";
import { execFile } from "node:child_process";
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

const mimeTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".json", "application/json; charset=utf-8"],
]);

await loadDotEnv();

const remoteHome = resolvePath(process.env.BRAVE_REMOTE_HOME || ".brave-remote");
const dashboardTokenFile = resolvePath(process.env.BRAVE_DASHBOARD_TOKEN_FILE || path.join(remoteHome, "gateway-token"));
const dashboardToken = await resolveDashboardToken(dashboardTokenFile);

const config = {
  host: process.env.BRAVE_DASHBOARD_HOST || "0.0.0.0",
  port: Number(process.env.BRAVE_DASHBOARD_PORT || 8790),
  token: dashboardToken,
  gatewayHost: process.env.BRAVE_GATEWAY_HOST || "127.0.0.1",
  gatewayPort: Number(process.env.BRAVE_GATEWAY_PORT || 8787),
  cdpOrigin: process.env.BRAVE_CDP_ORIGIN || `http://${process.env.BRAVE_REMOTE_HOST || "127.0.0.1"}:${process.env.BRAVE_REMOTE_PORT || 9222}`,
};

async function loadDotEnv() {
  const envPath = path.join(rootDir, ".env");
  let raw = "";
  try {
    raw = await fs.readFile(envPath, "utf8");
  } catch {
    return;
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] !== undefined) continue;

    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function resolvePath(input) {
  if (path.isAbsolute(input)) return input;
  return path.join(rootDir, input);
}

async function resolveDashboardToken(tokenFile) {
  if (process.env.BRAVE_DASHBOARD_TOKEN) return process.env.BRAVE_DASHBOARD_TOKEN;
  if (process.env.BRAVE_GATEWAY_TOKEN) return process.env.BRAVE_GATEWAY_TOKEN;

  try {
    const existing = (await fs.readFile(tokenFile, "utf8")).trim();
    if (existing) return existing;
  } catch {
    // Create below.
  }

  const token = crypto.randomBytes(18).toString("base64url");
  await fs.mkdir(path.dirname(tokenFile), { recursive: true });
  await fs.writeFile(tokenFile, `${token}\n`, { mode: 0o600 });
  return token;
}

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
      gatewayHost: config.gatewayHost,
      gatewayPort: Number(gatewayPort),
      proxy: proxy || "direct",
      startUrl: startUrl || "",
      profileHome: path.join(remoteHome, "profiles", name),
      userDataDir: path.join(remoteHome, "profiles", name, "user-data"),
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

  if (!safeProfileName(name)) throw new Error(`Invalid profile name: ${name || "(blank)"}`);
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
  if (!Array.isArray(inputProfiles)) throw new Error("profiles must be an array.");
  if (inputProfiles.length > 20) throw new Error("Too many profiles.");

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

async function hydrateProfileStatus(profile, requestHost) {
  const gatewayTokenFile = profile.kind === "default"
    ? path.join(remoteHome, "gateway-token")
    : path.join(profile.profileHome, "gateway-token");
  const bravePidFile = profile.kind === "default"
    ? path.join(remoteHome, "brave.pid")
    : path.join(profile.profileHome, "brave.pid");
  const gatewayPidFile = profile.kind === "default"
    ? path.join(remoteHome, "gateway.pid")
    : path.join(profile.profileHome, "gateway.pid");

  const [gatewayTokenRaw, bravePidRaw, gatewayPidRaw] = await Promise.all([
    readOptional(gatewayTokenFile),
    readOptional(bravePidFile),
    readOptional(gatewayPidFile),
  ]);

  const gatewayToken = gatewayTokenRaw.trim() || config.token;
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
    gatewayHost: config.gatewayHost,
    gatewayPort: config.gatewayPort,
    proxy: "from .env / current process",
    startUrl: "",
    profileHome: remoteHome,
    userDataDir: path.join(remoteHome, "profile"),
  };

  const managed = await parseManagedProfiles();
  const profiles = [defaultProfile, ...managed.profiles];
  const hydrated = await Promise.all(
    profiles.map((profile) => hydrateProfileStatus(profile, req.headers.host)),
  );

  return {
    ok: true,
    mode: "dashboard",
    currentProfileName: "default",
    serverProfileName: "dashboard",
    currentCdpOrigin: config.cdpOrigin,
    currentGatewayPort: config.gatewayPort,
    dashboardPort: config.port,
    dashboardHost: config.host,
    profilesConfigPath: managed.configPath,
    profilesConfigExists: managed.configExists,
    profiles: hydrated,
  };
}

async function runScript(scriptName, args = []) {
  const isWindows = process.platform === "win32";
  const platformScriptName = isWindows
    ? scriptName.replace(/\.sh$/i, ".ps1")
    : scriptName;
  const scriptPath = path.join(rootDir, "scripts", platformScriptName);
  const command = isWindows ? "powershell.exe" : scriptPath;
  const commandArgs = isWindows
    ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args]
    : args;

  const { stdout, stderr } = await execFileAsync(command, commandArgs, {
    cwd: rootDir,
    timeout: 45000,
    maxBuffer: 1024 * 1024,
    env: process.env,
  });

  return { stdout, stderr };
}

async function dashboardAction(profileName, action) {
  if (!safeProfileName(profileName)) throw new Error(`Invalid profile name: ${profileName}`);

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

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/dashboard.html";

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
    try {
      const result = await dashboardAction(decodeURIComponent(profileName), action);
      jsonResponse(res, 200, { ok: true, ...result });
    } catch (error) {
      jsonResponse(res, 500, { ok: false, error: error.message });
    }
    return;
  }

  await serveStatic(req, res);
});

server.listen(config.port, config.host, () => {
  console.log(`관리 대시보드: http://${config.host}:${config.port}/dashboard.html?token=${config.token}`);
  console.log(`기본 Brave 게이트웨이 관리 대상: ${config.gatewayHost}:${config.gatewayPort}`);
});

server.on("error", (error) => {
  console.error(`관리 대시보드 시작 실패: ${config.host}:${config.port}`);
  console.error(error.message);
  process.exit(1);
});
