globalThis.qwenConfig = (() => {
  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("qwen-e2e", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("config");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function access(mode, operation) {
    const db = await openDB();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction("config", mode);
        const request = operation(transaction.objectStore("config"));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error || request.error);
      });
    } finally {
      db.close();
    }
  }

  return {
    load: () => access("readonly", store => store.get("connection")),
    save: config => access("readwrite", store => store.put(config, "connection")),
  };
})();
