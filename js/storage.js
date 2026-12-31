// 100% Local Browser Storage for FaceRehab Web (IndexedDB with automatic localStorage fallback).
// Zero cloud servers — all check-in records & optional thumbnails stay strictly on the user's device.

const DB_NAME = "FaceRehabWebDB_v1";
const STORE_NAME = "sessions";
const LS_FALLBACK_KEY = "facerehab_web_sessions_v1";

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
  });
}

function readLsFallback() {
  try {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeLsFallback(list) {
  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(list));
  } catch (err) {
    console.warn("localStorage quota exceeded:", err);
  }
}

export async function listSessions() {
  let rows = [];
  try {
    const db = await openDb();
    rows = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    rows = readLsFallback();
  }
  // Sort newest first
  rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return rows;
}

export function buildTrendFromSessions(sessions) {
  // Chronological oldest -> newest
  return [...sessions]
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    .map((s) => ({
      id: s.id,
      created_at: s.created_at,
      overall_score: s.overall_score,
      region_scores: s.region_scores || {},
      note: s.note || "",
    }));
}

function shrinkDataUrl(dataUrl, maxSide = 440) {
  return new Promise((resolve) => {
    if (!dataUrl) {
      resolve("");
      return;
    }
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL("image/jpeg", 0.78));
    };
    img.onerror = () => resolve("");
    img.src = dataUrl;
  });
}

function localIsoNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export async function saveSession({ privacy_no_photo, note, affected_side, actions }) {
  if (!actions || actions.length === 0) {
    throw new Error("没有可保存的分析结果。");
  }
  const regionKeys = ["brow", "eye", "cheek", "mouth", "midline"];
  const regionScores = {};
  for (const k of regionKeys) {
    const vals = actions.map((a) => a.region_scores?.[k]).filter((v) => typeof v === "number");
    regionScores[k] = vals.length
      ? Math.round((vals.reduce((acc, x) => acc + x, 0) / vals.length) * 10) / 10
      : 0;
  }
  const overall =
    Math.round(
      (actions.reduce((acc, a) => acc + (Number(a.overall_score) || 0), 0) / actions.length) * 10
    ) / 10;

  const synkinesis = [];
  actions.forEach((a) => {
    (a.synkinesis || []).forEach((s) => synkinesis.push(s));
  });

  const savedActions = [];
  for (const a of actions) {
    const thumb = privacy_no_photo ? "" : await shrinkDataUrl(a.overlay_image, 440);
    savedActions.push({
      action_type: a.action_type,
      action_label: a.action_label,
      overall_score: a.overall_score,
      region_scores: a.region_scores,
      metrics: a.metrics,
      overlay_url: thumb,
    });
  }

  const record = {
    id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    created_at: localIsoNow(),
    overall_score: overall,
    region_scores: regionScores,
    privacy_no_photo: Boolean(privacy_no_photo),
    note: String(note || "").slice(0, 200),
    affected_side: affected_side || "unknown",
    synkinesis,
    actions: savedActions,
  };

  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const list = readLsFallback();
    list.unshift(record);
    writeLsFallback(list);
  }
  return record;
}

export async function deleteSession(id) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const list = readLsFallback().filter((s) => s.id !== id);
    writeLsFallback(list);
  }
}

export async function importSessions(records) {
  if (!Array.isArray(records)) throw new Error("备份文件格式不正确。");
  let imported = 0;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      for (const rec of records) {
        if (rec && rec.id && rec.created_at && typeof rec.overall_score === "number") {
          store.put(rec);
          imported++;
        }
      }
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const cur = readLsFallback();
    const map = new Map(cur.map((x) => [x.id, x]));
    for (const rec of records) {
      if (rec && rec.id && rec.created_at && typeof rec.overall_score === "number") {
        map.set(rec.id, rec);
        imported++;
      }
    }
    writeLsFallback(Array.from(map.values()));
  }
  return imported;
}
