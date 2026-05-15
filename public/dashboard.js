const tokenInput = document.querySelector("#token");
const refreshButton = document.querySelector("#refresh");
const initConfigButton = document.querySelector("#init-config");
const addProfileButton = document.querySelector("#add-profile");
const saveConfigButton = document.querySelector("#save-config");
const summary = document.querySelector("#summary");
const notice = document.querySelector("#notice");
const profilesEl = document.querySelector("#profiles");
const profileEditorRows = document.querySelector("#profile-editor-rows");
const output = document.querySelector("#output");

const query = new URLSearchParams(location.search);
const urlToken = query.get("token") || localStorage.getItem("brave-control-token") || "";
let latestState = null;

tokenInput.value = urlToken;

const actionLabels = {
  startStack: "전체 시작",
  stopStack: "전체 중지",
  startBrave: "Brave 시작",
  stopBrave: "Brave 중지",
  startGateway: "게이트웨이 시작",
  stopGateway: "게이트웨이 중지",
};

function profileKindLabel(kind) {
  return kind === "default" ? "기본" : "관리";
}

function proxyLabel(proxy) {
  return !proxy || proxy === "direct" ? "직접 연결" : proxy;
}

function token() {
  const value = tokenInput.value.trim();
  if (value) localStorage.setItem("brave-control-token", value);
  return value;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "x-brave-token": token(),
      ...(options.headers || {}),
    },
  });
  const body = await response.json();
  if (!response.ok || body.ok === false) {
    throw new Error(body.error || `HTTP ${response.status}`);
  }
  return body;
}

function pill(active, text) {
  return `<span class="status-pill ${active ? "on" : "off"}">${text}</span>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function linkifyText(value) {
  const text = String(value ?? "");
  const urlPattern = /https?:\/\/[^\s<]+/g;
  let html = "";
  let lastIndex = 0;

  for (const match of text.matchAll(urlPattern)) {
    const url = match[0];
    html += escapeHtml(text.slice(lastIndex, match.index));
    html += `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a>`;
    lastIndex = match.index + url.length;
  }

  html += escapeHtml(text.slice(lastIndex));
  return html;
}

function setOutput(value) {
  output.hidden = false;
  output.innerHTML = linkifyText(value);
}

function renderNotice(state) {
  if (state.profilesConfigExists) {
    notice.hidden = true;
    return;
  }

  notice.hidden = false;
  notice.innerHTML = `
    <strong>.brave-profiles 없음</strong>
    <span>여러 프로필을 관리하려면 설정 파일을 먼저 만들어야 합니다.</span>
  `;
}

function profileCard(profile, currentName) {
  const isCurrent = profile.name === currentName;
  return `
    <article class="profile-card" data-profile="${escapeHtml(profile.name)}">
      <header>
        <div>
          <h2>${escapeHtml(profile.name)} ${isCurrent ? '<span class="current-tag">현재</span>' : ""}</h2>
          <p>${escapeHtml(profileKindLabel(profile.kind))} · 프록시: ${escapeHtml(proxyLabel(profile.proxy))}</p>
        </div>
        <div class="profile-status">
          ${pill(profile.cdpListening, `CDP ${profile.cdpPort}`)}
          ${pill(profile.gatewayListening, `게이트웨이 ${profile.gatewayPort}`)}
        </div>
      </header>

      <dl>
        <div><dt>CDP</dt><dd>127.0.0.1:${escapeHtml(profile.cdpPort)}</dd></div>
        <div><dt>게이트웨이</dt><dd>${escapeHtml(profile.gatewayHost)}:${escapeHtml(profile.gatewayPort)}</dd></div>
        <div><dt>Brave PID</dt><dd>${escapeHtml(profile.bravePid || "-")} ${profile.bravePidRunning ? "실행 중" : ""}</dd></div>
        <div><dt>서버 PID</dt><dd>${escapeHtml(profile.gatewayPid || "-")} ${profile.gatewayPidRunning ? "실행 중" : ""}</dd></div>
        <div><dt>프로필 경로</dt><dd>${escapeHtml(profile.userDataDir)}</dd></div>
        ${profile.startUrl ? `<div><dt>시작 주소</dt><dd>${escapeHtml(profile.startUrl)}</dd></div>` : ""}
      </dl>

      <div class="profile-links">
        ${profile.remoteUrl ? `<a href="${escapeHtml(profile.remoteUrl)}" target="_blank" rel="noreferrer">원격 접속</a>` : ""}
      </div>

      <div class="profile-actions">
        <button type="button" data-action="startStack">${actionLabels.startStack}</button>
        <button type="button" data-action="stopStack">${actionLabels.stopStack}</button>
        <button type="button" data-action="startBrave">${actionLabels.startBrave}</button>
        <button type="button" data-action="stopBrave">${actionLabels.stopBrave}</button>
        <button type="button" data-action="startGateway">${actionLabels.startGateway}</button>
        <button type="button" data-action="stopGateway">${actionLabels.stopGateway}</button>
      </div>
    </article>
  `;
}

function editorRow(profile) {
  return `
    <div class="profile-editor-row" data-profile-row>
      <label>
        <span>프로필명</span>
        <input data-field="name" value="${escapeHtml(profile.name)}" autocomplete="off">
      </label>
      <label>
        <span>CDP 포트</span>
        <input data-field="cdpPort" value="${escapeHtml(profile.cdpPort)}" inputmode="numeric" autocomplete="off">
      </label>
      <label>
        <span>게이트웨이 포트</span>
        <input data-field="gatewayPort" value="${escapeHtml(profile.gatewayPort)}" inputmode="numeric" autocomplete="off">
      </label>
      <label>
        <span>프록시</span>
        <input data-field="proxy" value="${escapeHtml(profile.proxy || "direct")}" autocomplete="off">
      </label>
      <label>
        <span>시작 주소</span>
        <input data-field="startUrl" value="${escapeHtml(profile.startUrl || "")}" autocomplete="off">
      </label>
      <button type="button" data-remove-profile>삭제</button>
    </div>
  `;
}

function renderEditor(state) {
  const managed = state.profiles.filter((profile) => profile.kind === "managed");
  profileEditorRows.innerHTML = managed.length
    ? managed.map(editorRow).join("")
    : '<p class="empty-state">관리 프로필 없음</p>';
}

function readEditorProfiles() {
  return [...profileEditorRows.querySelectorAll("[data-profile-row]")].map((row) => ({
    name: row.querySelector('[data-field="name"]').value.trim(),
    cdpPort: row.querySelector('[data-field="cdpPort"]').value.trim(),
    gatewayPort: row.querySelector('[data-field="gatewayPort"]').value.trim(),
    proxy: row.querySelector('[data-field="proxy"]').value.trim() || "direct",
    startUrl: row.querySelector('[data-field="startUrl"]').value.trim(),
  }));
}

function nextAvailableProfile() {
  const rows = readEditorProfiles();
  const usedNames = new Set((latestState?.profiles || []).map((profile) => profile.name));
  const usedCdpPorts = new Set((latestState?.profiles || []).map((profile) => Number(profile.cdpPort)));
  const usedGatewayPorts = new Set((latestState?.profiles || []).map((profile) => Number(profile.gatewayPort)));

  for (const profile of rows) {
    usedNames.add(profile.name);
    usedCdpPorts.add(Number(profile.cdpPort));
    usedGatewayPorts.add(Number(profile.gatewayPort));
  }

  let index = rows.length + 1;
  let name = `hordes-alt${index}`;
  while (usedNames.has(name)) {
    index += 1;
    name = `hordes-alt${index}`;
  }

  let cdpPort = 9223;
  while (usedCdpPorts.has(cdpPort)) cdpPort += 1;

  let gatewayPort = 8788;
  while (usedGatewayPorts.has(gatewayPort)) gatewayPort += 1;

  return { name, cdpPort, gatewayPort, proxy: "direct", startUrl: "https://hordes.io" };
}

async function load({ clearOutput = true } = {}) {
  profilesEl.innerHTML = "";
  if (clearOutput) output.hidden = true;
  summary.textContent = "불러오는 중";

  const state = await api("/api/dashboard");
  latestState = state;
  renderNotice(state);
  renderEditor(state);
  summary.textContent = state.mode === "dashboard"
    ? `관리 서버 ${state.dashboardPort} · 기본 CDP ${state.currentCdpOrigin} · 기본 게이트웨이 ${state.currentGatewayPort}`
    : `현재: ${state.currentProfileName} · CDP ${state.currentCdpOrigin} · 게이트웨이 ${state.currentGatewayPort}`;
  profilesEl.innerHTML = state.profiles.map((profile) => profileCard(profile, state.currentProfileName)).join("");
}

async function runAction(profileName, action) {
  setOutput(`${profileName}에서 '${actionLabels[action] || action}' 실행 중...`);

  const result = await api(`/api/dashboard/profiles/${encodeURIComponent(profileName)}/${action}`, {
    method: "POST",
  });

  setOutput([result.stdout, result.stderr].filter(Boolean).join("\n") || "완료");
  if (result.disconnecting) {
    summary.textContent = "게이트웨이 중지 중";
    return;
  }
  await load({ clearOutput: false });
}

async function saveProfiles() {
  setOutput("설정 저장 중...");

  const result = await api("/api/dashboard/profiles-config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ profiles: readEditorProfiles() }),
  });

  setOutput(`프로필 ${result.count}개 저장 완료: ${result.path}`);
  await load({ clearOutput: false });
}

profilesEl.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const card = button.closest(".profile-card");
  const profileName = card.dataset.profile;
  const action = button.dataset.action;

  try {
    await runAction(profileName, action);
  } catch (error) {
    setOutput(error.message);
  }
});

profileEditorRows.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-profile]");
  if (!button) return;

  button.closest("[data-profile-row]").remove();
  if (!profileEditorRows.querySelector("[data-profile-row]")) {
    profileEditorRows.innerHTML = '<p class="empty-state">관리 프로필 없음</p>';
  }
});

refreshButton.addEventListener("click", () => {
  load().catch((error) => {
    summary.textContent = error.message;
  });
});

initConfigButton.addEventListener("click", async () => {
  try {
    const result = await api("/api/dashboard/init-profiles", { method: "POST" });
    setOutput(result.created
      ? `설정 파일 생성 완료: ${result.path}`
      : `이미 설정 파일이 있습니다: ${result.path}`);
    await load({ clearOutput: false });
  } catch (error) {
    setOutput(error.message);
  }
});

addProfileButton.addEventListener("click", () => {
  const placeholder = profileEditorRows.querySelector(".empty-state");
  if (placeholder) placeholder.remove();
  profileEditorRows.insertAdjacentHTML("beforeend", editorRow(nextAvailableProfile()));
});

saveConfigButton.addEventListener("click", () => {
  saveProfiles().catch((error) => {
    setOutput(error.message);
  });
});

tokenInput.addEventListener("change", () => {
  token();
});

load().catch((error) => {
  summary.textContent = error.message;
});
