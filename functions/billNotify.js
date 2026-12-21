/**
 * แจ้งเตือนบิลรับของเข้ากลุ่มไลน์ (entry #284)
 *
 * แอปฝั่งหน้าเว็บเขียน "เหตุการณ์" เปล่าๆ ลง /tawan_events/<id> = {type, billId, actorUid, at}
 * ฟังก์ชันนี้อ่านบิลจริงจาก tawan_app แล้วประกอบข้อความเอง
 *
 * ⚠️ ห้ามเอาข้อความจากฝั่งหน้าเว็บมาส่งเข้าไลน์ตรงๆ — ใครที่ล็อกอินแอปได้ก็เขียน node นี้ได้
 *    ถ้าเชื่อข้อความจากฝั่งนั้น จะกลายเป็นช่องส่งข้อความอะไรก็ได้เข้ากลุ่มไลน์ของฟาร์ม
 * ⚠️ ห้ามใส่ราคา/ยอดเงินลงข้อความ — กลุ่มไลน์มี staff อยู่ด้วย (ข้อมูลการเงินเป็นของเจ้าของเท่านั้น)
 */

const APP_URL = "https://tawanfarm-efd8b.web.app/";   // #620 ลิงก์ใหม่ (เดิม gamekroekphon.github.io)
const MAX_ITEM_LINES = 8;

/** ตัดข้อความให้สั้นและไม่มีขึ้นบรรทัดใหม่ กันข้อความยาวผิดปกติดันรูปแบบเสีย */
function clean(s, max) {
  return String(s == null ? "" : s)
      .replace(/[\r\n\t]+/g, " ")
      .trim()
      .slice(0, max || 80);
}

function itemLines(bill) {
  const items = Array.isArray(bill.items) ? bill.items : [];
  const shown = items.slice(0, MAX_ITEM_LINES)
      .map((x) => `• ${clean(x.name, 40)} ${Number(x.qty) || 0} ${clean(x.unit, 12)}`.trim());
  if (items.length > MAX_ITEM_LINES) {
    shown.push(`• …และอีก ${items.length - MAX_ITEM_LINES} รายการ`);
  }
  return shown;
}

/**
 * ประกอบข้อความจากบิลจริง — คืน null ถ้าสถานะไม่ตรงกับเหตุการณ์ (เช่นถูกอนุมัติไปก่อนแล้ว)
 * @param {string} type ชนิดเหตุการณ์
 * @param {object} bill บิลจาก D.stockBills
 * @return {string|null} ข้อความที่จะส่งเข้าไลน์
 */
function billEventText(type, bill) {
  if (!bill) return null;
  const by = clean(bill.by, 40) || "พนักงาน";
  const n = Array.isArray(bill.items) ? bill.items.length : 0;
  const shop = clean(bill.shop, 40);
  const lines = itemLines(bill);

  if (type === "bill_wait") {
    if (bill.status !== "wait") return null;
    return [
      "📥 บิลรับของรอตรวจ",
      `${by} ส่งบิลมา ${n} รายการ${shop ? ` · ${shop}` : ""}`,
      ...lines,
      "",
      `เปิดแอป › สต็อก เพื่อใส่ราคาและกดอนุมัติ`,
      APP_URL,
    ].join("\n");
  }
  if (type === "bill_back") {
    if (bill.status !== "back") return null;
    return [
      "↩️ บิลรับของถูกตีกลับ",
      `บิลของ ${by}: ${clean(bill.reason, 120) || "ให้ตรวจสอบอีกครั้ง"}`,
      ...lines,
      "",
      "แก้แล้วส่งใหม่ได้ที่แอป › 📷 ถ่ายบิลรับของ",
    ].join("\n");
  }
  if (type === "bill_ok") {
    if (bill.status !== "ok") return null;
    return [
      "✅ อนุมัติบิลรับของแล้ว",
      `บิลของ ${by} · รับเข้าสต็อก ${n} รายการ`,
      ...lines,
    ].join("\n");
  }
  return null;
}

/**
 * แจ้งเตือน "ฟาร์มหมด" (entry #336) — แอปส่งแค่ itemId หลังเบิกจนยอดฟาร์มเหลือ 0
 * อ่านยอดจริงจาก tawan_app แล้วเช็คว่ายังหมดอยู่จริง (มีคนรับเข้าไปแล้ว = ไม่ต้องส่ง)
 * ⚠️ ห้ามใส่ราคา — กลุ่มมี staff
 * @param {object} data ข้อมูลแอปทั้งก้อน (D)
 * @param {string} itemId สินค้าที่หมด
 * @return {string|null} ข้อความ หรือ null ถ้าไม่ต้องส่ง
 */
function stockEmptyText(data, itemId) {
  const items = Array.isArray(data && data.inventoryItems) ? data.inventoryItems : [];
  const it = items.find((i) => i && i.id === itemId);
  // เหลือต่ำกว่า 1 = หมด (entry #338) — แอปโชว์ยอดปัดลง เศษถุงที่เปิดอยู่จอโชว์ 0
  if (!it || (Number(it.qty) || 0) >= 1) return null;
  const unit = clean(it.unit, 12);
  const shop = Math.floor((Number(it.shopQty) || 0) + 1e-6);   // ปัดลงเหมือนในแอป (#338)
  const cos = Array.isArray(data.shopCompanies) ? data.shopCompanies : [];
  const co = cos.find((c) => c && c.id === it.companyId);
  const last = (Array.isArray(data.inventoryLog) ? data.inventoryLog : [])
      .filter((l) => l && l.itemId === itemId && (l.type === "out" || l.type === "shared"))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) ||
        String(b.id || "").localeCompare(String(a.id || "")))[0];
  let where = "";
  if (last) {
    const ponds = Array.isArray(data.ponds) ? data.ponds : [];
    const p = last.pondId ? ponds.find((x) => x && x.id === last.pondId) : null;
    const dest = p ? `บ่อ ${clean(p.name, 20)}` : (last.type === "shared" ? "อุปกรณ์นอก" : "");
    where = [clean(last.by, 30), dest].filter(Boolean).join(" · ");
  }
  const lines = [`🔴 ฟาร์มหมด: ${clean(it.name, 50)}`];
  if (where) lines.push(`เบิกล่าสุด: ${where}`);
  if (shop > 0) {
    lines.push(`🏪 บุญชูมี ${shop} ${unit}`.trim());
    lines.push("👉 เอาเข้าฟาร์ม แล้วบันทึก \"บุญชูเข้าฟาร์ม\"");
  } else {
    lines.push(`🏪 บุญชูก็หมด → ต้องสั่ง${co ? " " + clean(co.name, 40) : ""}`);
  }
  return lines.join("\n");
}

module.exports = {stockEmptyText, billEventText, clean, itemLines, APP_URL, MAX_ITEM_LINES};
