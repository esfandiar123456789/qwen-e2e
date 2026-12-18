import { keyFromPassphrase, importKey, deriveKeys } from "./e2e-crypto.js";
import "./config.js";
import "./sw-core.js";

const form = document.querySelector("#settings");
const endpoint = document.querySelector("#endpoint");
const credential = document.querySelector("#credential");
const credentialName = document.querySelector("#credential-name");
const test = document.querySelector("#test");
const chat = document.querySelector("#chat");
const status = document.querySelector("#status");
let config;
let workerReady;

function report(error) {
  status.textContent = error.message;
}

function updateButtons() {
  test.disabled = !config;
  chat.disabled = !config || !workerReady;
}

function tunnelOrigin(text) {
  const url = new URL(text.trim());
  if (url.protocol !== "https:" || !url.hostname.endsWith(".trycloudflare.com") ||
      url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter the HTTPS origin of your Cloudflare quick tunnel.");
  }
  return url.origin;
}

for (const radio of form.elements.format) {
  radio.addEventListener("change", () => {
    credential.value = "";
    credentialName.textContent = radio.value === "key" ? "43-character base64url key" : "Passphrase";
  });
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  const save = event.submitter;
  if (save) save.disabled = true;
  try {
    const remote = tunnelOrigin(endpoint.value);
    const text = credential.value.trim();
    // A 43-character base64url string is always the raw key, whichever option is selected.
    const master = /^[A-Za-z0-9_-]{43}$/.test(text) ? text : await keyFromPassphrase(text);
    const keys = await deriveKeys(await importKey(master));
    const next = { endpoint: remote, ...keys };
    await qwenConfig.save(next);
    config = next;
    credential.value = "";
    status.textContent = "Connection saved.";
  } catch (error) {
    report(error);
  } finally {
    if (save) save.disabled = false;
    updateButtons();
  }
});

async function testConnection() {
  const request = new Request(new URL("./ui/v1/models", location.href));
  const response = await qwenSW.handleRequest(request, "/v1/models", config);
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error?.message || "Server returned HTTP " + response.status);
  }
  const { data } = await response.json();
  if (typeof data?.[0]?.id !== "string") throw new Error("No model ID returned.");
  return data[0].id;
}

test.addEventListener("click", async () => {
  test.disabled = true;
  status.textContent = "Testing saved connection…";
  try {
    status.textContent = "Connected to " + await testConnection();
  } catch (error) {
    report(error);
  } finally {
    updateButtons();
  }
});

chat.addEventListener("click", () => location.assign("./ui/"));

async function initialize() {
  config = await qwenConfig.load();
  if (config) endpoint.value = config.endpoint;
  let published;
  try {
    const response = await fetch("./tunnel.json", { cache: "no-store" });
    if (response.ok) published = tunnelOrigin((await response.json()).remote);
  } catch {}
  if (published && published !== config?.endpoint) {
    endpoint.value = published;
    if (config) {
      config = { ...config, endpoint: published };
      await qwenConfig.save(config);
    }
  }
  updateButtons();
  await navigator.serviceWorker.register("./sw.js", { scope: "./" });
  await navigator.serviceWorker.ready;
  workerReady = true;
  updateButtons();
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (config && standalone && !new URLSearchParams(location.search).has("settings")) {
    status.textContent = "Connecting…";
    status.textContent = "Connected to " + await testConnection();
    location.replace("./ui/");
  }
}

initialize().catch(report);
