const databaseName = 'inboxguaranteed-persistent-imports';
const storeName = 'files';
let databasePromise;

function openDatabase(required = true) {
  if (!globalThis.indexedDB) {
    if (required) throw new Error('Persistent local import storage is unavailable in this browser.');
    return Promise.resolve(null);
  }
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(storeName)) {
          request.result.createObjectStore(storeName, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Unable to open persistent import storage.'));
    });
  }
  return databasePromise;
}

export async function savePersistentImportFiles(product, jobId, files) {
  const database = await openDatabase();
  const savedFiles = files.map((file) => ({
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
    file,
    nextBatchIndex: 0,
  }));
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    transaction.objectStore(storeName).put({ id: `${product}:${jobId}`, product, jobId, files: savedFiles });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Unable to preserve selected import files.'));
    transaction.onabort = () => reject(transaction.error || new Error('Preserving selected import files was aborted.'));
  });
}

export async function loadPersistentImportFiles(product, jobId) {
  const database = await openDatabase(false);
  if (!database) return null;
  const record = await new Promise((resolve, reject) => {
    const request = database.transaction(storeName, 'readonly').objectStore(storeName).get(`${product}:${jobId}`);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Unable to restore selected import files.'));
  });
  if (!record) return null;
  const files = record.files.map((item) => {
    const file = item.file instanceof File
      ? item.file
      : new File([item.file], item.name, { type: item.type, lastModified: item.lastModified });
    return { ...item, file };
  });
  return { ...record, files };
}

export async function savePersistentImportProgress(product, jobId, fileIndex, nextBatchIndex) {
  const database = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    const request = store.get(`${product}:${jobId}`);
    request.onsuccess = () => {
      const record = request.result;
      if (!record || !record.files[fileIndex]) {
        transaction.abort();
        return;
      }
      record.files[fileIndex].nextBatchIndex = nextBatchIndex;
      store.put(record);
    };
    request.onerror = () => reject(request.error || new Error('Unable to update import progress.'));
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Unable to update import progress.'));
    transaction.onabort = () => reject(transaction.error || new Error('Import progress update was aborted.'));
  });
}

export async function clearPersistentImportFiles(product, jobId) {
  const database = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    transaction.objectStore(storeName).delete(`${product}:${jobId}`);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Unable to clear completed import files.'));
    transaction.onabort = () => reject(transaction.error || new Error('Clearing completed import files was aborted.'));
  });
}
