// High-DPI Mobile & WeChat-Friendly Doctor Visit Report Poster Generator (1080px PNG)
// Renders a crisp clinical summary image inside a preview modal so mobile users can long-press to save!
import { REGION_META } from "./rehabEngine.js?v=20261231a";

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx, text, maxW, maxLines = 2) {
  const lines = [];
  let cur = "";
  for (const ch of String(text || "")) {
    const next = cur + ch;
    if (ctx.measureText(next).width > maxW && cur.length > 0) {
      lines.push(cur);
      cur = ch;
      if (lines.length === maxLines - 1) break;
    } else {
      cur = next;
    }
  }
  const rest = String(text || "").slice(lines.join("").length);
  if (rest) {
    let last = rest;
    if (ctx.measureText(last).width > maxW) {
      while (last.length > 1 && ctx.measureText(last + "…").width > maxW) last = last.slice(0, -1);
      last += "…";
    }
    lines.push(last);
  }
  return lines.slice(0, maxLines);
}

function loadImg(url) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = url;
  });
}

function fmtDate(iso) {
  return iso ? iso.replace("T", " ").slice(0, 16) : "";
}

function fmtShort(iso) {
  return iso ? iso.slice(5, 16).replace("T", " ") : "";
}

export async function generateReportPoster(sessions, trend) {
  if (!trend || !trend.length) return null;

  const first = trend[0];
  const last = trend[trend.length - 1];
  const synItems = [];
  const seen = new Set();
  sessions.forEach((s) => {
    (s.synkinesis || []).forEach((it) => {
      if (it.description && !seen.has(it.description)) {
        seen.add(it.description);
        synItems.push(`${fmtShort(s.created_at)} · ${it.description}`);
      }
    });
  });

  const thumbMeta = [];
  for (const s of sessions.slice(0, 4)) {
    const act = (s.actions || []).find((a) => a.overlay_url);
    if (act) {
      const img = await loadImg(act.overlay_url);
      if (img) thumbMeta.push({ img, label: `${fmtShort(s.created_at)} · ${s.overall_score.toFixed(1)}分` });
    }
  }

  const W = 1080;
  const synRows = Math.max(1, Math.min(4, synItems.length));
  const thumbsH = thumbMeta.length ? 290 : 0;
  const H = 200 + 380 + 310 + 90 + synRows * 36 + thumbsH + 140;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // Clean clinical warm-white canvas
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#2e9b7f";
  ctx.fillRect(0, 0, W, 12);

  let y = 74;
  ctx.fillStyle = "#217a63";
  ctx.font = "800 38px 'PingFang SC','Microsoft YaHei',sans-serif";
  ctx.fillText("个人面部康复阶段记录单", 60, y);

  ctx.textAlign = "right";
  ctx.fillStyle = "#607670";
  ctx.font = "600 18px 'PingFang SC','Microsoft YaHei',sans-serif";
  ctx.fillText("颜复 FaceRehab Web · 本地离线生成", W - 60, y - 12);
  ctx.fillText(`导出日期：${new Date().toLocaleDateString("zh-CN")}`, W - 60, y + 14);
  ctx.textAlign = "left";

  y += 34;
  ctx.fillStyle = "#607670";
  ctx.font = "500 20px 'PingFang SC','Microsoft YaHei',sans-serif";
  ctx.fillText(`统计周期：${fmtDate(first.created_at)} 至 ${fmtDate(last.created_at)} · 共 ${trend.length} 次打卡`, 60, y);

  y += 22;
  ctx.strokeStyle = "#2e9b7f";
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(60, y); ctx.lineTo(W - 60, y); ctx.stroke();

  // Section 1: Summary table
  y += 46;
  ctx.fillStyle = "#1f332e";
  ctx.font = "700 24px 'PingFang SC','Microsoft YaHei',sans-serif";
  ctx.fillText("一、综合与分项变化汇总", 60, y);
  y += 20;

  const rows = [
    { label: "综合对称参考分", v1: first.overall_score, v2: last.overall_score, bold: true },
    ...REGION_META.map((r) => ({
      label: r.label,
      v1: first.region_scores?.[r.key] ?? 0,
      v2: last.region_scores?.[r.key] ?? 0,
      bold: false,
    })),
  ];

  const colX = [60, 380, 590, 800, 1020];
  const rowH = 44;
  ctx.fillStyle = "#f2f9f6";
  ctx.fillRect(60, y, 960, rowH);
  ctx.strokeStyle = "#dde8e4";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(60, y, 960, rowH);

  ctx.fillStyle = "#1f332e";
  ctx.font = "700 19px 'PingFang SC','Microsoft YaHei',sans-serif";
  ["部位 / 指标", "首次记录", "最新记录", "累计变化"].forEach((hText, i) => {
    ctx.fillText(hText, colX[i] + 16, y + 29);
  });
  y += rowH;

  rows.forEach((r) => {
    ctx.fillStyle = r.bold ? "#f9fdfb" : "#ffffff";
    ctx.fillRect(60, y, 960, rowH);
    ctx.strokeStyle = "#dde8e4";
    ctx.strokeRect(60, y, 960, rowH);
    const d = r.v2 - r.v1;
    const dStr = `${d > 0 ? "+" : ""}${d.toFixed(1)}`;
    ctx.fillStyle = "#1f332e";
    ctx.font = `${r.bold ? 700 : 500} 19px 'PingFang SC','Microsoft YaHei',sans-serif`;
    ctx.fillText(r.label, colX[0] + 16, y + 29);
    ctx.fillText(r.v1.toFixed(1), colX[1] + 16, y + 29);
    ctx.fillText(r.v2.toFixed(1), colX[2] + 16, y + 29);
    ctx.fillStyle = d > 0.2 ? "#1d7a56" : d < -0.2 ? "#b54035" : "#607670";
    ctx.font = "700 19px 'PingFang SC','Microsoft YaHei',sans-serif";
    ctx.fillText(dStr, colX[3] + 16, y + 29);
    y += rowH;
  });

  // Section 2: Trend line chart
  y += 46;
  ctx.fillStyle = "#1f332e";
  ctx.font = "700 24px 'PingFang SC','Microsoft YaHei',sans-serif";
  ctx.fillText("二、对称参考分趋势图", 60, y);
  y += 18;

  const chX = 110, chY = y, chW = 890, chH = 210;
  ctx.fillStyle = "#fafdfc";
  roundRect(ctx, 60, chY, 960, chH + 46, 12);
  ctx.fill();
  ctx.strokeStyle = "#dde8e4";
  ctx.stroke();

  const xAt = (i) => (trend.length === 1 ? chX + chW / 2 : chX + (chW * i) / (trend.length - 1));
  const yAt = (val) => chY + 20 + (chH - 30) * (1 - Math.max(0, Math.min(100, val)) / 100);

  for (let g = 0; g <= 100; g += 20) {
    const gy = yAt(g);
    ctx.strokeStyle = "#e6efec";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(chX, gy); ctx.lineTo(chX + chW, gy); ctx.stroke();
    ctx.fillStyle = "#607670";
    ctx.font = "500 14px 'PingFang SC',sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(String(g), chX - 10, gy + 5);
    ctx.textAlign = "left";
  }

  const series = [
    { key: "overall", color: "#1f7a62", w: 4 },
    { key: "eye", color: "#3d8fd1", w: 2.2 },
    { key: "mouth", color: "#c96a7e", w: 2.2 },
    { key: "brow", color: "#2e9b7f", w: 2.2 },
  ];
  series.forEach((s) => {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.w;
    ctx.beginPath();
    trend.forEach((pt, i) => {
      const val = s.key === "overall" ? pt.overall_score : (pt.region_scores?.[s.key] ?? 0);
      const px = xAt(i), py = yAt(val);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    if (trend.length > 1) ctx.stroke();
    trend.forEach((pt, i) => {
      const val = s.key === "overall" ? pt.overall_score : (pt.region_scores?.[s.key] ?? 0);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(xAt(i), yAt(val), s.key === "overall" ? 5.5 : 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    });
  });

  // X-axis date ticks
  const step = Math.max(1, Math.ceil(trend.length / 6));
  ctx.fillStyle = "#607670";
  ctx.font = "500 13px 'PingFang SC',sans-serif";
  ctx.textAlign = "center";
  trend.forEach((pt, i) => {
    if (i % step === 0 || i === trend.length - 1) {
      ctx.fillText(fmtShort(pt.created_at), xAt(i), chY + chH + 28);
    }
  });
  ctx.textAlign = "left";
  y = chY + chH + 84;

  // Section 3: Synkinesis observations
  ctx.fillStyle = "#1f332e";
  ctx.font = "700 24px 'PingFang SC','Microsoft YaHei',sans-serif";
  ctx.fillText("三、联带运动观察记录（52 维肌肉通道）", 60, y);
  y += 32;
  ctx.fillStyle = "#334c45";
  ctx.font = "500 18px 'PingFang SC','Microsoft YaHei',sans-serif";
  if (synItems.length === 0) {
    ctx.fillText("• 当前周期内暂未观察到明显的联带运动提醒。", 64, y);
    y += 36;
  } else {
    synItems.slice(0, 4).forEach((txt) => {
      const lines = wrapText(ctx, `• ${txt}`, 950, 1);
      ctx.fillText(lines[0], 64, y);
      y += 34;
    });
  }

  // Section 4: Recent overlay thumbnails
  if (thumbMeta.length) {
    y += 26;
    ctx.fillStyle = "#1f332e";
    ctx.font = "700 24px 'PingFang SC','Microsoft YaHei',sans-serif";
    ctx.fillText("四、近期对称标尺叠加图", 60, y);
    y += 20;
    const gap = 20;
    const tw = Math.floor((960 - gap * (thumbMeta.length - 1)) / Math.max(thumbMeta.length, 2));
    const th = 210;
    thumbMeta.forEach((t, i) => {
      const tx = 60 + i * (tw + gap);
      ctx.save();
      roundRect(ctx, tx, y, tw, th, 12);
      ctx.clip();
      const ir = (t.img.naturalWidth || 1) / (t.img.naturalHeight || 1);
      const br = tw / th;
      let sx = 0, sy = 0, sw = t.img.naturalWidth, sh = t.img.naturalHeight;
      if (ir > br) { sw = sh * br; sx = (t.img.naturalWidth - sw) / 2; }
      else { sh = sw / br; sy = (t.img.naturalHeight - sh) / 2; }
      ctx.drawImage(t.img, sx, sy, sw, sh, tx, y, tw, th);
      ctx.restore();
      ctx.strokeStyle = "#dde8e4";
      ctx.lineWidth = 1.5;
      roundRect(ctx, tx, y, tw, th, 12);
      ctx.stroke();

      ctx.fillStyle = "#607670";
      ctx.font = "600 15px 'PingFang SC',sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(t.label, tx + tw / 2, y + th + 24);
      ctx.textAlign = "left";
    });
    y += th + 54;
  }

  // Disclaimer footer
  ctx.strokeStyle = "#dde8e4";
  ctx.setLineDash([5, 5]);
  ctx.beginPath(); ctx.moveTo(60, H - 92); ctx.lineTo(W - 60, H - 92); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#607670";
  ctx.font = "500 16px 'PingFang SC','Microsoft YaHei',sans-serif";
  const discLines = wrapText(
    ctx,
    "免责声明：本记录单由「颜复 FaceRehab Web」在本地浏览器离线生成，分值仅反映图像面部关键点对称性变化趋势，非医疗器械输出，不替代医生专业诊断与治疗建议。",
    960,
    2
  );
  discLines.forEach((ln, idx) => ctx.fillText(ln, 60, H - 58 + idx * 24));

  return canvas.toDataURL("image/png");
}
