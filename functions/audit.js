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

// ไม่มีช่อง = false = ว่าง (เช่น useOnArrival ไม่ติ๊ก) นับเป็นค่าเดียวกัน กันแจ้งเตือนเกิน
const J = (v) => JSON.stringify(v === undefined || v === false || v === "" ? null : v);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const ufT = (o, k) => (isObj(o) && isObj(o._uf) && +o._uf[k]) || 0;
const fmtT = (t) => new Date(t + 7 * 3600e3).toISOString().slice(0, 16).replace("T", " ");

// #533 เดิมแตกทั้ง 3 ก้อนเป็นตารางทุกช่อง → หน่วยความจำ 256 MB ไม่พอ (คืน 1 ธ.ค. 69 ล่ม)
//      ตอนนี้ไล่ทีละชั้น ข้ามส่วนที่เมื่อคืนกับคืนนี้ไม่เปลี่ยน (ค่าถูกทับต้องเปลี่ยนเมื่อคืน หรือคืนนี้)
// a = ก่อน 2 คืน · b = เมื่อคืน · c = คืนนี้ (object ข้อมูลแอป)
function findReverts(a, b, c) {
  const rows = [];
  const walk = (av, bv, cv, label) => {
    const sb = J(bv), sc = J(cv);
    if (sb === sc && sb === J(av)) return;
    if (isIdArr(av) || isIdArr(bv) || isIdArr(cv)) {
      const m = (arr) => {
        const r = new Map();
        (Array.isArray(arr) ? arr : []).forEach((x) => { if (x && x.id != null) r.set(String(x.id), x); });
        return r;
      };
      const ma = m(av), mb = m(bv);
      for (const [id, xc] of m(cv)) walk(ma.get(id), mb.get(id), xc, label + " · " + itemLabel(xc));
      return;
    }
    if (isObj(av) || isObj(bv) || isObj(cv)) {
      if (!isObj(cv)) return;   // ทั้งก้อนหาย = ลบ ไม่ใช่ทับ
      // _uf: เวลาแก้ "ถอยหลัง" = เครื่องค้างส่งเอาของเก่ามาทับแน่นอน
      if (isObj(bv) && isObj(bv._uf)) {
        for (const k of Object.keys(bv._uf)) {
          const t = +bv._uf[k] || 0;
          if (ufT(cv, k) < t) rows.push({l: label + " · " + k, b: "แก้ " + fmtT(t), c: "ถูกทับด้วยค่าเก่า"});
        }
      }
      const keys = new Set([...Object.keys(isObj(av) ? av : {}), ...Object.keys(isObj(bv) ? bv : {}), ...Object.keys(cv)]);
      for (const k of keys) {
        if (SKIP_LEAF.has(k)) continue;
        if (ufT(cv, k) > ufT(bv, k)) continue;   // คืนนี้มีคนแก้ช่องนี้จริง (ปิดรอบ · แก้กลับเอง) ไม่ใช่ถูกทับ
        walk(isObj(av) ? av[k] : undefined, isObj(bv) ? bv[k] : undefined, cv[k], label ? label + " · " + k : k);
      }
      return;
    }
    const sa = J(av);
    if (sc === sa && sb !== sa) rows.push({l: label, b: sb.slice(0, 80), c: sc.slice(0, 80)});
  };
  const elec = (d) => {
    const o = {};
    ((d && d.electricityBills) || []).forEach((x) => { if (x && x.month) o[x.month + (x.tid || "")] = x; });
    return o;
  };
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {}), ...Object.keys(c || {})]);
  for (const k of keys) {
    if (SKIP_TOP.has(k) || k === "_uf") continue;
    if (k === "ponds") {
      const m = (d) => new Map(((d && d.ponds) || []).map((p) => [p.id, p]));
      const ma = m(a), mb = m(b);
      for (const [id, pc] of m(c)) walk(ma.get(id), mb.get(id), pc, "บ่อ " + pc.name);
    } else if (k === "electricityBills") {
      walk(elec(a), elec(b), elec(c), "ค่าไฟ");
    } else {
      walk(a && a[k], b && b[k], c && c[k], TOP_TH[k] || k);
    }
  }
  const seen = new Set();
  return rows.filter((r) => !seen.has(r.l) && seen.add(r.l));
}

// #571 ยอดสต็อก ↔ ประวัติ: ยอดที่เปลี่ยนตั้งแต่เมื่อคืน ต้องเท่ากับผลรวมรายการรับ/เบิกที่เปลี่ยน
//   ต่าง = ยอดเพี้ยนโดยไม่มีประวัติ (บัค #570 ตัดซ้ำตอนเน็ตสะดุด 30 พ.ย.–14 ธ.ค. 69 ไม่มีใครเห็น เพราะ findReverts ข้าม qty)
//   d < 0 = ยอดในแอปต่ำกว่าของจริง · เรียงตามส่วนต่างเทียบยอดที่ใช้
const IN_TYPES = new Set(["in", "adj", "ret"]);
function findStockDrift(b, c) {
  const num = (v) => parseFloat(v) || 0;
  const sum = (d) => {
    const m = new Map();
    ((d && d.inventoryLog) || []).forEach((l) => {
      if (l && l.itemId) m.set(l.itemId, (m.get(l.itemId) || 0) + (IN_TYPES.has(l.type) ? num(l.qty) : -num(l.qty)));
    });
    return m;
  };
  const sb = sum(b), sc = sum(c);
  const qb = new Map(((b && b.inventoryItems) || []).filter((i) => i && i.id).map((i) => [i.id, num(i.qty)]));
  const ub = new Map(((b && b.inventoryItems) || []).filter((i) => i && i.id).map((i) => [i.id, String(i.unit || "")]));
  const out = [];
  ((c && c.inventoryItems) || []).forEach((i) => {
    if (!i || !qb.has(i.id)) return;
    if (ub.get(i.id) !== String(i.unit || "")) return;   // #627 คืนที่เปลี่ยนหน่วย (กระสอบ→กก.) เทียบกันไม่ได้
    const d = Math.round((num(i.qty) - qb.get(i.id) - ((sc.get(i.id) || 0) - (sb.get(i.id) || 0))) * 100) / 100;
    if (Math.abs(d) >= 0.1) out.push({n: String(i.name || ""), u: String(i.unit || ""), d});
  });
  return out.sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
}

module.exports = {unz, findReverts, findStockDrift};
