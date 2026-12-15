import "./e2e-crypto-classic.js";

export const { keyFromPassphrase, importKey, deriveKeys, seal, open, buildRequest, frames, HEAD, DATA, END, ERROR } = globalThis.qwenCrypto;
