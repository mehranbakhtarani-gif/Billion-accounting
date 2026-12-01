/**
 * Opt-in encrypted storage layer for accounting snapshots.
 *
 * Safety contract:
 * - Does not open or mutate the legacy database until migrateLegacySnapshot() is called.
 * - Keeps the legacy snapshot as a rollback copy.
 * - Uses a non-extractable AES-256-GCM device key stored by structured clone in IndexedDB.
 * - Portable backups are separately encrypted with a passphrase-derived key (PBKDF2).
 */
const LEGACY_DB = 'holoo-accounting-local';
const LEGACY_STORE = 'snapshots';
const LEGACY_KEY = 'primary-company';
const SECURE_DB = 'holoo-accounting-secure';
const SECURE_VERSION = 1;
const META = 'metadata';
const DATA = 'encrypted_records';
const DEVICE_KEY_ID = 'device-aes-gcm-v1';
const SNAPSHOT_ID = 'primary-company';
const ACTIVE_ID = 'snapshot-storage-active';
const FORMAT = 'billion-accounting-encrypted-backup';
const FORMAT_VERSION = 1;

type CipherRecord = {
  id: string;
  version: number;
  algorithm: 'AES-GCM';
  iv: string;
  ciphertext: string;
  updatedAt: string;
};

type ActiveMarker = { id: string; active: boolean; activatedAt: string };
type KeyRecord = { id: string; key: CryptoKey; createdAt: string };

function requireCrypto(): Crypto {
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto API is unavailable; encrypted storage cannot be used.');
  return globalThis.crypto;
}
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}
function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function openSecureDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SECURE_DB, SECURE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(DATA)) db.createObjectStore(DATA, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open secure accounting database.'));
    request.onblocked = () => reject(new Error('Secure database upgrade is blocked by another tab.'));
  });
}
function openLegacyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LEGACY_DB);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open legacy accounting database.'));
    request.onupgradeneeded = () => {
      // Never create or upgrade the legacy database as a side effect of encryption.
      request.transaction?.abort();
      reject(new Error('Legacy accounting database does not exist; migration was not performed.'));
    };
  });
}
async function getDeviceKey(db: IDBDatabase): Promise<CryptoKey> {
  const existing = await new Promise<KeyRecord | undefined>((resolve, reject) => {
    const request = db.transaction(META, 'readonly').objectStore(META).get(DEVICE_KEY_ID);
    request.onsuccess = () => resolve(request.result as KeyRecord | undefined);
    request.onerror = () => reject(request.error ?? new Error('Could not read device encryption key.'));
  });
  if (existing?.key) return existing.key;
  const key = await requireCrypto().subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(META, 'readwrite');
    tx.objectStore(META).add({ id: DEVICE_KEY_ID, key, createdAt: new Date().toISOString() } satisfies KeyRecord);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Could not persist device encryption key.'));
    tx.onabort = () => reject(tx.error ?? new Error('Device key creation was aborted.'));
  });
  return key;
}
async function encryptJson(value: unknown, key: CryptoKey): Promise<CipherRecord> {
  const iv = requireCrypto().getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const encrypted = await requireCrypto().subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return {
    id: SNAPSHOT_ID, version: FORMAT_VERSION, algorithm: 'AES-GCM',
    iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(encrypted)), updatedAt: new Date().toISOString(),
  };
}
async function decryptJson<T>(record: CipherRecord, key: CryptoKey): Promise<T> {
  if (record.version !== FORMAT_VERSION || record.algorithm !== 'AES-GCM') throw new Error('Unsupported encrypted accounting record format.');
  const plaintext = await requireCrypto().subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(record.iv) }, key, fromBase64(record.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as T;
}
function readLegacySnapshot(db: IDBDatabase): Promise<Record<string, unknown> | null> {
  if (!db.objectStoreNames.contains(LEGACY_STORE)) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = db.transaction(LEGACY_STORE, 'readonly').objectStore(LEGACY_STORE).get(LEGACY_KEY);
    request.onsuccess = () => resolve((request.result as Record<string, unknown> | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error('Could not read legacy accounting snapshot.'));
  });
}
async function writeLegacySnapshot(db: IDBDatabase, snapshot: Record<string, unknown>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(LEGACY_STORE, 'readwrite');
    tx.objectStore(LEGACY_STORE).put(snapshot, LEGACY_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Could not restore legacy accounting snapshot.'));
    tx.onabort = () => reject(tx.error ?? new Error('Legacy snapshot restore was aborted.'));
  });
}
async function getActive(db: IDBDatabase): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(META, 'readonly').objectStore(META).get(ACTIVE_ID);
    request.onsuccess = () => resolve((request.result as ActiveMarker | undefined)?.active === true);
    request.onerror = () => reject(request.error ?? new Error('Could not read encryption activation marker.'));
  });
}
async function setActive(db: IDBDatabase, active: boolean): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(META, 'readwrite');
    tx.objectStore(META).put({ id: ACTIVE_ID, active, activatedAt: new Date().toISOString() } satisfies ActiveMarker);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Could not update encryption activation marker.'));
    tx.onabort = () => reject(tx.error ?? new Error('Encryption activation update was aborted.'));
  });
}
async function getCipher(db: IDBDatabase): Promise<CipherRecord | undefined> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(DATA, 'readonly').objectStore(DATA).get(SNAPSHOT_ID);
    request.onsuccess = () => resolve(request.result as CipherRecord | undefined);
    request.onerror = () => reject(request.error ?? new Error('Could not read encrypted accounting snapshot.'));
  });
}
async function putCipher(db: IDBDatabase, record: CipherRecord): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DATA, 'readwrite');
    tx.objectStore(DATA).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Could not write encrypted accounting snapshot.'));
    tx.onabort = () => reject(tx.error ?? new Error('Encrypted snapshot write was aborted.'));
  });
}

/** Returns true only after a complete, read-back-verified migration. Legacy data is retained. */
export async function migrateLegacySnapshot(): Promise<{ migrated: boolean; recordCount: number }> {
  const legacy = await openLegacyDb();
  const secure = await openSecureDb();
  try {
    if (await getActive(secure)) throw new Error('Encrypted accounting storage is already active.');
    const snapshot = await readLegacySnapshot(legacy);
    if (!snapshot) return { migrated: false, recordCount: 0 };
    const key = await getDeviceKey(secure);
    const encrypted = await encryptJson(snapshot, key);
    await putCipher(secure, encrypted);
    const verified = await decryptJson<Record<string, unknown>>(encrypted, key);
    if (JSON.stringify(verified) !== JSON.stringify(snapshot)) {
      throw new Error('Migration verification failed; legacy data remains unchanged.');
    }
    await setActive(secure, true);
    return { migrated: true, recordCount: Object.keys(snapshot).length };
  } finally {
    legacy.close();
    secure.close();
  }
}

/** Reads encrypted data when activated; otherwise reads the untouched legacy snapshot. */
export async function loadProtectedAccountingSnapshot<T extends Record<string, unknown>>(): Promise<T | null> {
  const secure = await openSecureDb();
  try {
    if (await getActive(secure)) {
      const record = await getCipher(secure);
      if (!record) throw new Error('Encrypted storage is active but its accounting snapshot is missing.');
      return await decryptJson<T>(record, await getDeviceKey(secure));
    }
  } finally { secure.close(); }
  const legacy = await openLegacyDb();
  try { return await readLegacySnapshot(legacy) as T | null; }
  finally { legacy.close(); }
}

/** Writes to the active encrypted store, or to legacy storage before migration. */
export async function saveProtectedAccountingSnapshot(snapshot: Record<string, unknown>): Promise<void> {
  const secure = await openSecureDb();
  try {
    if (await getActive(secure)) {
      await putCipher(secure, await encryptJson(snapshot, await getDeviceKey(secure)));
      return;
    }
  } finally { secure.close(); }
  const legacy = await openLegacyDb();
  try { await writeLegacySnapshot(legacy, snapshot); }
  finally { legacy.close(); }
}

/** Rollback copies the latest decrypted state back before disabling encryption. */
export async function rollbackEncryptedAccountingStorage(): Promise<void> {
  const secure = await openSecureDb();
  const legacy = await openLegacyDb();
  try {
    if (!(await getActive(secure))) return;
    const record = await getCipher(secure);
    if (!record) throw new Error('Cannot roll back: encrypted accounting snapshot is missing.');
    const latest = await decryptJson<Record<string, unknown>>(record, await getDeviceKey(secure));
    await writeLegacySnapshot(legacy, latest);
    const verified = await readLegacySnapshot(legacy);
    if (JSON.stringify(verified) !== JSON.stringify(latest)) throw new Error('Rollback verification failed; encryption remains active.');
    await setActive(secure, false);
  } finally { secure.close(); legacy.close(); }
}

async function deriveBackupKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  if (passphrase.length < 12) throw new Error('Backup passphrase must contain at least 12 characters.');
  const material = await requireCrypto().subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return requireCrypto().subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 310_000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

/** Portable backup is passphrase-encrypted and can be restored on another offline device. */
export async function exportEncryptedAccountingBackup(passphrase: string): Promise<string> {
  const snapshot = await loadProtectedAccountingSnapshot();
  if (!snapshot) throw new Error('No accounting snapshot is available to back up.');
  const salt = requireCrypto().getRandomValues(new Uint8Array(16));
  const iv = requireCrypto().getRandomValues(new Uint8Array(12));
  const key = await deriveBackupKey(passphrase, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify({ exportedAt: new Date().toISOString(), snapshot }));
  const ciphertext = await requireCrypto().subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return JSON.stringify({
    format: FORMAT, version: FORMAT_VERSION, kdf: 'PBKDF2-SHA256', iterations: 310_000,
    cipher: 'AES-256-GCM', salt: toBase64(salt), iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  });
}

export async function restoreEncryptedAccountingBackup(backupJson: string, passphrase: string): Promise<void> {
  const envelope = JSON.parse(backupJson) as Record<string, unknown>;
  if (envelope.format !== FORMAT || envelope.version !== FORMAT_VERSION ||
      envelope.kdf !== 'PBKDF2-SHA256' || envelope.cipher !== 'AES-256-GCM') {
    throw new Error('Unsupported or invalid encrypted accounting backup.');
  }
  const key = await deriveBackupKey(passphrase, fromBase64(String(envelope.salt)));
  const plaintext = await requireCrypto().subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(String(envelope.iv)) }, key, fromBase64(String(envelope.ciphertext)),
  );
  const decoded = JSON.parse(new TextDecoder().decode(plaintext)) as { snapshot?: Record<string, unknown> };
  if (!decoded.snapshot || typeof decoded.snapshot !== 'object' || Array.isArray(decoded.snapshot)) {
    throw new Error('Backup does not contain a valid accounting snapshot.');
  }
  await saveProtectedAccountingSnapshot(decoded.snapshot);
}

/** Reports only local key presence; it never exports the non-extractable device key. */
export async function getLocalEncryptionKeyStatus(): Promise<{ deviceKeyPresent: boolean; encryptedStorageActive: boolean }> {
  const db = await openSecureDb();
  try {
    const key = await new Promise<KeyRecord | undefined>((resolve, reject) => {
      const request = db.transaction(META, 'readonly').objectStore(META).get(DEVICE_KEY_ID);
      request.onsuccess = () => resolve(request.result as KeyRecord | undefined);
      request.onerror = () => reject(request.error ?? new Error('Could not inspect device key status.'));
    });
    return { deviceKeyPresent: Boolean(key?.key), encryptedStorageActive: await getActive(db) };
  } finally { db.close(); }
}
