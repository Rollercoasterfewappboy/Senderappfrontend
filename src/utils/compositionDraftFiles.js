const databaseName = 'inboxguaranteed-composition-drafts';
const storeName = 'files';
let databasePromise;

function openDatabase() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(storeName)) {
          request.result.createObjectStore(storeName, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Unable to open local attachment storage'));
    });
  }
  return databasePromise;
}

export async function saveCompositionDraftFiles(id, files) {
  const database = await openDatabase();
  if (!database) return false;
  const records = (files || []).map((file) => ({
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
    file,
  }));
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    if (records.length) store.put({ id, files: records });
    else store.delete(id);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Unable to save draft attachments'));
    transaction.onabort = () => reject(transaction.error || new Error('Draft attachment save was aborted'));
  });
  return true;
}

export async function loadCompositionDraftFiles(id) {
  const database = await openDatabase();
  if (!database) return [];
  return new Promise((resolve, reject) => {
    const request = database.transaction(storeName, 'readonly').objectStore(storeName).get(id);
    request.onsuccess = () => {
      const records = request.result?.files || [];
      resolve(records.map(({ name, type, lastModified, file }) => {
        if (typeof File !== 'undefined' && file instanceof File) return file;
        if (typeof File !== 'undefined' && file instanceof Blob) {
          return new File([file], name, { type, lastModified });
        }
        return null;
      }).filter(Boolean));
    };
    request.onerror = () => reject(request.error || new Error('Unable to restore draft attachments'));
  });
}
