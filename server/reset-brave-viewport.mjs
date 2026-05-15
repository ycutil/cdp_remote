#!/usr/bin/env node

const cdpOrigin = process.env.BRAVE_CDP_ORIGIN || `http://${process.env.BRAVE_REMOTE_HOST || "127.0.0.1"}:${process.env.BRAVE_REMOTE_PORT || 9222}`;
const forcePageFit = process.env.BRAVE_FORCE_PAGE_FIT === "1";

async function cdpFetch(pathname) {
  const response = await fetch(`${cdpOrigin}${pathname}`);
  if (!response.ok) {
    throw new Error(`CDP HTTP ${response.status} for ${pathname}`);
  }
  return response.json();
}

class CdpConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.callbacks = new Map();
  }

  async connect() {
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
    if (!message.id) return;

    const callback = this.callbacks.get(message.id);
    if (!callback) return;

    this.callbacks.delete(message.id);
    if (message.error) {
      callback.reject(new Error(message.error.message || "CDP command failed"));
    } else {
      callback.resolve(message.result);
    }
  }

  send(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });

    return new Promise((resolve, reject) => {
      this.callbacks.set(id, { resolve, reject });
      this.ws.send(payload);
    });
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

const targets = await cdpFetch("/json/list");
const pages = targets.filter((target) => target.type === "page" && target.webSocketDebuggerUrl);

if (pages.length === 0) {
  console.log("No Brave page targets found.");
  process.exit(0);
}

let resetCount = 0;

for (const page of pages) {
  const cdp = new CdpConnection(page.webSocketDebuggerUrl);
  await cdp.connect();

  await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      document.getElementById("brave-remote-force-page-fit")?.remove();

      for (const element of [document.documentElement, document.body]) {
        if (!element) continue;
        for (const property of ["width", "height", "minWidth", "minHeight", "margin", "overflow", "background"]) {
          element.style[property] = "";
        }
      }

      for (const element of document.querySelectorAll("#root, #app, #game, .game, .app")) {
        for (const property of ["width", "height", "maxWidth", "maxHeight"]) {
          element.style[property] = "";
        }
      }

      for (const canvas of document.querySelectorAll("canvas")) {
        for (const property of ["width", "height", "maxWidth", "maxHeight", "display"]) {
          canvas.style[property] = "";
        }
      }

      window.dispatchEvent(new Event("resize"));
      setTimeout(() => window.dispatchEvent(new Event("resize")), 100);
      setTimeout(() => window.dispatchEvent(new Event("resize")), 500);
      return { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
    })()`,
    returnByValue: true,
  }).catch(() => {});

  if (forcePageFit) {
    await cdp.send("Runtime.evaluate", {
      expression: `(() => {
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
        return { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
      })()`,
      returnByValue: true,
    }).catch(() => {});
  }

  cdp.close();
  resetCount += 1;
}

console.log(`Cleared Brave viewport override on ${resetCount} page target(s).`);
if (forcePageFit) {
  console.log("Applied page fit CSS because BRAVE_FORCE_PAGE_FIT=1.");
}
