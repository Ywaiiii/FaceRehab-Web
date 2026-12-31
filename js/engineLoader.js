// 颜复 FaceRehab Web — Resilient Streaming Engine Loader
// Features:
// 1. Real byte-level progress bar (0-100%, MB, live speed)
// 2. 4-route automatic failover (same-origin + 3 verified China-accessible mirrors)
// 3. Per-file persistent IndexedDB caching (resume across retries & instant offline boot)
// 4. Manual offline import fallback (accepts single .zip bundle or the 3 raw engine files)

const CACHE_DB_NAME = "FaceRehabEngineCache_v1";
const CACHE_STORE = "assets";
const CACHE_VERSION = "mp_0.10.22_v1";

export const ENGINE_ASSETS = [
  {
    key: "wasm_js",
    filename: "vision_wasm_internal.js",
    relPath: "wasm/vision_wasm_internal.js",
    label: "运行库",
    expectedSize: 345233,
    minSize: 50000,
    mime: "text/javascript",
  },
  {
    key: "wasm_bin",
    filename: "vision_wasm_internal.wasm",
    relPath: "wasm/vision_wasm_internal.wasm",
    label: "WASM 加速核心",
    expectedSize: 13793926,
    minSize: 1000000,
    mime: "application/wasm",
  },
  {
    key: "model",
    filename: "face_landmarker.task",
    relPath: "face_landmarker.task",
    label: "478 点面部模型",
    expectedSize: 3758596,
    minSize: 500000,
    mime: "application/octet-stream",
  },
];

export const TOTAL_EXPECTED_BYTES = ENGINE_ASSETS.reduce((s, a) => s + a.expectedSize, 0);

// Verified direct-in-China routes (all return Access-Control-Allow-Origin: *)
export const MIRROR_ROUTES = [
  { id: "local", name: "站内主线路", baseUrl: "./vendor/mediapipe/" },
  {
    id: "gcore",
    name: "Gcore 加速镜像",
    baseUrl: "https://gcore.jsdelivr.net/gh/Ywaiiii/FaceRehab-Web@main/vendor/mediapipe/",
  },
  {
    id: "onmicrosoft",
    name: "微软国内镜像",
    baseUrl: "https://jsd.onmicrosoft.cn/gh/Ywaiiii/FaceRehab-Web@main/vendor/mediapipe/",
  },
  {
    id: "testingcf",
    name: "Cloudflare 镜像",
    baseUrl: "https://testingcf.jsdelivr.net/gh/Ywaiiii/FaceRehab-Web@main/vendor/mediapipe/",
  },
];

const HEADER_TIMEOUT_MS = 12000;
const STALL_TIMEOUT_MS = 14000;

let _activeAbort = null;
let _cancelRequested = false;
let _preferredRouteStart = 0;

function openCacheDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(CACHE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CACHE_STORE)) {
        db.createObjectStore(CACHE_STORE, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Engine cache open failed"));
  });
}

async function getCachedAsset(assetKey) {
  try {
    const db = await openCacheDb();
    const row = await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE, "readonly");
      const req = tx.objectStore(CACHE_STORE).get(`${CACHE_VERSION}:${assetKey}`);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (!row || !row.bytes) return null;
    const u8 = row.bytes instanceof Uint8Array ? row.bytes : new Uint8Array(row.bytes);
    const meta = ENGINE_ASSETS.find((a) => a.key === assetKey);
    if (!meta || !validateAssetBytes(meta, u8)) return null;
    return u8;
  } catch {
    return null;
  }
}

async function putCachedAsset(assetKey, bytes) {
  try {
    const db = await openCacheDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE, "readwrite");
      tx.objectStore(CACHE_STORE).put({
        key: `${CACHE_VERSION}:${assetKey}`,
        bytes,
        savedAt: Date.now(),
      });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("Engine cache write skipped:", err);
  }
}

export async function clearEngineCache() {
  try {
    const db = await openCacheDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE, "readwrite");
      tx.objectStore(CACHE_STORE).clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export function validateAssetBytes(meta, u8) {
  if (!(u8 instanceof Uint8Array) || u8.byteLength < meta.minSize) return false;
  if (meta.key === "wasm_bin") {
    // WebAssembly magic header: \0asm
    return u8[0] === 0x00 && u8[1] === 0x61 && u8[2] === 0x73 && u8[3] === 0x6d;
  }
  if (meta.key === "model") {
    // MediaPipe .task is a ZIP archive that may have 0-4 alignment null bytes before 'PK\x03\x04'
    for (let i = 0; i <= Math.min(12, u8.length - 4); i++) {
      if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x03 && u8[i + 3] === 0x04) {
        return true;
      }
    }
    return false;
  }
  if (meta.key === "wasm_js") {
    // Guard against HTML 404/error page masquerading as JS
    let i = 0;
    while (i < Math.min(32, u8.length) && (u8[i] === 0x20 || u8[i] === 0x0a || u8[i] === 0x0d || u8[i] === 0x09)) {
      i++;
    }
    return u8[i] !== 0x3c; // '<'
  }
  return true;
}

/**
 * Trigger immediate switch to the next mirror route during an active download.
 */
export function requestNextMirrorRoute() {
  if (_activeAbort) {
    try {
      _activeAbort.abort("manual-switch");
    } catch {
      // ignore
    }
  }
}

/**
 * Cancel an in-flight download (e.g. when the user imports an offline engine package).
 */
export function cancelActiveDownload() {
  _cancelRequested = true;
  if (_activeAbort) {
    try {
      _activeAbort.abort("cancelled");
    } catch {
      // ignore
    }
  }
}

function concatChunks(chunks, totalLength) {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function fetchAssetWithProgress(url, meta, onChunkProgress) {
  const controller = new AbortController();
  _activeAbort = controller;

  let timer = setTimeout(() => controller.abort("header-timeout"), HEADER_TIMEOUT_MS);
  const resetStallTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort("stall-timeout"), STALL_TIMEOUT_MS);
  };

  try {
    const resp = await fetch(url, {
      mode: url.startsWith("http") ? "cors" : "same-origin",
      cache: "default",
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }

    if (!resp.body || typeof resp.body.getReader !== "function") {
      resetStallTimer();
      const buf = await resp.arrayBuffer();
      const u8 = new Uint8Array(buf);
      if (!validateAssetBytes(meta, u8)) {
        throw new Error("文件内容校验未通过");
      }
      onChunkProgress(u8.byteLength);
      return u8;
    }

    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    resetStallTimer();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetStallTimer();
      if (value && value.byteLength) {
        chunks.push(value);
        received += value.byteLength;
        onChunkProgress(received);
      }
    }

    const bytes = concatChunks(chunks, received);
    if (!validateAssetBytes(meta, bytes)) {
      throw new Error("文件损坏或下载不完整");
    }
    return bytes;
  } catch (err) {
    if (controller.signal.aborted) {
      const reason = controller.signal.reason;
      if (reason === "cancelled") {
        const e = new Error("CANCELLED");
        e.cancelled = true;
        throw e;
      }
      if (reason === "manual-switch") throw new Error("已手动切换加速线路");
      if (reason === "header-timeout") throw new Error("连接响应超时");
      if (reason === "stall-timeout") throw new Error("传输停滞超时");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (_activeAbort === controller) _activeAbort = null;
  }
}

/**
 * Load all 3 MediaPipe engine files from IndexedDB cache or streaming download
 * with automatic 4-route mirror failover and live byte progress reporting.
 */
export async function loadEngineAssets(onProgress = () => {}) {
  _cancelRequested = false;
  const result = {};
  const loadedByKey = {};
  let allFromCache = true;

  // Step 1: Check persistent local IndexedDB cache first (enables instant offline boot + per-file resume)
  for (const meta of ENGINE_ASSETS) {
    const cached = await getCachedAsset(meta.key);
    if (cached) {
      result[meta.key] = cached;
      loadedByKey[meta.key] = meta.expectedSize;
    } else {
      loadedByKey[meta.key] = 0;
      allFromCache = false;
    }
  }

  const calcTotalLoaded = () =>
    ENGINE_ASSETS.reduce((acc, m) => acc + Math.min(m.expectedSize, loadedByKey[m.key] || 0), 0);

  if (allFromCache) {
    onProgress({
      stage: "initializing",
      percent: 96,
      loadedBytes: TOTAL_EXPECTED_BYTES,
      totalBytes: TOTAL_EXPECTED_BYTES,
      speedBps: 0,
      fromCache: true,
      routeName: "本机离线缓存",
      routeIndex: 0,
      routeCount: MIRROR_ROUTES.length,
      fileLabel: "本地缓存",
    });
    return {
      wasmJsBytes: result.wasm_js,
      wasmBinBytes: result.wasm_bin,
      modelBytes: result.model,
      fromCache: true,
    };
  }

  // Build ordered mirror rotation starting from the last healthy route
  const routeOrder = [];
  for (let i = 0; i < MIRROR_ROUTES.length; i++) {
    routeOrder.push(MIRROR_ROUTES[(_preferredRouteStart + i) % MIRROR_ROUTES.length]);
  }

  // Rolling speed estimator (bytes over recent 1.8s window)
  const samples = [];
  const pushSpeedSample = (bytesNow) => {
    const now = performance.now();
    samples.push({ t: now, b: bytesNow });
    while (samples.length > 2 && now - samples[0].t > 1800) {
      samples.shift();
    }
    if (samples.length < 2) return 0;
    const dt = (samples[samples.length - 1].t - samples[0].t) / 1000;
    const db = samples[samples.length - 1].b - samples[0].b;
    return dt > 0.15 && db >= 0 ? db / dt : 0;
  };

  let routeCursor = 0;
  for (const meta of ENGINE_ASSETS) {
    if (result[meta.key]) continue;

    let fetched = null;
    const errors = [];

    for (let attempt = 0; attempt < routeOrder.length; attempt++) {
      const idx = (routeCursor + attempt) % routeOrder.length;
      const route = routeOrder[idx];
      const url = `${route.baseUrl}${meta.relPath}`;
      loadedByKey[meta.key] = 0;
      samples.length = 0;

      const emit = (bytesThisFile) => {
        loadedByKey[meta.key] = Math.min(meta.expectedSize, bytesThisFile);
        const totalLoaded = calcTotalLoaded();
        const speedBps = pushSpeedSample(totalLoaded);
        // Reserve 0-94% for downloading, 95-99% for WASM compile + model init
        const pct = Math.min(94, Math.round((totalLoaded / TOTAL_EXPECTED_BYTES) * 94));
        onProgress({
          stage: "downloading",
          percent: pct,
          loadedBytes: totalLoaded,
          totalBytes: TOTAL_EXPECTED_BYTES,
          speedBps,
          fromCache: false,
          routeName: route.name,
          routeIndex: attempt + 1,
          routeCount: routeOrder.length,
          fileLabel: meta.label,
        });
      };

      emit(0);

      try {
        fetched = await fetchAssetWithProgress(url, meta, emit);
        // Remember winning route for subsequent files
        routeCursor = idx;
        const globalIdx = MIRROR_ROUTES.findIndex((r) => r.id === route.id);
        if (globalIdx >= 0) _preferredRouteStart = globalIdx;
        break;
      } catch (err) {
        if (err?.cancelled || _cancelRequested) {
          throw err;
        }
        errors.push(`${route.name}: ${err.message || err}`);
      }
    }

    if (!fetched) {
      const cachedCount = Object.keys(result).length;
      throw new Error(
        `4 条线路均下载失败（已完成 ${cachedCount}/${ENGINE_ASSETS.length} 个组件）。最近报错：${errors[errors.length - 1]}`
      );
    }

    loadedByKey[meta.key] = meta.expectedSize;
    result[meta.key] = fetched;
    await putCachedAsset(meta.key, fetched);
  }

  onProgress({
    stage: "initializing",
    percent: 96,
    loadedBytes: TOTAL_EXPECTED_BYTES,
    totalBytes: TOTAL_EXPECTED_BYTES,
    speedBps: 0,
    fromCache: false,
    routeName: routeOrder[routeCursor].name,
    routeIndex: routeCursor + 1,
    routeCount: routeOrder.length,
    fileLabel: "初始化引擎",
  });

  return {
    wasmJsBytes: result.wasm_js,
    wasmBinBytes: result.wasm_bin,
    modelBytes: result.model,
    fromCache: false,
  };
}

// --- Zero-dependency ZIP unpacker (supports STORE method=0 on all browsers + DEFLATE method=8) ---
async function inflateRawBytes(u8) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持在线解压压缩 ZIP，请先在手机/电脑解压后选择里面的 3 个文件导入。");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  writer.write(u8);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

async function unpackEngineZip(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const len = bytes.byteLength;

  // Locate End of Central Directory signature 0x06054b50 from tail
  let eocdPos = -1;
  const searchStart = Math.max(0, len - 65557);
  for (let i = len - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error("无法识别该 ZIP 包结构，请确认文件完整。");
  }

  const cdCount = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const decoder = new TextDecoder("utf-8");
  const extracted = [];

  let ptr = cdOffset;
  for (let idx = 0; idx < cdCount; idx++) {
    if (ptr + 46 > len || view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);
    const rawName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    const baseName = rawName.split("/").pop().split("\\").pop();
    const matchedMeta = ENGINE_ASSETS.find((a) => a.filename === baseName);
    if (!matchedMeta) continue;

    if (localHeaderOffset + 30 > len || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      continue;
    }
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + compSize);

    let fileBytes;
    if (method === 0) {
      fileBytes = slice.slice();
    } else if (method === 8) {
      fileBytes = await inflateRawBytes(slice);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 (${method})，请解压后选择 3 个原文件导入。`);
    }
    extracted.push({ meta: matchedMeta, bytes: fileBytes });
  }

  return extracted;
}

/**
 * Import offline engine files from user file picker:
 * accepts either the single FaceRehab_Web_离线引擎包.zip OR raw engine files.
 * Returns { importedCount, missingLabels, complete }.
 */
export async function importEngineFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) throw new Error("未选择任何文件。");

  let importedCount = 0;

  for (const file of files) {
    const lower = (file.name || "").toLowerCase();
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);

    // Case A: Direct match to one of the 3 raw engine files
    const directMeta = ENGINE_ASSETS.find((a) => a.filename.toLowerCase() === lower);
    if (directMeta) {
      if (!validateAssetBytes(directMeta, u8)) {
        throw new Error(`文件 ${file.name} 内容不完整或校验失败。`);
      }
      await putCachedAsset(directMeta.key, u8);
      importedCount++;
      continue;
    }

    // Case B: Offline ZIP bundle (check extension or PK magic bytes, excluding .task)
    if (lower.endsWith(".zip") || (!lower.endsWith(".task") && u8.byteLength > 22 && u8[0] === 0x50 && u8[1] === 0x4b)) {
      const entries = await unpackEngineZip(buf);
      if (!entries.length) {
        throw new Error(`ZIP 文件「${file.name}」中未找到颜复 AI 引擎组件。`);
      }
      for (const { meta, bytes } of entries) {
        if (!validateAssetBytes(meta, bytes)) {
          throw new Error(`ZIP 中的 ${meta.filename} 校验失败，请重新获取完整离线包。`);
        }
        await putCachedAsset(meta.key, bytes);
        importedCount++;
      }
    }
  }

  if (importedCount === 0) {
    throw new Error("未识别到颜复离线引擎包（请选择 FaceRehab_Web_离线引擎包.zip，或同时选择 .js/.wasm/.task 三个文件）。");
  }

  const missingLabels = [];
  for (const meta of ENGINE_ASSETS) {
    const ok = await getCachedAsset(meta.key);
    if (!ok) missingLabels.push(`${meta.label} (${meta.filename})`);
  }

  return {
    importedCount,
    missingLabels,
    complete: missingLabels.length === 0,
  };
}
