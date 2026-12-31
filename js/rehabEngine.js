// 颜复 FaceRehab Web — 100% Browser-Local 478-Point Symmetry & 52-Channel Muscle Engine
// Zero external CDN dependencies; supports 4-route mirror failover, IndexedDB caching & offline import.
import { FilesetResolver, FaceLandmarker } from "../vendor/mediapipe/vision_bundle.mjs";
import {
  loadEngineAssets,
  requestNextMirrorRoute,
  cancelActiveDownload,
  importEngineFiles,
  TOTAL_EXPECTED_BYTES,
} from "./engineLoader.js?v=20261231c";

export {
  requestNextMirrorRoute,
  cancelActiveDownload,
  importEngineFiles,
  TOTAL_EXPECTED_BYTES,
};

const WASM_PATH = "./vendor/mediapipe/wasm";
const MODEL_PATH = "./vendor/mediapipe/face_landmarker.task";

let _landmarkerPromise = null;
let _lastFromCache = false;

export const ACTIONS = [
  { key: "rest", name: "自然放松", tip: "正对镜头，面部完全放松，双目平视，嘴唇自然轻闭。" },
  { key: "brow_raise", name: "抬眉", tip: "尽量向上抬起两侧眉毛，保持头部不要后仰。" },
  { key: "eye_close", name: "轻闭眼", tip: "像入睡一样轻柔闭上双眼，避免过度用力挤眼。" },
  { key: "smile", name: "露齿微笑", tip: "自然向两侧上方牵拉嘴角，尽量均匀露出牙齿。" },
  { key: "pucker", name: "嘟嘴 / 鼓腮", tip: "向前嘟嘴或双颊轻鼓气保持 1–2 秒后定格拍照。" },
];

export const ACTION_LABELS = Object.fromEntries(ACTIONS.map((a) => [a.key, a.name]));

export const REGION_META = [
  { key: "brow", label: "眉毛", color: "#2e9b7f" },
  { key: "eye", label: "眼睛", color: "#3d8fd1" },
  { key: "cheek", label: "面颊", color: "#e59352" },
  { key: "mouth", label: "嘴角", color: "#c96a7e" },
  { key: "midline", label: "中线", color: "#7b8c87" },
];

const ACTION_WEIGHTS = {
  rest: { brow: 0.18, eye: 0.24, cheek: 0.18, mouth: 0.28, midline: 0.12 },
  brow_raise: { brow: 0.45, eye: 0.18, cheek: 0.12, mouth: 0.15, midline: 0.10 },
  eye_close: { brow: 0.12, eye: 0.52, cheek: 0.14, mouth: 0.14, midline: 0.08 },
  smile: { brow: 0.08, eye: 0.16, cheek: 0.26, mouth: 0.40, midline: 0.10 },
  pucker: { brow: 0.08, eye: 0.14, cheek: 0.28, mouth: 0.40, midline: 0.10 },
};

// Exact symmetric landmark index pairs in MediaPipe 468 mesh: [image-left (subject right), image-right (subject left)]
const REGION_PAIRS = {
  brow: [
    [70, 300], [63, 293], [105, 334], [66, 296], [107, 336],
    [46, 276], [53, 283], [52, 282], [65, 295], [55, 285],
  ],
  eye: [
    [33, 263], [133, 362], [160, 387], [159, 386], [158, 385],
    [144, 373], [145, 374], [153, 380], [246, 466], [7, 249],
  ],
  cheek: [
    [234, 454], [93, 323], [132, 361], [58, 288], [172, 397],
    [118, 347], [119, 348], [101, 330], [205, 425], [207, 427],
  ],
  mouth: [
    [61, 291], [40, 270], [39, 269], [37, 267], [185, 409],
    [146, 375], [91, 321], [181, 405], [84, 314], [78, 308],
    [82, 312], [87, 317],
  ],
};

const MIDLINE_INDICES = [10, 151, 9, 8, 168, 6, 197, 195, 5, 4, 1, 2, 164, 0, 17, 18, 200, 199, 175, 152];
const PURE_MIDLINE_INDICES = [168, 6, 197, 195, 5, 4, 1, 2, 164, 0, 17, 199, 152];

// 12 bilateral ARKit muscle channels from MediaPipe 52 blendshapes
// Note: ARKit Left/Right refers to subject's anatomical left/right.
const MUSCLE_PAIRED_SPECS = [
  ["browOuterUpLeft", "browOuterUpRight", "外眉抬升", "brow"],
  ["browDownLeft", "browDownRight", "皱眉下拉", "brow"],
  ["eyeBlinkLeft", "eyeBlinkRight", "闭眼程度", "eye"],
  ["eyeSquintLeft", "eyeSquintRight", "眯眼收紧", "eye"],
  ["eyeWideLeft", "eyeWideRight", "上睑睁大", "eye"],
  ["mouthSmileLeft", "mouthSmileRight", "嘴角上扬", "mouth"],
  ["cheekSquintLeft", "cheekSquintRight", "面颊抬升", "cheek"],
  ["mouthUpperUpLeft", "mouthUpperUpRight", "提上唇", "mouth"],
  ["mouthDimpleLeft", "mouthDimpleRight", "嘴角收拢", "mouth"],
  ["mouthStretchLeft", "mouthStretchRight", "嘴角拉宽", "mouth"],
  ["noseSneerLeft", "noseSneerRight", "皱鼻提翼", "cheek"],
  ["mouthFrownLeft", "mouthFrownRight", "嘴角下压", "mouth"],
];

// Synkinesis (联带运动) observation rules (non-diagnostic clinical reference)
const SYNKINESIS_RULES = {
  smile: [
    ["eyeBlinkLeft", "eyeBlinkRight", "闭眼联动", "微笑时出现单侧眼睑明显闭合倾向", 0.24, 0.12],
    ["browDownLeft", "browDownRight", "皱眉联动", "微笑时伴随单侧皱眉牵动", 0.24, 0.11],
  ],
  eye_close: [
    ["mouthSmileLeft", "mouthSmileRight", "嘴角联动", "闭眼时伴随单侧嘴角上牵", 0.22, 0.10],
    ["cheekSquintLeft", "cheekSquintRight", "面颊联动", "闭眼时伴随明显单侧面颊抬升", 0.26, 0.12],
  ],
  brow_raise: [
    ["mouthSmileLeft", "mouthSmileRight", "嘴角联动", "抬眉时伴随单侧嘴角牵动", 0.22, 0.10],
    ["eyeBlinkLeft", "eyeBlinkRight", "闭眼联动", "抬眉时出现单侧眼睑异常闭合", 0.24, 0.12],
  ],
  pucker: [
    ["eyeBlinkLeft", "eyeBlinkRight", "闭眼联动", "嘟嘴/鼓腮时伴随单侧眼睛闭合", 0.24, 0.12],
    ["browOuterUpLeft", "browOuterUpRight", "眉部联动", "嘟嘴/鼓腮时伴随单侧眉毛牵拉抬升", 0.26, 0.12],
  ],
};

const CONTOUR_CHAINS = [
  [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10],
  [70, 63, 105, 66, 107],
  [336, 296, 334, 293, 300],
  [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7, 33],
  [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382, 362],
  [168, 6, 197, 195, 5, 4, 1, 2],
  [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 61],
];

export function resetEngineState() {
  _landmarkerPromise = null;
}

export function wasEngineLoadedFromCache() {
  return _lastFromCache;
}

async function createLandmarkerWithFallback(vision, modelBytes, baseOpts) {
  try {
    return await FaceLandmarker.createFromOptions(vision, {
      ...baseOpts,
      baseOptions: { modelAssetBuffer: modelBytes.slice(), delegate: "GPU" },
    });
  } catch (_gpuErr) {
    // Guaranteed CPU/WASM fallback for iPhone Safari, WeChat webview, and older Android
    return await FaceLandmarker.createFromOptions(vision, {
      ...baseOpts,
      baseOptions: { modelAssetBuffer: modelBytes.slice(), delegate: "CPU" },
    });
  }
}

export async function ensureEngineReady(onProgress = () => {}) {
  if (!_landmarkerPromise) {
    _landmarkerPromise = (async () => {
      const { wasmJsBytes, wasmBinBytes, modelBytes, fromCache } = await loadEngineAssets(onProgress);
      _lastFromCache = fromCache;

      const baseOpts = {
        runningMode: "IMAGE",
        numFaces: 1,
        minFaceDetectionConfidence: 0.25,
        minFacePresenceConfidence: 0.25,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: false,
      };

      const wasmLoaderUrl = URL.createObjectURL(new Blob([wasmJsBytes], { type: "text/javascript" }));
      const wasmBinaryUrl = URL.createObjectURL(new Blob([wasmBinBytes], { type: "application/wasm" }));

      try {
        const blobVision = {
          wasmLoaderPath: wasmLoaderUrl,
          wasmBinaryPath: wasmBinaryUrl,
        };
        const lm = await createLandmarkerWithFallback(blobVision, modelBytes, baseOpts);
        onProgress({ stage: "ready", percent: 100, fromCache });
        return lm;
      } catch (_blobErr) {
        // Ultra-safe fallback if a strict WebView blocks blob: <script> loading
        const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
        try {
          const lm = await createLandmarkerWithFallback(vision, modelBytes, baseOpts);
          onProgress({ stage: "ready", percent: 100, fromCache });
          return lm;
        } catch (_bufErr) {
          const lm = await FaceLandmarker.createFromOptions(vision, {
            ...baseOpts,
            baseOptions: { modelAssetPath: MODEL_PATH, delegate: "CPU" },
          });
          onProgress({ stage: "ready", percent: 100, fromCache });
          return lm;
        }
      } finally {
        URL.revokeObjectURL(wasmLoaderUrl);
        URL.revokeObjectURL(wasmBinaryUrl);
      }
    })().catch((err) => {
      _landmarkerPromise = null;
      throw err;
    });
  }
  return _landmarkerPromise;
}

function drawBoundedCanvas(source, srcW, srcH, maxSide = 960) {
  let w = srcW;
  let h = srcH;
  if (Math.max(w, h) > maxSide) {
    const s = maxSide / Math.max(w, h);
    w = Math.round(w * s);
    h = Math.round(h * s);
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d").drawImage(source, 0, 0, w, h);
  return c;
}

export async function loadImageToCanvas(fileOrUrl, maxSide = 960) {
  if (fileOrUrl instanceof HTMLCanvasElement) {
    return drawBoundedCanvas(fileOrUrl, fileOrUrl.width, fileOrUrl.height, maxSide);
  }
  if (typeof fileOrUrl === "string") {
    const img = new Image();
    img.crossOrigin = "anonymous";
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error("图片加载失败，请重试。"));
      img.src = fileOrUrl;
    });
    return drawBoundedCanvas(img, img.naturalWidth, img.naturalHeight, maxSide);
  }

  // Handle mobile EXIF orientation reliably
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(fileOrUrl, { imageOrientation: "from-image" });
      const c = drawBoundedCanvas(bmp, bmp.width, bmp.height, maxSide);
      bmp.close();
      return c;
    } catch (_err) {
      // fallback below
    }
  }
  const url = URL.createObjectURL(fileOrUrl);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error("无法读取此照片格式，请换一张 JPG/PNG 照片。"));
      img.src = url;
    });
    return drawBoundedCanvas(img, img.naturalWidth, img.naturalHeight, maxSide);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function scoreFromError(err, k) {
  const val = 100 * Math.exp(-k * Math.max(0, err));
  return Math.round(Math.max(10, Math.min(100, val)) * 10) / 10;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function drawClinicalOverlay(sourceCanvas, pts, regionScores, dirX, dirY) {
  const maxOut = 640;
  const scale = Math.min(1, maxOut / Math.max(sourceCanvas.width, sourceCanvas.height));
  const w = Math.round(sourceCanvas.width * scale);
  const h = Math.round(sourceCanvas.height * scale);

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");

  ctx.drawImage(sourceCanvas, 0, 0, w, h);
  // Subtle calm dim so clinical guides stand out gently
  ctx.fillStyle = "rgba(12, 24, 20, 0.14)";
  ctx.fillRect(0, 0, w, h);

  const S = (i) => [pts[i][0] * scale, pts[i][1] * scale];

  // 1) Dashed vertical symmetry midline through nose bridge & tip
  const anchor = [(pts[168][0] + pts[1][0]) * 0.5 * scale, (pts[168][1] + pts[1][1]) * 0.5 * scale];
  const halfLen = h * 0.46;
  ctx.save();
  ctx.strokeStyle = "rgba(165, 232, 205, 0.90)";
  ctx.lineWidth = Math.max(1.5, w / 340);
  ctx.setLineDash([7, 6]);
  ctx.beginPath();
  ctx.moveTo(anchor[0] - dirY[0] * halfLen, anchor[1] - dirY[1] * halfLen);
  ctx.lineTo(anchor[0] + dirY[0] * halfLen, anchor[1] + dirY[1] * halfLen);
  ctx.stroke();
  ctx.restore();

  // 2) Delicate jade anatomical contours
  ctx.save();
  ctx.strokeStyle = "rgba(130, 210, 182, 0.55)";
  ctx.lineWidth = 1.1;
  for (const chain of CONTOUR_CHAINS) {
    ctx.beginPath();
    chain.forEach((idx, k) => {
      const [x, y] = S(idx);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  ctx.restore();

  // 3) Color-coded horizontal L-R comparison segments for key anatomical landmarks
  const colorFor = (sc) => (sc >= 82 ? "#46c993" : sc >= 65 ? "#f2a553" : "#e3695d");
  const keySegments = [
    ["brow", [105, 334]],
    ["brow", [70, 300]],
    ["eye", [33, 263]],
    ["eye", [159, 386]],
    ["cheek", [234, 454]],
    ["cheek", [172, 397]],
    ["mouth", [61, 291]],
  ];

  for (const [rname, [a, b]] of keySegments) {
    const col = colorFor(regionScores[rname] ?? 80);
    const pa = S(a);
    const pb = S(b);
    ctx.save();
    ctx.strokeStyle = col;
    ctx.lineWidth = Math.max(1.8, w / 300);
    ctx.beginPath();
    ctx.moveTo(pa[0], pa[1]);
    ctx.lineTo(pb[0], pb[1]);
    ctx.stroke();

    ctx.fillStyle = col;
    for (const p of [pa, pb]) {
      ctx.beginPath();
      ctx.arc(p[0], p[1], Math.max(2.6, w / 210), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  return out.toDataURL("image/jpeg", 0.86);
}

/**
 * Analyze a single image canvas locally in the browser for facial symmetry,
 * 12-pair muscle activation, and synkinesis observation alerts.
 */
export async function analyzeFaceRehab(sourceCanvas, actionType = "rest") {
  const t0 = performance.now();
  const act = ACTION_LABELS[actionType] ? actionType : "rest";
  const landmarker = await ensureEngineReady();
  const res = landmarker.detect(sourceCanvas);

  if (!res.faceLandmarks || res.faceLandmarks.length === 0) {
    throw new Error("未检测到清晰人脸。请正对镜头、保持光线均匀，摘下口罩或大幅遮挡物后再试。");
  }

  const lms = res.faceLandmarks[0];
  const W = sourceCanvas.width;
  const H = sourceCanvas.height;
  const pts = lms.map((p) => [p.x * W, p.y * H]);

  // Outer eye corners: P[33] (image-left = subject right) and P[263] (image-right = subject left)
  const pR = pts[33];
  const pL = pts[263];
  let eyeDx = pL[0] - pR[0];
  let eyeDy = pL[1] - pR[1];
  const iod = Math.hypot(eyeDx, eyeDy);
  if (iod < 22) {
    throw new Error("人脸在画面中偏小，请靠近镜头后再拍。");
  }

  if (eyeDx < 0) {
    eyeDx = -eyeDx;
    eyeDy = -eyeDy;
  }
  const dirX = [eyeDx / iod, eyeDy / iod];
  const rollDeg = Math.round(Math.atan2(eyeDy, eyeDx) * (180 / Math.PI) * 10) / 10;
  let dirY = [-dirX[1], dirX[0]];
  if (dirY[1] < 0) dirY = [-dirY[0], -dirY[1]];

  // Project all 468+ points into upright IOD-normalized frame centered on pure midline
  const midX0 = median(PURE_MIDLINE_INDICES.map((i) => pts[i][0]));
  const midY0 = median(PURE_MIDLINE_INDICES.map((i) => pts[i][1]));

  const u = new Float32Array(pts.length);
  const v = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const rx = pts[i][0] - midX0;
    const ry = pts[i][1] - midY0;
    u[i] = (rx * dirX[0] + ry * dirX[1]) / iod;
    v[i] = (rx * dirY[0] + ry * dirY[1]) / iod;
  }
  const uMid = median(PURE_MIDLINE_INDICES.map((i) => u[i]));
  for (let i = 0; i < pts.length; i++) u[i] -= uMid;

  // Regional symmetry scores calibrated to match FaceRehab desktop scale
  const regionK = { brow: 11.5, eye: 13.0, cheek: 10.5, mouth: 11.0, midline: 14.0 };
  const regionErrors = {};
  const regionScores = {};

  for (const [rname, pairs] of Object.entries(REGION_PAIRS)) {
    let sumErr = 0;
    for (const [ia, ib] of pairs) {
      const du = Math.abs(u[ia] + u[ib]);
      const dv = Math.abs(v[ia] - v[ib]);
      sumErr += Math.hypot(du, dv * 1.15);
    }
    const err = pairs.length ? sumErr / pairs.length : 0;
    regionErrors[rname] = Math.round(err * 10000) / 10000;
    regionScores[rname] = scoreFromError(err, regionK[rname]);
  }

  let midErrSum = 0;
  for (const idx of PURE_MIDLINE_INDICES) midErrSum += Math.abs(u[idx]);
  const midErr = midErrSum / PURE_MIDLINE_INDICES.length;
  regionErrors.midline = Math.round(midErr * 10000) / 10000;
  regionScores.midline = scoreFromError(midErr, regionK.midline);

  const weights = ACTION_WEIGHTS[act];
  let overallScore = 0;
  for (const [k, wt] of Object.entries(weights)) {
    overallScore += (regionScores[k] ?? 0) * wt;
  }
  overallScore = Math.round(overallScore * 10) / 10;

  // Quantitative clinical measurements (subject left = image right in non-mirrored photo)
  const rEyeH = (Math.abs(v[145] - v[159]) + Math.abs(v[153] - v[158]) + Math.abs(v[144] - v[160])) / 3;
  const lEyeH = (Math.abs(v[374] - v[386]) + Math.abs(v[380] - v[385]) + Math.abs(v[373] - v[387])) / 3;
  const rEyePct = Math.round(rEyeH * 1000) / 10;
  const lEyePct = Math.round(lEyeH * 1000) / 10;
  const eyeRatio = Math.max(lEyePct, rEyePct) > 0.1
    ? Math.round((Math.min(lEyePct, rEyePct) / Math.max(lEyePct, rEyePct)) * 100) / 100
    : 1.0;

  // Positive diff => subject left (image right) sits lower
  const mouthDiffPct = Math.round((v[291] - v[61]) * 1000) / 10;
  const browL = (v[334] + v[296] + v[293]) / 3;
  const browR = (v[105] + v[66] + v[63]) / 3;
  const browDiffPct = Math.round((browL - browR) * 1000) / 10;

  let weakerHint = "左右较为均衡";
  if (Math.abs(mouthDiffPct) > 2.2 || Math.abs(browDiffPct) > 2.4) {
    weakerHint = (mouthDiffPct + browDiffPct) > 0
      ? "画面右侧（本人左侧）略低，可供观察"
      : "画面左侧（本人右侧）略低，可供观察";
  }

  // Extract 52 MediaPipe ARKit blendshapes -> 12 bilateral muscle channels + synkinesis alerts
  const bsMap = {};
  if (res.faceBlendshapes && res.faceBlendshapes[0] && res.faceBlendshapes[0].categories) {
    for (const cat of res.faceBlendshapes[0].categories) {
      bsMap[cat.categoryName] = cat.score;
    }
  }

  const musclePairs = MUSCLE_PAIRED_SPECS.map(([lk, rk, label, region]) => {
    const lv = Math.round((bsMap[lk] || 0) * 1000) / 1000;
    const rv = Math.round((bsMap[rk] || 0) * 1000) / 1000;
    return {
      left_key: lk,
      right_key: rk,
      label,
      region,
      left: lv,
      right: rv,
      diff: Math.round(Math.abs(lv - rv) * 1000) / 1000,
    };
  });

  const synkinesis = [];
  for (const [lk, rk, synLabel, desc, peakThresh, asymThresh] of SYNKINESIS_RULES[act] || []) {
    const lv = bsMap[lk] || 0;
    const rv = bsMap[rk] || 0;
    const peak = Math.max(lv, rv);
    const asym = Math.abs(lv - rv);
    if (peak >= peakThresh && asym >= asymThresh) {
      const side = lv > rv ? "本人左侧" : "本人右侧";
      synkinesis.push({
        action_type: act,
        channel: `${lk}/${rk}`,
        label: synLabel,
        side,
        severity: asym >= 0.22 ? "moderate" : "mild",
        left: Math.round(lv * 1000) / 1000,
        right: Math.round(rv * 1000) / 1000,
        description: `${desc}（${side}激活偏高：${peak.toFixed(2)} vs ${Math.min(lv, rv).toFixed(2)}）`,
      });
    }
  }

  const overlayImage = drawClinicalOverlay(sourceCanvas, pts, regionScores, dirX, dirY);
  const elapsedMs = Math.max(1, Math.round(performance.now() - t0));

  return {
    action_type: act,
    action_label: ACTION_LABELS[act],
    overall_score: overallScore,
    region_scores: regionScores,
    metrics: {
      left_eye_aperture_pct: lEyePct,
      right_eye_aperture_pct: rEyePct,
      eye_aperture_ratio: eyeRatio,
      mouth_corner_diff_pct: mouthDiffPct,
      brow_height_diff_pct: browDiffPct,
      head_roll_deg: rollDeg,
      head_roll_warning: Math.abs(rollDeg) > 8.0,
      weaker_side_hint: weakerHint,
      region_errors: regionErrors,
      iod_px: Math.round(iod * 10) / 10,
    },
    overlay_image: overlayImage,
    muscle_pairs: musclePairs,
    synkinesis,
    elapsed_ms: elapsedMs,
  };
}
