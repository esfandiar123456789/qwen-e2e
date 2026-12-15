globalThis.qwenCrypto = (() => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reqAAD = encoder.encode("qwen-e2e/v1/req");

  function base64(bytes) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  function base64url(bytes) {
    return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function unbase64url(value) {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid base64url");
    const bytes = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    if (base64url(bytes) !== value) throw new Error("Invalid base64url");
    return bytes;
  }

  async function keyFromPassphrase(text) {
    // Match Python str.strip(), including its handling of Unicode whitespace.
    const password = text.replace(/^[\x09-\x0d\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\x09-\x0d\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g, "");
    const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({
      name: "PBKDF2", hash: "SHA-256", salt: encoder.encode("qwen-e2e v1 passphrase"),
      iterations: 600000,
    }, key, 256));
  }

  async function importKey(text) {
    const bytes = typeof text === "string" ? unbase64url(text.trim()) : text;
    if (!(bytes instanceof Uint8Array || bytes instanceof ArrayBuffer) || bytes.byteLength !== 32) {
      throw new Error("Key must contain 32 raw bytes or their unpadded base64url encoding");
    }
    return crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
  }

  async function deriveKeys(key) {
    const [req, resp] = await Promise.all(["req", "resp"].map(direction =>
      crypto.subtle.deriveKey({
        name: "HKDF", hash: "SHA-256", salt: new Uint8Array(),
        info: encoder.encode("qwen-e2e v1 " + direction),
      }, key, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    ));
    return { req, resp };
  }

  async function seal(key, bytes, aad, nonce = crypto.getRandomValues(new Uint8Array(12))) {
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 }, key, bytes
    ));
    const blob = new Uint8Array(12 + ciphertext.length);
    blob.set(nonce);
    blob.set(ciphertext, 12);
    return base64url(blob);
  }

  async function open(key, blob, aad) {
    const bytes = unbase64url(blob);
    if (bytes.length < 28) throw new Error("Short sealed blob");
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: aad, tagLength: 128 },
      key, bytes.subarray(12)
    ));
  }

  async function buildRequest(key, method, path, contentType = null, body = null, accept = null) {
    const id = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const headers = {};
    if (contentType !== null) headers["content-type"] = contentType;
    if (accept !== null) headers.accept = accept;
    const request = {
      v: 1, id, ts: Math.floor(Date.now() / 1000), method, path,
      headers,
      body_b64: body === null ? null : base64(body),
    };
    return { id, blob: await seal(key, encoder.encode(JSON.stringify(request)), reqAAD) };
  }

  const HEAD = 1, DATA = 2, END = 3, ERROR = 4;

  async function* frames(response, key, id) {
    if (response.status === 404) throw new Error("Server rejected the request: wrong key or passphrase, or this device's clock is off by more than 5 minutes");
    if (response.status !== 200 || !response.body) throw new Error("Relay returned HTTP " + response.status);
    const reader = response.body.getReader();
    let buffer = "", event = null, index = 0, failed = false, ended = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value);
        let newline;
        while ((newline = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          if (line.startsWith(":")) continue;
          if (line.startsWith("data: ") && event === null) {
            event = line.slice(6);
          } else if (line === "") {
            if (event === null) continue;
            if (ended) throw new Error("Frame after END");
            let plaintext;
            try {
              plaintext = await open(key, event, encoder.encode(`qwen-e2e/v1/resp/${id}/${index}`));
            } catch {
              throw new Error("Response frame authentication failed");
            }
            event = null;
            const kind = plaintext[0], payload = plaintext.subarray(1);
            const allowed = index === 0 ? [HEAD] : failed ? [END] : [DATA, ERROR, END];
            if (!allowed.includes(kind) || (kind === END && payload.length !== 0)) {
              throw new Error("Unexpected response frame");
            }
            index++;
            failed = kind === ERROR;
            ended = kind === END;
            yield { kind, payload };
          } else {
            throw new Error("Invalid SSE line");
          }
        }
      }
      if (!ended || event !== null || buffer !== "") {
        throw new Error("Response ended before a complete END");
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // The stream may already have failed.
      }
      reader.releaseLock();
    }
  }

  return { keyFromPassphrase, importKey, deriveKeys, seal, open, buildRequest, frames, HEAD, DATA, END, ERROR };
})();
