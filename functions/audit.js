/**
 * #530 ตรวจ "ค่าถูกเขียนกลับ" ทุกคืน (ต่อจาก nightlyBackup)
 *   เทียบสำรอง 3 คืนติดกัน (ก่อน 2 คืน → เมื่อคืน → คืนนี้) · ช่องที่ A → B → A = แก้แล้วถูกทับกลับเป็นค่าเก่า
 *   (เครื่องค้างส่งทับ: 20 พ.ย. 69 บิลปาล์ม 17 ใบ · 26 พ.ย. วันลง A.1 A.2 · 30 พ.ย. ผลจับ A.7)
 *   ผลเขียนที่ /tawan_audit/latest — แอปฝั่ง admin อ่านแล้วขึ้นแถบเตือน
 *   ⚠️ เห็นแค่รายคืน: ทับแล้วแก้คืนในวันเดียวกันจะไม่เห็น · พี่แก้กลับเองตั้งใจก็ขึ้นได้ (ให้พี่ดูเอง)
 */
const zlib = require("zlib");

const SKIP_LEAF = new Set(["qty", "shopQty", "balanceAfter", "hdrAt", "updatedAt",
  "rev", "lastSeen", "at", "ts", "_uf", "editedAt", "editedBy"]);
const SKIP_TOP = new Set(["deletedIds", "deletedPondNames", "kanDraft", "marketPrices",
  "forecastPrices", "clerkCash", "settings"]);
const TOP_TH = {
  ponds: "บ่อ", palmMoney: "เงินปาล์ม", palmFertilizer: "ปุ๋ยปาล์ม", palmPlots: "แปลงปาล์ม",
  inventoryItems: "สินค้า", inventoryLog: "เบิก/รับของ", sales: "ขายของ", shopLog: "หน้าร้าน",
  electricityBills: "ค่าไฟ", staff: "พนักงาน", dailyLaborWeeks: "ค่าแรง", stockBills: "บิลรับของ",
  medProtocols: "Protocol", fundBuys: "กองทุน", fundSells: "กองทุน", fundNav: "กองทุน",
  harvestLog: "ประวัติจับ", shopCompanies: "บริษัท",
};

function unz(z) {
  return JSON.parse(zlib.gunzipSync(Buffer.from(z, "base64")).toString("utf8"));
}

function isIdArr(v) {
  return Array.isArray(v) && v.length > 0 &&
    v.every((x) => x && typeof x === "object" && x.id !== undefined && x.id !== null);
}

function itemLabel(x) {
  return x.name || x.itemName || x.date || x.month || x.weekEnd || x.closeDate || String(x.id);
}

// path (ไว้เทียบ) → {label (ไว้โชว์), v (JSON)}
function flat(o, path, label, out) {
  if (o && typeof o === "object" && !Array.isArray(o)) {
    for (const k of Object.keys(o)) {
      if (SKIP_LEAF.has(k)) continue;
      flat(o[k], path + "/" + k, label ? label + " · " + k : k, out);
    }
  } else if (isIdArr(o)) {
    for (const x of o) {
      flat(x, path + "/#" + x.id, label + " · " + itemLabel(x), out);
    }
  } else {
    out.set(path, {label, v: JSON.stringify(o === undefined ? null : o)});
  }
}

function flatDoc(d) {
  const out = new Map();
  for (const k of Object.keys(d || {})) {
    if (SKIP_TOP.has(k)) continue;
    if (k === "ponds") {
      for (const p of d.ponds || []) flat(p, "/ponds/" + p.id, "บ่อ " + p.name, out);
      continue;
    }
    if (k === "electricityBills" && Array.isArray(d[k])) {
      for (const b of d[k]) flat(b, "/elec/" + b.month + (b.tid || ""), "ค่าไฟ " + b.month, out);
      continue;
    }
    flat(d[k], "/" + k, TOP_TH[k] || k, out);
  }
  return out;
}

// เวลาแก้รายช่อง (_uf) ทั้งก้อน: "path|ช่อง" → {t, l} · "path|*" = มีแถวนี้อยู่
function ufDoc(d) {
  const out = new Map();
  const walk = (o, path, label) => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o)) {
      if (isIdArr(o)) o.forEach((x) => walk(x, path + "/#" + x.id, label + " · " + itemLabel(x)));
      return;
    }
    out.set(path + "|*", {t: 0, l: label});
    if (o._uf) for (const k of Object.keys(o._uf)) out.set(path + "|" + k, {t: +o._uf[k] || 0, l: label + " · " + k});
    for (const k of Object.keys(o)) if (k !== "_uf" && Array.isArray(o[k])) walk(o[k], path + "/" + k, label);
  };
  for (const k of Object.keys(d || {})) {
    if (k === "ponds") (d.ponds || []).forEach((p) => walk(p, "/ponds/" + p.id, "บ่อ " + p.name));
    else if (Array.isArray(d[k]) && isIdArr(d[k])) walk(d[k], "/" + k, TOP_TH[k] || k);
  }
  out.set("|*", {t: 0, l: ""});
  if (d && d._uf) for (const k of Object.keys(d._uf)) out.set("|" + k, {t: +d._uf[k] || 0, l: k});
  return out;
}

// a = ก่อน 2 คืน · b = เมื่อคืน · c = คืนนี้ (object ข้อมูลแอป)
function findReverts(a, b, c) {
  const fa = flatDoc(a), fb = flatDoc(b), fc = flatDoc(c);
  const rows = [];
  for (const [p, cv] of fc) {
    const av = fa.get(p), bv = fb.get(p);
    if (!av || !bv) continue;
    if (cv.v === av.v && bv.v !== av.v) rows.push({l: cv.label, b: bv.v.slice(0, 80), c: cv.v.slice(0, 80)});
  }
  // #530 หลังมี _uf: ช่องที่เวลาแก้ "ถอยหลัง" (คืนนี้เก่ากว่าเมื่อคืน หรือหายไป) = ถูกเครื่องค้างส่งทับแน่นอน
  const ub = ufDoc(b), uc = ufDoc(c);
  for (const [p, t] of ub) {
    const tc = uc.get(p);
    if (tc === undefined && !uc.has(p.slice(0, p.lastIndexOf("|")) + "|*")) continue;   // แถวถูกลบทั้งแถว
    if (p.endsWith("|*")) continue;
    if (!tc || tc.t < t.t) rows.push({l: t.l, b: "แก้ " + new Date(t.t + 7 * 3600e3).toISOString().slice(0, 16).replace("T", " "), c: "ถูกทับด้วยค่าเก่า"});
  }
  const seen = new Set();
  return rows.filter((r) => !seen.has(r.l) && seen.add(r.l));
}

module.exports = {unz, flatDoc, findReverts};
