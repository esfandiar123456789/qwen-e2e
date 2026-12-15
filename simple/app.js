import { importKey, deriveKeys, buildRequest, frames, HEAD, DATA, ERROR } from "../e2e-crypto.js";

const byId = id => document.getElementById(id);
const endpoint = byId("endpoint"), key = byId("key"), status = byId("status");
const conversations = byId("conversations"), messages = byId("messages");
const prompt = byId("prompt"), image = byId("image"), effort = byId("effort");
const send = byId("send"), stop = byId("stop"), test = byId("test");
const encoder = new TextEncoder();
const chats = JSON.parse(localStorage.getItem("qwen-chats") || "[]");
let current = chats.find(chat => chat.id === localStorage.getItem("qwen-current"));
let controller = null;
const messageViews = new WeakMap();
endpoint.value = localStorage.getItem("qwen-endpoint") || "";
key.value = localStorage.getItem("qwen-key") || "";
byId("settings").open = !endpoint.value || !key.value;
for (const input of [endpoint, key]) {
  input.addEventListener("input", () => localStorage.setItem("qwen-" + input.id, input.value.trim()));
}

function newChat() {
  current = { id: crypto.randomUUID(), messages: [] };
  chats.unshift(current);
  save();
  render();
}

function save() {
  localStorage.setItem("qwen-chats", JSON.stringify(chats));
  localStorage.setItem("qwen-current", current.id);
}

function format(container, text) {
  container.replaceChildren();
  const fence = /^ {0,3}```[^\n]*\n([\s\S]*?)(?:^ {0,3}```[ \t]*(?:\n|$)|(?![\s\S]))/gm;
  let offset = 0;
  function plain(value) {
    if (!value) return;
    const span = document.createElement("span");
    span.className = "plain";
    span.textContent = value;
    container.append(span);
  }
  for (const match of text.matchAll(fence)) {
    plain(text.slice(offset, match.index));
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = match[1];
    pre.append(code);
    container.append(pre);
    offset = match.index + match[0].length;
  }
  plain(text.slice(offset));
}

function messageText(message) {
  return typeof message.content === "string" ? message.content :
    message.content.find(part => part.type === "text")?.text || "";
}

function displayMessage(message) {
  const article = document.createElement("article");
  const name = document.createElement("strong");
  name.textContent = message.role === "user" ? "You" : "Assistant";
  article.append(name);
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Reasoning";
  const reasoning = document.createElement("div");
  details.append(summary, reasoning);
  article.append(details);
  const answer = document.createElement("div");
  article.append(answer);
  if (Array.isArray(message.content)) {
    const part = message.content.find(part => part.type === "image_url");
    if (part) {
      const preview = document.createElement("img");
      preview.alt = "Attached image";
      preview.src = part.image_url.url;
      article.append(preview);
    }
  }
  messages.append(article);
  function update() {
    details.hidden = !message.reasoning;
    format(reasoning, message.reasoning || "");
    format(answer, messageText(message));
  }
  update();
  messageViews.set(message, update);
}

function updateConversations() {
  conversations.replaceChildren(...chats.map(chat => {
    const title = chat.messages.length ? messageText(chat.messages[0]).trim().slice(0, 60) : "";
    return new Option(title || (chat.messages.length ? "Image chat" : "New chat"), chat.id);
  }));
  conversations.value = current.id;
}

function render() {
  updateConversations();
  messages.replaceChildren();
  for (const message of current.messages) displayMessage(message);
}

if (current) render();
else if (chats.length) {
  current = chats[0];
  render();
} else newChat();

byId("new").addEventListener("click", newChat);
conversations.addEventListener("change", () => {
  current = chats.find(chat => chat.id === conversations.value);
  save();
  render();
});

async function settings() {
  const url = new URL(endpoint.value.trim());
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
      || url.username || url.password || url.search || url.hash) {
    throw new Error("Use an HTTPS endpoint URL");
  }
  return { url: url.href.replace(/\/+$/, ""), keys: await deriveKeys(await importKey(key.value)) };
}

async function relay(config, method, path, body, signal, onData) {
  const { keys, url } = config;
  const { id, blob } = await buildRequest(keys.req, method, path,
    body === null ? null : "application/json", body === null ? null : encoder.encode(JSON.stringify(body)));
  const response = await fetch(url + "/e2e/v1", {
    method: "POST", headers: { "Content-Type": "text/plain" }, body: blob,
    signal, credentials: "omit", redirect: "error",
  });
  const decoder = new TextDecoder("utf-8");
  let head, error, errorBody = "";
  for await (const { kind, payload } of frames(response, keys.resp, id)) {
    if (kind === HEAD) {
      head = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
      if (!Number.isInteger(head.status) || head.status < 100 || head.status > 599
          || typeof head.headers?.["content-type"] !== "string") throw new Error("Invalid response HEAD");
    } else if (kind === ERROR) {
      error = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload)).error;
      if (typeof error !== "string" || !error) throw new Error("Invalid response ERROR");
    } else if (kind === DATA) {
      const text = decoder.decode(payload, { stream: true });
      if (head.status >= 200 && head.status < 300) onData(text);
      else errorBody += text;
    }
  }
  if (error) throw new Error(error);
  const remaining = decoder.decode();
  if (head.status < 200 || head.status >= 300) {
    errorBody += remaining;
    let message;
    try { message = JSON.parse(errorBody).error?.message; } catch { /* No JSON error message. */ }
    throw new Error(message || "Upstream returned HTTP " + head.status);
  }
  if (remaining) onData(remaining);
}

async function modelId(config, signal) {
  let body = "";
  await relay(config, "GET", "/v1/models", null, signal, text => { body += text; });
  const model = JSON.parse(body).data?.[0]?.id;
  if (typeof model !== "string" || !model) throw new Error("No model found");
  return model;
}

test.addEventListener("click", async () => {
  test.disabled = true;
  status.textContent = "Testing connection…";
  try {
    status.textContent = "Model " + await modelId(await settings());
  } catch (error) {
    status.textContent = error.message;
  } finally {
    test.disabled = false;
  }
});

async function jpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const source = new Image();
    source.src = url;
    await source.decode();
    const scale = Math.min(1, 1536 / Math.max(source.naturalWidth, source.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function upstreamSSE(onDelta) {
  let buffer = "";
  let data = [];
  return text => {
    buffer += text;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      if (line === "" && data.length) {
        const event = data.join("\n");
        data = [];
        if (event === "[DONE]") continue;
        const value = JSON.parse(event);
        if (value.error) throw new Error(value.error.message || "Upstream chat failed");
        if (value.choices?.[0]?.delta) onDelta(value.choices[0].delta);
      }
    }
  };
}

stop.addEventListener("click", () => controller?.abort());
byId("composer").addEventListener("submit", async event => {
  event.preventDefault();
  const text = prompt.value.trim();
  const file = image.files[0];
  if (controller || (!text && !file)) return;
  const chat = current;
  const level = effort.value;
  const job = new AbortController();
  controller = job;
  send.disabled = true;
  stop.disabled = false;
  status.textContent = "Connecting…";
  try {
    const config = await settings();
    const model = await modelId(config, job.signal);
    const content = file ? [{ type: "text", text },
      { type: "image_url", image_url: { url: await jpeg(file) } }] : text;
    job.signal.throwIfAborted();
    chat.messages.push({ role: "user", content });
    const history = chat.messages.map(({ role, content }) => ({ role, content }));
    const answer = { role: "assistant", content: "", reasoning: "" };
    chat.messages.push(answer);
    if (current === chat) {
      prompt.value = "";
      image.value = "";
      updateConversations();
      displayMessage(chat.messages[chat.messages.length - 2]);
      displayMessage(answer);
    }
    save();
    const kwargs = { enable_thinking: Boolean(level) };
    if (level) kwargs.reasoning_effort = level;
    status.textContent = "Generating…";
    await relay(config, "POST", "/v1/chat/completions", {
      model, messages: history, stream: true, chat_template_kwargs: kwargs,
    }, job.signal, upstreamSSE(delta => {
      if (typeof delta.content === "string") answer.content += delta.content;
      if (typeof delta.reasoning_content === "string") answer.reasoning += delta.reasoning_content;
      if (current === chat) messageViews.get(answer)?.();
    }));
    status.textContent = "";
  } catch (error) {
    status.textContent = job.signal.aborted ? "Stopped" : error.message;
  } finally {
    controller = null;
    send.disabled = false;
    stop.disabled = true;
    try { save(); } catch (error) { status.textContent = error.message; }
  }
});
