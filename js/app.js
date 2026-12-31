// 颜复 FaceRehab Web — 100% Browser-Local Controller (Phone / WeChat / Desktop Ready)
import {
  ACTIONS,
  REGION_META,
  ensureEngineReady,
  resetEngineState,
  wasEngineLoadedFromCache,
  requestNextMirrorRoute,
  cancelActiveDownload,
  importEngineFiles,
  TOTAL_EXPECTED_BYTES,
  loadImageToCanvas,
  analyzeFaceRehab,
} from "./rehabEngine.js?v=20261231c";
import {
  listSessions,
  buildTrendFromSessions,
  saveSession,
  deleteSession,
  importSessions,
} from "./storage.js?v=20261231c";
import { generateReportPoster } from "./reportPoster.js?v=20261231c";

const SERIES_META = [
  { key: "overall", label: "综合分", color: "#1f7a62", width: 3 },
  ...REGION_META.map((r) => ({ ...r, width: 2 })),
];

const SAMPLES = [
  { id: "rest", label: "自然放松", url: "./samples/sample_rest.jpg" },
  { id: "smile", label: "露齿微笑", url: "./samples/sample_smile.jpg" },
  { id: "gentle", label: "轻微笑", url: "./samples/sample_gentle.jpg" },
  { id: "portrait", label: "示例正脸", url: "./samples/sample_portrait.jpg" },
];

const state = {
  engineReady: false,
  flowMode: "guided", // guided | single
  currentAction: "rest",
  resultsByAction: {},
  sessions: [],
  trend: [],
  visibleSeries: new Set(["overall", "eye", "mouth", "brow"]),
  stream: null,
  countdownTimer: null,
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 2600);
}

function showError(msg) {
  const box = $("error-box");
  if (!msg) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  box.textContent = msg;
  box.classList.remove("hidden");
}

function scoreColor(s) {
  if (s >= 82) return "#2e9b7f";
  if (s >= 65) return "#e59352";
  return "#d96459";
}

function fmtDate(iso) {
  return iso ? iso.replace("T", " ").slice(0, 16) : "";
}

function fmtShortDate(iso) {
  return iso ? iso.slice(5, 16).replace("T", " ") : "";
}

function actionName(key) {
  const found = ACTIONS.find((a) => a.key === key);
  return found ? found.name : key;
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtMB(bytes) {
  return (Math.max(0, bytes) / (1024 * 1024)).toFixed(1);
}

function fmtSpeed(bps) {
  if (!bps || bps <= 0) return "";
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`;
}

function bindEngineActionButtons() {
  const switchBtn = $("btn-switch-route");
  if (switchBtn) {
    switchBtn.addEventListener("click", () => {
      showToast("正在切换到下一条国内加速线路...");
      requestNextMirrorRoute();
    });
  }
  const importBtn = $("btn-import-engine");
  if (importBtn) {
    importBtn.addEventListener("click", () => $("engine-file-input").click());
  }
  const retryBtn = $("btn-retry-engine");
  if (retryBtn) {
    retryBtn.addEventListener("click", () => initEngineWithRetry(2));
  }
}

function renderEngineLoading({
  percent = 0,
  loadedBytes = 0,
  totalBytes = TOTAL_EXPECTED_BYTES,
  speedBps = 0,
  routeName = "站内主线路",
  routeIndex = 1,
  routeCount = 4,
  fileLabel = "AI 引擎组件",
  stage = "downloading",
  fromCache = false,
  customTitle = "",
} = {}) {
  const banner = $("engine-banner");
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  const titleText =
    customTitle ||
    (stage === "initializing"
      ? fromCache
        ? "已命中本机离线缓存，正在秒速唤醒 AI 引擎..."
        : "下载完成，正在本机初始化 478 点 AI 引擎..."
      : `正在下载本地 AI 引擎（${fileLabel} · ${routeName} ${routeIndex}/${routeCount}）`);

  const speedText = fmtSpeed(speedBps);
  const leftMeta =
    stage === "initializing"
      ? `${pct}% · 正在编译 WebAssembly 与加载模型`
      : `${pct}% · ${fmtMB(loadedBytes)} / ${fmtMB(totalBytes)} MB${speedText ? ` · ${speedText}` : ""}`;

  const rightMeta = fromCache ? "⚡ 0 流量本机缓存" : "首次缓存后断网可用 · 照片绝不上传";
  const showSwitch = stage === "downloading" && !fromCache;

  // Mount loading skeleton once so progress bar animation stays smooth & buttons stay clickable
  if (banner.dataset.mode !== "loading" || !$("engine-progress-fill")) {
    banner.dataset.mode = "loading";
    banner.className = "engine-banner loading no-print";
    banner.innerHTML = `
      <div class="engine-top-row">
        <div class="engine-status-left">
          <div class="spinner" style="width:15px;height:15px;flex-shrink:0;"></div>
          <span id="engine-status-text"></span>
        </div>
        <div class="engine-actions">
          <button id="btn-switch-route" class="btn btn-outline btn-xs" type="button" title="当前线路较慢时可立即切下一条镜像">⚡ 换线路</button>
          <button id="btn-import-engine" class="btn btn-outline btn-xs" type="button" title="若网络受限，可直接导入微信收到的离线引擎包">📂 导入离线包</button>
        </div>
      </div>
      <div class="engine-progress-wrap">
        <div class="engine-progress-track">
          <div id="engine-progress-fill" class="engine-progress-fill" style="width:2%;"></div>
        </div>
        <div class="engine-progress-meta">
          <span id="engine-meta-left"></span>
          <span id="engine-meta-right"></span>
        </div>
      </div>
    `;
    bindEngineActionButtons();
  }

  $("engine-status-text").textContent = titleText;
  $("engine-progress-fill").style.width = `${Math.max(2, pct)}%`;
  $("engine-meta-left").textContent = leftMeta;
  $("engine-meta-right").textContent = rightMeta;
  $("btn-switch-route").classList.toggle("hidden", !showSwitch);
}

function renderEngineReady(fromCache = false) {
  const banner = $("engine-banner");
  banner.dataset.mode = "ready";
  banner.className = "engine-banner ready no-print";
  const cacheHint = fromCache
    ? "已从本机离线缓存秒速启动"
    : "已缓存至本机浏览器，下次断网秒开";
  banner.innerHTML = `
    <div class="engine-top-row">
      <div class="engine-status-left">
        <span>✅ 本地 AI 引擎就绪（478 点对称 + 52 维肌肉与联带监测 · ${cacheHint} · 照片绝不上传）</span>
      </div>
    </div>
  `;
}

function renderEngineError(errMsg) {
  const banner = $("engine-banner");
  banner.dataset.mode = "error";
  banner.className = "engine-banner error no-print";
  banner.innerHTML = `
    <div class="engine-top-row">
      <div class="engine-status-left">
        <span>⚠️ AI 引擎在线下载未完成（已自动保存已完成组件，不会重复浪费流量）</span>
      </div>
      <div class="engine-actions">
        <button id="btn-retry-engine" class="btn btn-primary btn-xs" type="button">🔄 继续重试</button>
        <button id="btn-import-engine" class="btn btn-outline btn-xs" type="button">📂 导入离线引擎包（零网速）</button>
      </div>
    </div>
    <div class="engine-error-tips">
      <div><strong>兜底办法：</strong></div>
      <div>1. 点上方「🔄 继续重试」，或切换手机 4G/5G 与 Wi-Fi 后重试（支持站内 + 3 条国内镜像自动切换）；</div>
      <div>2. <strong>完全免下载兜底：</strong>让朋友微信发你 <code>FaceRehab_Web_离线引擎包.zip</code>（17 MB），点上方「📂 导入离线引擎包」选中即可永久缓存离线使用；</div>
      <div>3. 电脑用户也可直接使用「颜复轻量绿色版」完全免网运行。</div>
      <div style="margin-top:4px; opacity:0.8;">详情：${escapeHtml(errMsg)}</div>
    </div>
  `;
  bindEngineActionButtons();
}

// --- Tabs ---
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
    if (btn.dataset.tab === "trend") renderTrendTab();
    if (btn.dataset.tab === "compare") renderCompareTab();
    if (btn.dataset.tab === "report") renderReportTab();
  });
});

// --- Flow Mode ---
document.querySelectorAll("#flow-mode-group .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#flow-mode-group .seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.flowMode = btn.dataset.flow;
    renderStepper();
    renderActionResult(state.resultsByAction[state.currentAction] || null);
  });
});

// --- Action Stepper ---
function renderStepper() {
  const wrap = $("action-stepper");
  wrap.innerHTML = "";
  ACTIONS.forEach((act, idx) => {
    const done = state.resultsByAction[act.key];
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className =
      "step-pill" +
      (state.currentAction === act.key ? " active" : "") +
      (done ? " done" : "");
    pill.innerHTML = `
      <div class="step-num">${state.flowMode === "guided" ? `步骤 ${idx + 1}` : "动作"}</div>
      <div class="step-name">${act.name}</div>
      <div class="step-score">${done ? `${done.overall_score.toFixed(1)} 分 ✓` : "待采集"}</div>
    `;
    pill.addEventListener("click", () => {
      state.currentAction = act.key;
      renderStepper();
      renderActionResult(state.resultsByAction[act.key] || null);
    });
    wrap.appendChild(pill);
  });

  const cur = ACTIONS.find((a) => a.key === state.currentAction);
  const doneCount = Object.keys(state.resultsByAction).length;
  $("action-tip").innerHTML = `
    <span><strong>${cur.name}提示：</strong>${cur.tip}</span>
    <span class="badge badge-info">已测 ${doneCount} / ${ACTIONS.length}</span>
  `;
}

// --- Camera ---
async function openCamera() {
  showError("");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    // Graceful mobile/WeChat fallback: open native selfie camera picker!
    showToast("当前浏览器未开放实时取景，已为你唤起手机原生自拍/相册");
    $("mobile-cam-input").click();
    return;
  }
  try {
    stopCamera();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 } },
      audio: false,
    });
    state.stream = stream;
    const video = $("cam-video");
    video.srcObject = stream;
    await video.play();
    video.classList.remove("hidden");
    $("preview-img").classList.add("hidden");
    $("stage-placeholder").classList.add("hidden");
    $("camera-guide").classList.remove("hidden");
    $("camera-controls").classList.remove("hidden");
    $("capture-status-badge").textContent = "摄像头已开启";
  } catch (_err) {
    showToast("无法开启网页摄像头，请直接点「拍照 / 选照片」上传");
    $("mobile-cam-input").click();
  }
}

function stopCamera() {
  if (state.countdownTimer) {
    clearInterval(state.countdownTimer);
    state.countdownTimer = null;
  }
  $("countdown-overlay").classList.add("hidden");
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  $("cam-video").srcObject = null;
  $("cam-video").classList.add("hidden");
  $("camera-guide").classList.add("hidden");
  $("camera-controls").classList.add("hidden");
}

function captureFrameAndAnalyze() {
  const video = $("cam-video");
  if (!state.stream || !video.videoWidth) {
    showError("摄像头画面尚未准备好，请稍候再试。");
    return;
  }
  const c = document.createElement("canvas");
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  // Save natural non-mirrored frame so subject left/right remains anatomically accurate
  c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
  const preview = $("preview-img");
  preview.src = c.toDataURL("image/jpeg", 0.9);
  preview.classList.remove("hidden");
  $("stage-placeholder").classList.add("hidden");
  stopCamera();
  runAnalyze(c);
}

$("btn-open-cam").addEventListener("click", openCamera);
$("btn-close-cam").addEventListener("click", () => {
  stopCamera();
  $("capture-status-badge").textContent = "摄像头已关闭";
});
$("chk-mirror").addEventListener("change", (e) => {
  $("cam-video").classList.toggle("mirrored", e.target.checked);
});
$("btn-snap-now").addEventListener("click", captureFrameAndAnalyze);
$("btn-snap").addEventListener("click", () => {
  if (state.countdownTimer) return;
  let count = 3;
  const ov = $("countdown-overlay");
  ov.textContent = String(count);
  ov.classList.remove("hidden");
  state.countdownTimer = setInterval(() => {
    count -= 1;
    if (count <= 0) {
      clearInterval(state.countdownTimer);
      state.countdownTimer = null;
      ov.classList.add("hidden");
      captureFrameAndAnalyze();
    } else {
      ov.textContent = String(count);
    }
  }, 900);
});

// --- File Upload & Native Mobile Camera Input ---
function handleFilePick(file) {
  if (!file) return;
  stopCamera();
  const url = URL.createObjectURL(file);
  const preview = $("preview-img");
  preview.src = url;
  preview.classList.remove("hidden");
  $("stage-placeholder").classList.add("hidden");
  runAnalyze(file).finally(() => URL.revokeObjectURL(url));
}

$("btn-upload-trigger").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", (e) => {
  handleFilePick(e.target.files?.[0]);
  e.target.value = "";
});
$("mobile-cam-input").addEventListener("change", (e) => {
  handleFilePick(e.target.files?.[0]);
  e.target.value = "";
});

// --- Samples ---
function renderSamples() {
  const strip = $("sample-strip");
  strip.innerHTML = "";
  SAMPLES.forEach((s) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sample-thumb";
    btn.innerHTML = `<img src="${s.url}" alt="${escapeHtml(s.label)}" /><span>${escapeHtml(s.label)}</span>`;
    btn.addEventListener("click", () => {
      stopCamera();
      const preview = $("preview-img");
      preview.src = s.url;
      preview.classList.remove("hidden");
      $("stage-placeholder").classList.add("hidden");
      runAnalyze(s.url);
    });
    strip.appendChild(btn);
  });
}

// --- Analyze ---
async function runAnalyze(source) {
  showError("");
  $("loading-bar").classList.remove("hidden");
  $("loading-text").textContent = "正在浏览器本地分析 478 点骨相对称度与 52 维肌肉通道...";
  $("capture-status-badge").textContent = "分析中...";

  try {
    const canvas = await loadImageToCanvas(source, 960);
    const data = await analyzeFaceRehab(canvas, state.currentAction);
    state.resultsByAction[state.currentAction] = data;
    renderStepper();
    renderActionResult(data);
    $("capture-status-badge").textContent = "分析完成";
    showToast(`${actionName(state.currentAction)} 分析完成：${data.overall_score.toFixed(1)} 分`);
  } catch (err) {
    showError(err.message || "分析出错，请换一张正面清晰照再试。");
    $("capture-status-badge").textContent = "请重试";
  } finally {
    $("loading-bar").classList.add("hidden");
  }
}

// --- Render Result ---
function renderActionResult(data) {
  if (!data) {
    $("result-empty").classList.remove("hidden");
    $("result-body").classList.add("hidden");
    $("result-elapsed").classList.add("hidden");
    if (Object.keys(state.resultsByAction).length === 0) {
      $("save-bar").classList.add("hidden");
    }
    return;
  }

  $("result-empty").classList.add("hidden");
  $("result-body").classList.remove("hidden");
  $("save-bar").classList.remove("hidden");
  $("result-elapsed").classList.remove("hidden");
  $("result-elapsed").textContent = `本地运算 · ${data.elapsed_ms} ms`;

  const circ = 2 * Math.PI * 50;
  const pct = Math.max(0, Math.min(100, data.overall_score)) / 100;
  const arc = $("gauge-arc");
  arc.style.strokeDashoffset = String(circ * (1 - pct));
  arc.style.stroke = scoreColor(data.overall_score);
  $("gauge-num").textContent = data.overall_score.toFixed(1);
  $("result-action-heading").textContent = `${data.action_label || actionName(data.action_type)} · 分项评价`;
  $("result-hint-text").textContent = data.metrics.weaker_side_hint || "";

  const badges = $("result-badges");
  badges.innerHTML = data.metrics.head_roll_warning
    ? `<span class="badge badge-warn">⚠️ 头部倾斜 ${data.metrics.head_roll_deg}°，建议摆正重拍</span>`
    : `<span class="badge badge-good">✓ 头部角度端正 (${data.metrics.head_roll_deg}°)</span>`;

  $("region-bars").innerHTML = REGION_META.map((r) => {
    const val = data.region_scores[r.key] ?? 0;
    return `
      <div class="rbar-row">
        <div class="rbar-label">${r.label}</div>
        <div class="rbar-track">
          <div class="rbar-fill" style="width:${Math.min(100, val)}%; background:${scoreColor(val)};"></div>
        </div>
        <div class="rbar-val">${val.toFixed(1)}</div>
      </div>
    `;
  }).join("");

  const m = data.metrics;
  $("metrics-grid").innerHTML = `
    <div class="metric-box">
      <div class="m-label">眼裂开合度（左 / 右）</div>
      <div class="m-val">${m.left_eye_aperture_pct}% / ${m.right_eye_aperture_pct}%</div>
    </div>
    <div class="metric-box">
      <div class="m-label">双眼开合对称比</div>
      <div class="m-val">${m.eye_aperture_ratio}</div>
    </div>
    <div class="metric-box">
      <div class="m-label">嘴角水平高度差</div>
      <div class="m-val">${Math.abs(m.mouth_corner_diff_pct)}%</div>
    </div>
    <div class="metric-box">
      <div class="m-label">眉毛水平高度差</div>
      <div class="m-val">${Math.abs(m.brow_height_diff_pct)}%</div>
    </div>
  `;

  $("overlay-result").src = data.overlay_image || "";

  // Synkinesis + 12 Bilateral Muscle Channels (always active in browser!)
  const synBox = $("synkinesis-box");
  if (data.synkinesis && data.synkinesis.length > 0) {
    synBox.className = "syn-box";
    synBox.innerHTML =
      `<strong>👀 联带运动观察提醒（仅供参考，非诊断）：</strong><br/>` +
      data.synkinesis.map((s) => `• ${escapeHtml(s.description)}`).join("<br/>");
  } else {
    synBox.className = "syn-box clean";
    synBox.textContent = "✓ 本次动作未观察到明显的联带运动迹象。";
  }

  $("oxr-list").innerHTML = (data.muscle_pairs || [])
    .map((p) => {
      const lPct = Math.min(100, Math.round(p.left * 100));
      const rPct = Math.min(100, Math.round(p.right * 100));
      return `
        <div class="oxr-row">
          <div class="oxr-name">${escapeHtml(p.label)}</div>
          <div class="oxr-track left" title="本人左: ${p.left}"><div class="oxr-fill" style="width:${lPct}%"></div></div>
          <div class="oxr-track right" title="本人右: ${p.right}"><div class="oxr-fill" style="width:${rPct}%"></div></div>
          <div class="oxr-delta">Δ${p.diff.toFixed(2)}</div>
        </div>
      `;
    })
    .join("");

  const curIdx = ACTIONS.findIndex((a) => a.key === state.currentAction);
  const nextBtn = $("btn-next-action");
  if (state.flowMode === "guided" && curIdx < ACTIONS.length - 1) {
    nextBtn.classList.remove("hidden");
    nextBtn.textContent = `下一步：${ACTIONS[curIdx + 1].name} →`;
  } else {
    nextBtn.classList.add("hidden");
  }
}

$("btn-next-action").addEventListener("click", () => {
  const curIdx = ACTIONS.findIndex((a) => a.key === state.currentAction);
  if (curIdx < ACTIONS.length - 1) {
    state.currentAction = ACTIONS[curIdx + 1].key;
    renderStepper();
    renderActionResult(state.resultsByAction[state.currentAction] || null);
  }
});

// --- Save Session ---
$("btn-save-session").addEventListener("click", async () => {
  const actionsList = Object.values(state.resultsByAction);
  if (!actionsList.length) {
    showError("还没有可保存的分析结果。");
    return;
  }
  const privacy = $("chk-privacy-no-photo").checked;
  try {
    $("btn-save-session").disabled = true;
    await saveSession({
      privacy_no_photo: privacy,
      note: $("input-note").value.trim(),
      affected_side: $("sel-affected-side").value,
      actions: actionsList,
    });
    showToast(privacy ? "已保存到本机（隐私无图模式，未保存照片）" : "已保存到本机浏览器康复记录！");
    $("input-note").value = "";
    state.resultsByAction = {};
    renderStepper();
    await refreshSessions();
  } catch (err) {
    showError(err.message || "保存失败");
  } finally {
    $("btn-save-session").disabled = false;
  }
});

// --- Sessions & SVG Trend ---
async function refreshSessions() {
  state.sessions = await listSessions();
  state.trend = buildTrendFromSessions(state.sessions);
  $("trend-count").textContent = `${state.sessions.length} 次记录`;
  if ($("tab-trend").classList.contains("active")) renderTrendTab();
  if ($("tab-compare").classList.contains("active")) renderCompareTab();
  if ($("tab-report").classList.contains("active")) renderReportTab();
}

function buildTrendSVG(trend, visibleSet, width = 820, height = 270) {
  if (!trend.length) return "";
  const padL = 44, padR = 24, padT = 20, padB = 42;
  const iw = width - padL - padR;
  const ih = height - padT - padB;
  const n = trend.length;
  const xAt = (i) => (n === 1 ? padL + iw / 2 : padL + (iw * i) / (n - 1));
  const yAt = (v) => padT + ih * (1 - Math.max(0, Math.min(100, v)) / 100);

  let grid = "";
  for (let y = 0; y <= 100; y += 20) {
    const py = yAt(y);
    grid += `<line x1="${padL}" y1="${py}" x2="${width - padR}" y2="${py}" stroke="#e7efec" stroke-width="1" />`;
    grid += `<text x="${padL - 8}" y="${py + 4}" text-anchor="end" font-size="11" fill="#6b807a">${y}</text>`;
  }

  let xLabels = "";
  const step = Math.max(1, Math.ceil(n / 8));
  trend.forEach((pt, i) => {
    if (i % step === 0 || i === n - 1) {
      xLabels += `<text x="${xAt(i)}" y="${height - 14}" text-anchor="middle" font-size="10.5" fill="#6b807a">${fmtShortDate(pt.created_at)}</text>`;
    }
  });

  let paths = "";
  SERIES_META.forEach((s) => {
    if (!visibleSet.has(s.key)) return;
    const pts = trend
      .map((pt, i) => {
        const val = s.key === "overall" ? pt.overall_score : pt.region_scores?.[s.key];
        return val != null ? { x: xAt(i), y: yAt(val), val } : null;
      })
      .filter(Boolean);
    if (!pts.length) return;
    if (pts.length > 1) {
      const d = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      paths += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round" />`;
    }
    pts.forEach((p) => {
      paths += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${s.key === "overall" ? 4.5 : 3}" fill="#fff" stroke="${s.color}" stroke-width="2"><title>${s.label}: ${p.val}</title></circle>`;
    });
  });

  return `<svg viewBox="0 0 ${width} ${height}" style="width:100%; height:auto; display:block;">${grid}${xLabels}${paths}</svg>`;
}

function renderTrendTab() {
  const leg = $("trend-legend");
  leg.innerHTML = "";
  SERIES_META.forEach((s) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "legend-toggle";
    btn.style.opacity = state.visibleSeries.has(s.key) ? "1" : "0.42";
    btn.innerHTML = `<span class="legend-dot" style="background:${s.color}"></span>${s.label}`;
    btn.addEventListener("click", () => {
      if (state.visibleSeries.has(s.key)) state.visibleSeries.delete(s.key);
      else state.visibleSeries.add(s.key);
      renderTrendTab();
    });
    leg.appendChild(btn);
  });

  const box = $("trend-chart-box");
  box.innerHTML = state.trend.length
    ? buildTrendSVG(state.trend, state.visibleSeries)
    : `<div class="empty-state">保存至少 1 次打卡记录后，这里会自动绘制你的对称参考分变化曲线。</div>`;

  const list = $("history-list");
  if (!state.sessions.length) {
    list.innerHTML = `<div class="empty-state">暂无记录（记录保存在当前设备浏览器本地，建议定期点右上角「导出备份」）</div>`;
    return;
  }

  list.innerHTML = state.sessions
    .map((s) => {
      const acts = (s.actions || []).map((a) => actionName(a.action_type)).join("、");
      return `
        <div class="history-item">
          <div class="history-meta">
            <div class="history-date">${fmtDate(s.created_at)}</div>
            <div class="history-tags">
              ${s.privacy_no_photo ? `<span class="badge badge-good">🔒 仅存分数</span>` : `<span class="badge badge-info">📸 含叠加图</span>`}
              <span>动作：${escapeHtml(acts)}</span>
              ${s.note ? `<span>· 备注：${escapeHtml(s.note)}</span>` : ""}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:14px;">
            <div class="history-score">${s.overall_score.toFixed(1)}</div>
            <button class="btn btn-danger btn-sm" data-del="${escapeHtml(s.id)}">删除</button>
          </div>
        </div>
      `;
    })
    .join("");

  list.querySelectorAll("[data-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("确定删除这条本地打卡记录吗？")) return;
      await deleteSession(btn.dataset.del);
      showToast("已删除该记录");
      await refreshSessions();
    });
  });
}

// Backup export / import JSON (protects patients when switching phones!)
$("btn-export-backup").addEventListener("click", () => {
  if (!state.sessions.length) {
    showToast("暂无可导出的打卡记录");
    return;
  }
  const blob = new Blob([JSON.stringify(state.sessions, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `facerehab-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  showToast(`已导出 ${state.sessions.length} 条记录备份`);
});

$("btn-import-backup").addEventListener("click", () => $("backup-file-input").click());
$("backup-file-input").addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  e.target.value = "";
  if (!f) return;
  try {
    const parsed = JSON.parse(await f.text());
    const n = await importSessions(parsed);
    await refreshSessions();
    showToast(`已成功恢复 ${n} 条历史记录！`);
  } catch (err) {
    alert("导入失败：" + (err.message || err));
  }
});

// --- Compare Tab ---
function renderCompareTab() {
  const selA = $("cmp-sel-a");
  const selB = $("cmp-sel-b");
  const body = $("compare-body");

  if (state.sessions.length < 2) {
    selA.innerHTML = "";
    selB.innerHTML = "";
    body.innerHTML = `<div class="empty-state">需要至少 2 条打卡记录才能进行双日对比。</div>`;
    return;
  }

  const prevA = selA.value;
  const prevB = selB.value;
  const opts = state.sessions
    .map((s) => `<option value="${escapeHtml(s.id)}">${fmtDate(s.created_at)}（${s.overall_score.toFixed(1)} 分）</option>`)
    .join("");
  selA.innerHTML = opts;
  selB.innerHTML = opts;
  selA.value = state.sessions.some((s) => s.id === prevA) ? prevA : state.sessions[state.sessions.length - 1].id;
  selB.value = state.sessions.some((s) => s.id === prevB) ? prevB : state.sessions[0].id;

  const a = state.sessions.find((s) => s.id === selA.value);
  const b = state.sessions.find((s) => s.id === selB.value);
  if (!a || !b) return;

  const deltaHtml = (vA, vB) => {
    const d = vB - vA;
    if (Math.abs(d) < 0.05) return `<span class="delta-pill delta-flat">0.0</span>`;
    const cls = d > 0 ? "delta-up" : "delta-down";
    return `<span class="delta-pill ${cls}">${d > 0 ? "+" : ""}${d.toFixed(1)} ${d > 0 ? "↑" : "↓"}</span>`;
  };

  const rows = [
    { label: "综合对称参考分", a: a.overall_score, b: b.overall_score },
    ...REGION_META.map((r) => ({
      label: r.label,
      a: a.region_scores?.[r.key] ?? 0,
      b: b.region_scores?.[r.key] ?? 0,
    })),
  ];

  const imgA = a.actions?.[0]?.overlay_url;
  const imgB = b.actions?.[0]?.overlay_url;

  body.innerHTML = `
    <table class="report-table">
      <thead>
        <tr><th>指标</th><th>较早（${fmtDate(a.created_at)}）</th><th>较新（${fmtDate(b.created_at)}）</th><th>变化</th></tr>
      </thead>
      <tbody>
        ${rows
          .map(
            (r) => `<tr>
              <td><strong>${r.label}</strong></td>
              <td>${r.a.toFixed(1)}</td>
              <td>${r.b.toFixed(1)}</td>
              <td>${deltaHtml(r.a, r.b)}</td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>
    ${
      imgA || imgB
        ? `<div class="grid-equal">
            <div>
              <div style="font-size:12px; color:var(--muted); margin-bottom:6px;">较早记录叠加图</div>
              ${imgA ? `<img src="${imgA}" class="overlay-result" />` : `<div class="empty-state">该记录启用了隐私无图模式</div>`}
            </div>
            <div>
              <div style="font-size:12px; color:var(--muted); margin-bottom:6px;">较新记录叠加图</div>
              ${imgB ? `<img src="${imgB}" class="overlay-result" />` : `<div class="empty-state">该记录启用了隐私无图模式</div>`}
            </div>
          </div>`
        : `<div class="empty-state" style="padding:16px;">这两条记录均为「隐私无图模式」，已为你完成纯量化分数对比。</div>`
    }
  `;
}

$("cmp-sel-a").addEventListener("change", renderCompareTab);
$("cmp-sel-b").addEventListener("change", renderCompareTab);

// --- Report Tab ---
function renderReportTab() {
  const sheet = $("report-sheet");
  const hasData = state.trend.length > 0;
  $("btn-print-report").disabled = !hasData;
  $("btn-poster-report").disabled = !hasData;

  if (!hasData) {
    sheet.innerHTML = `<div class="empty-state">暂无打卡记录，保存记录后自动生成复诊记录单。</div>`;
    return;
  }

  const first = state.trend[0];
  const last = state.trend[state.trend.length - 1];
  const diff = (v2, v1) => {
    const d = v2 - v1;
    return `${d > 0 ? "+" : ""}${d.toFixed(1)}`;
  };

  const synItems = [];
  const seen = new Set();
  state.sessions.forEach((s) => {
    (s.synkinesis || []).forEach((item) => {
      if (item.description && !seen.has(item.description)) {
        seen.add(item.description);
        synItems.push(`${fmtDate(s.created_at)} · ${item.description}`);
      }
    });
  });

  const thumbs = [];
  state.sessions.slice(0, 6).forEach((s) => {
    const act = (s.actions || []).find((a) => a.overlay_url);
    if (act) {
      thumbs.push({ url: act.overlay_url, label: `${fmtShortDate(s.created_at)} · ${s.overall_score.toFixed(1)}分` });
    }
  });

  sheet.innerHTML = `
    <div class="report-header">
      <div>
        <h2>个人面部康复阶段记录单</h2>
        <div style="font-size:13px; color:var(--muted);">
          统计周期：${fmtDate(first.created_at)} 至 ${fmtDate(last.created_at)} · 共 ${state.trend.length} 次打卡
        </div>
      </div>
      <div style="text-align:right; font-size:12px; color:var(--muted);">
        <div>颜复 FaceRehab Web</div>
        <div>本地离线导出 · ${new Date().toLocaleDateString("zh-CN")}</div>
      </div>
    </div>

    <h3 style="margin:0 0 8px; font-size:15px;">一、综合与分项变化汇总</h3>
    <table class="report-table">
      <thead>
        <tr><th>部位 / 指标</th><th>首次记录</th><th>最新记录</th><th>累计变化</th></tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>综合对称参考分</strong></td>
          <td>${first.overall_score.toFixed(1)}</td>
          <td>${last.overall_score.toFixed(1)}</td>
          <td><strong>${diff(last.overall_score, first.overall_score)}</strong></td>
        </tr>
        ${REGION_META.map((r) => {
          const v1 = first.region_scores?.[r.key] ?? 0;
          const v2 = last.region_scores?.[r.key] ?? 0;
          return `<tr><td>${r.label}</td><td>${v1.toFixed(1)}</td><td>${v2.toFixed(1)}</td><td>${diff(v2, v1)}</td></tr>`;
        }).join("")}
      </tbody>
    </table>

    <h3 style="margin:18px 0 8px; font-size:15px;">二、对称参考分趋势图</h3>
    ${buildTrendSVG(state.trend, new Set(["overall", "eye", "mouth", "brow"]), 780, 230)}

    <h3 style="margin:18px 0 8px; font-size:15px;">三、联带运动观察记录（52 维肌肉通道）</h3>
    <div style="font-size:13px; color:var(--text);">
      ${
        synItems.length
          ? synItems.map((t) => `• ${escapeHtml(t)}`).join("<br/>")
          : "当前周期内暂未记录到明显的联带运动提醒。"
      }
    </div>

    ${
      thumbs.length
        ? `<h3 style="margin:18px 0 6px; font-size:15px;">四、近期对称标尺叠加图（最多 6 次）</h3>
           <div class="report-thumbs">
             ${thumbs
               .map((t) => `<div class="report-thumb-card"><img src="${t.url}" /><div>${escapeHtml(t.label)}</div></div>`)
               .join("")}
           </div>`
        : ""
    }

    <div class="report-disclaimer">
      <strong>免责声明：</strong>本记录单由纯浏览器本地工具「颜复 FaceRehab Web」离线生成，量化分值仅反映图像中面部关键点的左右几何对称性变化趋势，<strong>非医疗器械输出，不作为临床诊断、严重程度分级或治疗方案依据</strong>。请结合面诊与医生专业评估解读。
    </div>
  `;
}

$("btn-print-report").addEventListener("click", () => window.print());
$("btn-poster-report").addEventListener("click", async () => {
  const dataUrl = await generateReportPoster(state.sessions, state.trend);
  if (!dataUrl) return;
  $("poster-preview-img").src = dataUrl;
  const dl = $("poster-download-btn");
  dl.href = dataUrl;
  dl.download = `facerehab-report-${new Date().toISOString().slice(0, 10)}.png`;
  $("poster-modal").classList.add("open");
});

const closePoster = () => $("poster-modal").classList.remove("open");
$("poster-close-btn").addEventListener("click", closePoster);
$("poster-close-btn2").addEventListener("click", closePoster);
$("poster-modal").addEventListener("click", (e) => {
  if (e.target === $("poster-modal")) closePoster();
});

// --- Manual Offline Engine Import (Zero-Network Escape Hatch) ---
$("engine-file-input").addEventListener("change", async (e) => {
  const files = e.target.files;
  if (!files || !files.length) return;
  try {
    cancelActiveDownload();
    resetEngineState();
    renderEngineLoading({
      stage: "initializing",
      percent: 60,
      fromCache: true,
      customTitle: "正在解析并校验离线 AI 引擎包，请稍候...",
    });
    const res = await importEngineFiles(files);
    if (!res.complete) {
      showToast(`已导入 ${res.importedCount} 个组件，还缺少：${res.missingLabels.join("、")}`);
      renderEngineError(`已保存 ${res.importedCount} 个组件，请继续选择缺少的组件：${res.missingLabels.join("、")}`);
      return;
    }
    showToast("离线引擎包导入成功！正在本机离线启动...");
    await initEngineWithRetry(1);
  } catch (err) {
    renderEngineError(err.message || String(err));
    showToast("导入未成功，请确认文件是否正确");
  } finally {
    e.target.value = "";
  }
});

let _engineInitSeq = 0;

async function initEngineWithRetry(maxAttempts = 2) {
  const seq = ++_engineInitSeq;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (seq !== _engineInitSeq) return;
    renderEngineLoading({
      percent: attempt === 1 ? 2 : 5,
      stage: "downloading",
      customTitle:
        attempt === 1
          ? "正在检测本机缓存并加载 AI 面部关键点引擎（约 17.1 MB）..."
          : `正在进行第 ${attempt}/${maxAttempts} 轮多线路重试（已完成部分自动跳过）...`,
    });
    try {
      await ensureEngineReady((prog) => {
        if (seq !== _engineInitSeq) return;
        if (prog.stage === "ready") {
          renderEngineReady(prog.fromCache);
        } else {
          renderEngineLoading(prog);
        }
      });
      if (seq !== _engineInitSeq) return;
      state.engineReady = true;
      renderEngineReady(wasEngineLoadedFromCache());
      return;
    } catch (err) {
      if (err?.cancelled || seq !== _engineInitSeq) return;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      renderEngineError(err.message || String(err));
    }
  }
}

// --- Boot ---
async function boot() {
  renderStepper();
  renderSamples();
  await refreshSessions();
  await initEngineWithRetry(2);
}

boot();
