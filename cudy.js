"use strict";

// Clean-room LuCI client for Cudy routers. Protocol facts were derived from the
// router's own login page and the public ha-cudy-router documentation; no code
// from that GPL-3.0 project is included here.

const crypto = require("node:crypto");
const { httpFetch } = require("./http");

const TIMEOUT_MS = 8000;
const UA = "Doimus-Cudy/1.0";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function extractInput(html, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`name=["']${escaped}["'][^>]*value=["']([^"']*)["']`, "i"),
    new RegExp(`value=["']([^"']*)["'][^>]*name=["']${escaped}["']`, "i"),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return match[1];
  }
  return "";
}

function plainText(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function readField(text, labels) {
  for (const label of labels) {
    const match = text.match(new RegExp(`${label}\\s*[:=]?\\s*([^\\s,;]+)`, "i"));
    if (match) return match[1].trim();
  }
  return null;
}

function readCbiField(html, labels) {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = html.match(
      new RegExp(
        `id="cbi-table-(\\d+)-content"[\\s\\S]*?<p[^>]*>\\s*${escaped}\\s*</p>[\\s\\S]*?id="cbi-table-\\1-data"[\\s\\S]*?<p[^>]*>([^<]+)</p>`,
        "i",
      ),
    );
    if (match) return match[2].trim();
  }
  return null;
}

function cookieHeader(response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

class CudyClient {
  constructor({ host, username, password, fetchImpl }) {
    const clean = String(host || "").trim();
    this.bases = clean.includes("://")
      ? [clean.replace(/\/+$/, "")]
      : [`http://${clean}`, `https://${clean}`];
    this.base = this.bases[0];
    this.username = username;
    this.password = password;
    this.fetchImpl = fetchImpl || httpFetch;
    this.cookie = "";
    this.model = null;
  }

  url(path) {
    return `${this.base}/cgi-bin/luci/${String(path).replace(/^\/+/, "")}`;
  }

  async request(path, init = {}, retry = true) {
    const requestInit = {
      ...init,
      signal: init.signal || AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": UA, ...(this.cookie ? { Cookie: this.cookie } : {}), ...(init.headers || {}) },
    };
    const response = await this.fetchImpl(this.url(path), requestInit);
    if (response.status === 403 && retry && (await this.login())) {
      return this.request(path, init, false);
    }
    return response;
  }

  async getText(path, retry = true) {
    const response = await this.request(path, { headers: { Referer: this.url("admin/panel") } }, retry);
    if (!response.ok) throw new Error(`LuCI ${path} returned HTTP ${response.status}`);
    const text = await response.text();
    if (/name="luci_password"|kc-form-login/.test(text)) {
      if (retry && (await this.login())) return this.getText(path, false);
      throw new Error(`LuCI ${path} returned the login page`);
    }
    return text;
  }

  async login() {
    let page = null;
    for (const base of this.bases) {
      this.base = base;
      const response = await this.fetchImpl(`${base}/cgi-bin/luci/`, {
        headers: { "User-Agent": UA, Accept: "text/html" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const html = await response.text();
      if (!/name="luci_password"/.test(html)) continue;
      page = { html, cookies: cookieHeader(response) };
      break;
    }
    if (!page) throw new Error("no Cudy login page found at the configured address");

    const csrf = extractInput(page.html, "_csrf");
    const token = extractInput(page.html, "token");
    const salt = extractInput(page.html, "salt");
    if (!salt || !token) throw new Error("Cudy login page has no salt/token pair");

    const hw = page.html.match(/<span>HW:\s*([^<]+)<\/span>/i);
    this.model = hw ? hw[1].trim() : null;

    const h1 = sha256(`${this.password}${salt}`);
    const passwordHash = sha256(`${h1}${token}`);
    const body = new URLSearchParams({
      _csrf: csrf,
      token,
      salt,
      luci_username: this.username,
      luci_password: passwordHash,
      luci_language: extractInput(page.html, "luci_language") || "en",
      zonename: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      timeclock: String(Math.floor(Date.now() / 1000)),
    }).toString();

    const response = await this.fetchImpl(this.url(""), {
      method: "POST",
      headers: {
        "User-Agent": UA,
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: page.cookies,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const cookies = cookieHeader(response);
    this.cookie = cookies || page.cookies;
    if (!this.cookie) throw new Error(`Cudy rejected the login (HTTP ${response.status})`);

    const panel = await this.getText("admin/panel");
    if (/name="luci_password"/.test(panel)) throw new Error("Cudy login did not open the admin panel");
    return true;
  }

  async getState() {
    const panel = await this.getText("admin/panel");
    const system = await this.getText("admin/system/status");
    const devices = await this.getText("admin/network/devices/devlist?detail=1");
    let wan = "";
    try {
      wan = await this.getText("admin/network/wan/status?detail=1&iface=wan");
    } catch (_) {
      // Some access-point firmwares have no WAN page; the rest of the state is still useful.
    }

    const systemText = plainText(`${system} ${panel}`);
    const clientRows = devices.match(/id="cbi-table-/g) || [];

    return {
      router_model: this.model,
      router_firmware: readField(systemText, ["Firmware Version", "Firmware"]),
      uptime: readCbiField(system, ["Uptime"]),
      wan_ip: readCbiField(wan, ["IP Address", "Public IP"]),
      clients: clientRows.length || null,
      online: true,
    };
  }

  async reboot() {
    await this.getText("admin/panel");
    const boundary = "----DoimusCudyReboot";
    const response = await this.request("admin/system/reboot/reboot", {
      method: "POST",
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        Origin: this.base,
        "X-Requested-With": "XMLHttpRequest",
      },
      body: `--${boundary}--\r\n`,
    });
    if (response.status !== 200 && response.status !== 302) {
      throw new Error(`Cudy rejected the reboot (HTTP ${response.status})`);
    }
    return true;
  }
}

module.exports = { CudyClient, extractInput, plainText, readField, readCbiField, sha256 };
