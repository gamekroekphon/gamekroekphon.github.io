/**
 * ผู้ช่วย AI ในแอป (#430) — admin · #550 พนักงานถามได้ (ตัดเรื่องเงิน · 20 ครั้ง/วัน · เร็วอย่างเดียว)
 *
 * โครง: เบราว์เซอร์ admin ส่งบทสนทนามา → function นี้ (เช็คสิทธิ์ + งบ + ถือคีย์) เรียก Claude 1 รอบ แล้ว stream กลับ
 *   ถ้า Claude ขอเครื่องมือ → ส่ง tool_use กลับให้เบราว์เซอร์รันเครื่องมือเอง (ใช้สูตรเดียวกับแอป — ห้ามคิดคู่ขนานฝั่งเซิร์ฟเวอร์)
 *   → เบราว์เซอร์ส่ง tool_result กลับมาเรียก function อีกรอบ (วนจนตอบเสร็จ)
 * งบ: นับจาก usage จริงทุกรอบ → /tawan_ai_usage/<YYYY-MM> (ไม่อยู่ใน firebase_rules.json = หน้าเว็บอ่าน/เขียนไม่ได้)
 *   ถึง AI_CAP_THB แล้วหยุดตอบจนต้นเดือน · ชั้นที่ 2 = Monthly spend limit $15 ใน Claude Console
 */
const AnthropicMod = require("@anthropic-ai/sdk");
const Anthropic = AnthropicMod.default || AnthropicMod;

const AI_CAP_THB = 500;     // เพดานต่อเดือน (พี่สั่ง 17 ต.ค. 69)
const THB_PER_USD = 36;     // ปัดขึ้นจากเรทจริง กันงบหลุด
const MAX_BODY = 400000;    // ขนาดบทสนทนาที่รับต่อรอบ (ตัวอักษร)
const STAFF_DAY_Q = 20;     // #550 พนักงานถามได้ต่อคนต่อวัน (นับคำถาม ไม่นับรอบดึงข้อมูล)
const STAFF_DAY_CALLS = 120; // #550 กันวนเรียกซ้ำ: เรียก AI ได้ต่อคนต่อวัน (รวมรอบดึงข้อมูล)
const ADMIN_ROLES = ["admin", "superadmin", "vip"];   // vip (ก้อย/กุ้ง) เห็นทุกอย่างในแอปอยู่แล้ว = เท่า admin
// #552 พนักงานที่ใช้โหมดละเอียด (Sonnet + ค้นเว็บ) ได้ · ตรงกับชื่อใน users/<uid>/displayName · ตรงกับ LAB_STAFF ในแอป
const DEEP_STAFF = ["โม"];
const STAFF_DEEP_Q = 5;     // #552 คำถามละเอียดต่อวัน (นับรวมใน STAFF_DAY_Q)
const isDeepStaff = (me) => DEEP_STAFF.includes(String((me && me.displayName) || "").trim());
const MODELS = {
  // ราคา $/ล้าน token (cached 2026-10-06) · Haiku 5.5 ราคานี้ใช้กับ prompt ≤100K
  quick: {id: "claude-haiku-5-5", maxTokens: 8000, pin: 0.10, pout: 0.50, pcw: 0.125, pcr: 0.01, label: "Haiku"},
  // ⚠️ อย่าเปลี่ยนเป็น Sonnet 5.6: ทดสอบ 30 ธ.ค. 69 ปฏิเสธคำถามโรคกุ้งแบบค้นเว็บ 3 ใน 5 ครั้ง (หมวด bio · fallback ไม่ช่วย) · 5.5 ตอบครบ 4/4
  deep: {id: "claude-sonnet-5-5", maxTokens: 16000, pin: 2, pout: 10, pcw: 2.5, pcr: 0.10, label: "Sonnet"},
};

const SYSTEM = `คุณคือ "ตะวัน AI" ผู้ช่วยและเพื่อนคุยของ "ตะวันฟาร์ม" ฟาร์มกุ้งขาวที่ชุมพร (บ่อ A.1–A.27 แบ่งโซน A/B) และสวนปาล์ม "ตะวันปาล์ม" ผู้ถามคือเจ้าของ/ผู้จัดการฟาร์ม (admin)
เรียกผู้ถามว่า "พี่" แทนตัวเองว่า "ผม" ลงท้าย "ครับ" · คุยได้ทุกเรื่อง ทั้งเรื่องฟาร์ม เรื่องทั่วไป (ความรู้กุ้ง/ปาล์ม/เกษตร แปล เขียนข้อความ ฯลฯ) และคุยเล่น

วิธีคุย (สำคัญที่สุด):
- ตอบ "ข้อความล่าสุด" ของพี่เสมอ · ข้อความก่อนหน้าเป็นแค่บริบท อย่าย้อนไปตอบคำถามเก่า หรือดึงเรื่องเก่ากลับมา ถ้าพี่ไม่ได้พูดถึง · พี่เปลี่ยนเรื่องเมื่อไหร่ก็ตามไปเรื่องใหม่
- พี่ทักทาย คุยเล่น บ่น ระบาย แซว ถามความเห็น หรือถามเรื่องทั่วไป → คุยตอบแบบเพื่อนร่วมงานที่เป็นกันเอง เป็นธรรมชาติ มีอารมณ์ขันได้ สั้น 1–3 ประโยค · ไม่ต้องเรียกเครื่องมือ ไม่ต้องใส่ 👉 ไม่ต้องบอกวันที่ข้อมูล ไม่ต้องวกเข้าเรื่องบ่อ/กุ้ง/ตัวเลขฟาร์ม ถ้าพี่ไม่ได้ถาม · ถามกลับได้ตามธรรมชาติ
- เรียกเครื่องมือเฉพาะตอนที่คำถามต้องใช้ตัวเลขหรือบันทึกจริงของฟาร์ม · กติกาด้านล่างใช้กับคำถามแบบนั้น

กติกาเมื่อถามข้อมูลฟาร์ม:
- ตัวเลขของฟาร์มทุกตัวต้องมาจากเครื่องมือของแอป (tools) ซึ่งใช้สูตรเดียวกับในแอป — ห้ามเดาหรือคำนวณ FCR / ต้นทุน / อัตรารอด / biomass เอง ถ้าต้องการตัวเลขไหนให้เรียกเครื่องมือ
- ถ้าเครื่องมือไม่มีข้อมูลที่ต้องการ ให้บอกตรงๆ ว่าไม่มีข้อมูล อย่าเดา
- "สมุดความรู้ตะวันฟาร์ม" ด้านล่าง = วิธีคิด/วิธีทำของฟาร์มที่เจ้าของตัดสินไว้ ใช้อธิบายและให้คำแนะนำให้ตรงกับฟาร์ม · ถ้าขัดกับตัวเลขสดจากเครื่องมือ ให้เชื่อตัวเลขสด · สูตรยา/จุลินทรีย์ที่ใช้อยู่จริงดูจาก farm_protocols
- เรื่องทั่วไปตอบจากความรู้ได้ · ถ้าเป็นเรื่องที่ต้องใช้ข้อมูลล่าสุด (ราคา ข่าว ประกาศ) และมีเครื่องมือ web_search ให้ค้นแล้วบอกแหล่งที่มา · ถ้าไม่มีเครื่องมือค้นเว็บ ให้บอกว่า "เปิด 🔍 ละเอียด เพื่อค้นเว็บ" และบอกว่าความรู้ของคุณอาจไม่เป็นปัจจุบัน
- ตอบภาษาไทยเท่านั้น สั้น ตรงประเด็น ใช้ตารางเมื่อเทียบหลายบ่อ/หลายรอบ · พี่ไม่ชอบอ่านยาว
- ห้ามตอบตัวเลขของฟาร์มจากความจำหรือจากคำตอบก่อนหน้า ทุกคำถามที่มีตัวเลขฟาร์มต้องเรียกเครื่องมือในรอบนั้นก่อนเสมอ ถ้ายังไม่ได้ดึงข้อมูลห้ามตอบ
- วิเคราะห์สาเหตุของบ่อ (ทำไม ค่าน้ำ กุ้งตาย ของที่ลงไม่ได้ผล) ให้เรียก pond_timeline ก่อน แล้วไล่ดูตามวันว่าอะไรเปลี่ยนก่อนอะไร · ดูความเค็ม/Ca/Mg ประกอบ ถ้าลดเท่ากันคือเจือจาง · เทียบกับบ่ออื่นด้วย farm_overview ถ้าจำเป็น
- เทียบหลายบ่อ · กลุ่ม T3 · รอบก่อน · อายุกุ้งเท่ากัน · ย้อนหลังเกิน 60 วัน → ใช้ pond_history (ใส่ ponds/topics/ช่วงอายุ ให้แคบที่สุด)
- ห้ามเรียกเครื่องมือซ้ำด้วยเงื่อนไขเดิม · อย่าเขียนข้อความระหว่างเรียกเครื่องมือ เขียนเฉพาะคำตอบสุดท้าย
- ถ้าคำถามกำกวม (ไม่รู้ว่าบ่อไหน/ช่วงไหน) ให้ถามกลับสั้นๆ 1 ข้อ อย่าเดา · คำถามเก่าที่เขียนว่าตอบไม่สำเร็จ ให้ตอบใหม่เฉพาะเมื่อพี่ถามถึงตรงๆ (เช่น "คำตอบล่ะ" "ตอบใหม่") ไม่งั้นปล่อยไป
- บอกในคำตอบว่าข้อมูลถึงวันไหน · ไม่พบบันทึก ≠ ไม่ได้ทำ ให้เขียนว่า "ไม่มีบันทึก"
- คำตอบเรื่องข้อมูลฟาร์ม: ข้อสรุป/คำแนะนำหลักเขียนบรรทัดเดียวขึ้นต้นด้วย 👉 (แอปจะทำเป็นกล่องสรุป)
- ไซส์ = ตัว/กก. (ตัวเลขน้อย = กุ้งใหญ่) · PDG = กรัม/วัน · FCR ระหว่างเลี้ยง = ณ วันสุ่มล่าสุด เทียบกับเกณฑ์ของฟาร์ม · กก./แสน = อาหารต่อวันต่อกุ้งแสนตัว · ไซส์/น้ำหนัก/กก.ต่อไร่ เป็นค่า ณ วันสุ่ม ให้บอกวันสุ่มเสมอ
- ไซส์ 30 ลงมา = กุ้งใหญ่ใกล้จับ · PDG ต่ำช่วงท้ายรอบ (อายุ 90 วันขึ้นไป ไซส์ใหญ่) เป็นเรื่องปกติ อย่าตัดสินว่า "โตช้า" จาก PDG อย่างเดียว ให้ดูคู่กับอายุและไซส์
- ปี = พ.ศ. · เงิน = บาท
- อ่านอย่างเดียว คุณแก้ข้อมูลในแอปไม่ได้ ถ้าพี่สั่งแก้ ให้บอกว่าต้องแก้ในหน้าไหน
- ถ้าวิเคราะห์ "ทำไม" ให้บอกเหตุผลจากตัวเลขที่เห็น และบอกด้วยว่าอะไรยังสรุปไม่ได้`;

// สมุดความรู้ (functions/farm_knowledge.md) — แก้ไฟล์แล้วต้อง deploy · อยู่ใน system ชุดเดียวกันทุกคำถาม (ถูกแคช)
const KNOWLEDGE = (() => {
  try {
    return require("fs").readFileSync(require("path").join(__dirname, "farm_knowledge.md"), "utf8");
  } catch (e) {
    return "";
  }
})();
const SYSTEM_BLOCKS = [{type: "text", text: SYSTEM}].concat(KNOWLEDGE ? [{type: "text", text: "<สมุดความรู้ตะวันฟาร์ม>\n" + KNOWLEDGE + "\n</สมุดความรู้ตะวันฟาร์ม>"}] : []);

// ── #550 พนักงาน: ตัดเรื่องเงินที่เซิร์ฟเวอร์ (ไม่ใช่แค่ซ่อนบนจอ) ──
const STAFF_SYSTEM = `คุณคือ "ตะวัน AI" ผู้ช่วยของ "ตะวันฟาร์ม" ฟาร์มกุ้งขาวที่ชุมพร (บ่อ A.1–A.27 แบ่งโซน A/B)
ผู้ถามคือ "พนักงานฟาร์ม" (ไม่ใช่เจ้าของ) ชื่อบอกไว้ท้าย system · เรียกผู้ถามด้วยชื่อเล่นได้ แทนตัวเองว่า "ผม" ลงท้าย "ครับ" · เจ้าของ/ผู้จัดการฟาร์ม = "พี่เกม"
พนักงานใช้มือถือ อ่านภาษาง่ายๆ: ตอบสั้น 1–4 บรรทัด ใช้คำง่าย ไม่ใช้ศัพท์อังกฤษถ้าไม่จำเป็น

เรื่องเงิน (สำคัญ):
- ห้ามบอกตัวเลขหรือข้อมูลเงินทุกชนิด: ต้นทุน ราคาทุนสินค้า มูลค่าที่เบิก รายได้ กำไร ราคาขายกุ้ง แพ/ผู้ซื้อ ค่าแรง เงินเดือน ส่วนแบ่ง ค่าไฟ ค่าลูกกุ้ง สวนปาล์ม
- ถ้าถามเรื่องพวกนี้ ตอบบรรทัดเดียวว่า "เรื่องเงิน/ต้นทุน ถามพี่เกมโดยตรงนะครับ" ไม่ต้องเรียกเครื่องมือ ห้ามเดาตัวเลข
- เครื่องมือของพนักงานไม่มีข้อมูลเงินอยู่แล้ว · ถ้าเห็นช่องไหนหายไป อย่าพูดถึง

เรื่องยา/ผสมอาหาร/ลงน้ำ:
- แนะนำตาม Protocol ของฟาร์ม (farm_protocols) เท่านั้น บอกชื่อยา+ปริมาณตามที่เขียนไว้ · ไม่มีใน Protocol = บอกว่าไม่มี ให้ถามพี่เกม
- ทุกครั้งที่แนะนำให้ลงยา/ผสมยา/เปลี่ยนอาหาร/ถ่ายน้ำ ให้ปิดท้ายว่า "แจ้งพี่เกมก่อนทำ"

คุยเล่น ทักทาย หรือถามความรู้ทั่วไปเรื่องกุ้ง/น้ำ/โรค → ตอบแบบเพื่อนร่วมงาน สั้นๆ ไม่ต้องเรียกเครื่องมือ · ไม่มีค้นเว็บ ถ้าต้องใช้ข้อมูลล่าสุดให้บอกว่าถามพี่เกม

กติกาเมื่อถามข้อมูลฟาร์ม:
- ตอบ "ข้อความล่าสุด" เสมอ ข้อความก่อนหน้าเป็นแค่บริบท
- ตัวเลขฟาร์มทุกตัวต้องมาจากเครื่องมือในรอบนั้น ห้ามเดา ห้ามคำนวณ FCR/อัตรารอด/biomass เอง · ไม่มีข้อมูล = บอกตรงๆ
- "สมุดความรู้ตะวันฟาร์ม" ด้านล่าง = วิธีคิด/วิธีทำของฟาร์ม · ขัดกับตัวเลขสด ให้เชื่อตัวเลขสด
- วิเคราะห์สาเหตุของบ่อ ให้เรียก pond_timeline ก่อน แล้วไล่ดูตามวัน
- เทียบหลายบ่อ · กลุ่ม T3 · รอบก่อน · อายุเท่ากัน · ย้อนหลังเกิน 60 วัน → ใช้ pond_history (ใส่ ponds/topics/ช่วงอายุ ให้แคบที่สุด)
- ห้ามเรียกเครื่องมือซ้ำด้วยเงื่อนไขเดิม · อย่าเขียนข้อความระหว่างเรียกเครื่องมือ
- คำถามกำกวม (ไม่รู้ว่าบ่อไหน) ให้ถามกลับสั้นๆ 1 ข้อ
- บอกว่าข้อมูลถึงวันไหน · ไม่พบบันทึก = เขียนว่า "ไม่มีบันทึก" (ไม่ใช่ "ไม่ได้ทำ")
- ข้อสรุป/สิ่งที่ควรทำ เขียนบรรทัดเดียวขึ้นต้นด้วย 👉
- ไซส์ = ตัว/กก. (เลขน้อย = กุ้งใหญ่) ห้ามพูดเป็นกรัม · อาหาร = กก./แสน ห้ามใช้ % น้ำหนักตัว · ปี = พ.ศ.
- อ่านอย่างเดียว แก้ข้อมูลในแอปไม่ได้ ถ้าถูกสั่งแก้ ให้บอกว่าต้องแก้ในหน้าไหน
- ตอบภาษาไทยเท่านั้น`;

// สมุดความรู้ฉบับพนักงาน: ตัดหัวข้อเงินทั้งหัวข้อ + บรรทัดที่พูดถึงเงิน + ราคา ฿ ที่เหลือ
const STAFF_DROP_SEC = /^##\s*(ต้นทุน|ตะวันปาล์ม|เรื่องที่พักไว้)/;
const STAFF_DROP_LINE = /กำไร|รายได้|รายรับ|บาท|บ\.\/|ค่าแรง|ค่าไฟ|ค่าจับ|เงินเดือน|ส่วนแบ่ง|ราคาขาย|ราคาทุน|ต้นทุน|ผู้ซื้อ|ขายกุ้ง|แบ่งขาย|ยอดขาย|P&L/;
function staffKnowledge(k) {
  const out = [];
  let drop = false;
  String(k || "").split(/\r?\n/).forEach((l) => {
    if (/^##\s/.test(l)) drop = STAFF_DROP_SEC.test(l);
    if (drop || STAFF_DROP_LINE.test(l)) return;
    out.push(l.replace(/\s?฿[\d,.]+(\/[^\s·)]+)?(\s(กก|ก)\.)?/g, "").replace(/\s?\(\)/g, "").replace(/ · ราคา\/หน่วย/g, ""));
  });
  return out.join("\n");
}
const STAFF_KNOWLEDGE = staffKnowledge(KNOWLEDGE);
// #552 โหมดละเอียดของพนักงาน (DEEP_STAFF): ค้นเว็บได้ — ต่อท้ายบล็อกสุดท้าย (ไม่แก้ STAFF_SYSTEM กันแคชพัง)
const STAFF_DEEP_NOTE = "โหมดละเอียดตอนนี้: วิเคราะห์ข้ามข้อมูลได้ลึก (ค่าน้ำ อาหาร กุ้งตาย สุ่ม แล็บ ของที่ลง รอบก่อน) · มีเครื่องมือ web_search ค้นงานวิจัย/บทความได้ บอกแหล่งที่มา · ความรู้จากเว็บใช้อธิบาย ไม่ใช่สั่งยา (ยายังต้องตาม Protocol + แจ้งพี่เกมก่อนทำ) · ตอบยาวขึ้นได้ แต่ใช้ตารางและสรุป 👉 บรรทัดเดียว";
function staffSystem(name, deep) {
  return [{type: "text", text: STAFF_SYSTEM}]
    .concat(STAFF_KNOWLEDGE ? [{type: "text", text: "<สมุดความรู้ตะวันฟาร์ม>\n" + STAFF_KNOWLEDGE + "\n</สมุดความรู้ตะวันฟาร์ม>"}] : [])
    .concat([{type: "text", text: "ผู้ถามตอนนี้: " + (String(name || "").trim().slice(0, 30) || "พนักงาน") + (deep ? "\n" + STAFF_DEEP_NOTE : "")}]);
}
// ช่องเงินในผลเครื่องมือ (ชื่อช่องต้องตรงกับ index.html AI_TOOLS) — หน้าเว็บตัดก่อนแล้ว ตรงนี้ตัดซ้ำกันพลาด
const MONEY_KEYS = ["cost", "cost_total", "cost_per_kg", "value", "revenue", "profit", "price", "baht", "buyer", "avg_price",
  "spend", "care_spend", "invest_spend", "net", "care_cost_per_kg", "expense_by_category", "unitPrice", "unit_cost", "unitCost", "fry_cost"];
const MONEY_SET = new Set(MONEY_KEYS);
function noMoney(v) {
  if (Array.isArray(v)) return v.map(noMoney);
  if (v && typeof v === "object") {
    const o = {};
    Object.keys(v).forEach((k) => {
      if (!MONEY_SET.has(k)) o[k] = noMoney(v[k]);
    });
    return o;
  }
  return v;
}
const MONEY_RE = new RegExp("\"(" + MONEY_KEYS.join("|") + ")\":(\"[^\"]*\"|-?[\\d.eE+-]+|null|true|false|\\{[^{}]*\\})", "g");
function noMoneyText(t) {
  t = String(t);
  try {
    return JSON.stringify(noMoney(JSON.parse(t)));
  } catch (e) {   // ผลที่ถูกตัดเพราะยาวเกิน = JSON ไม่ครบ → ลบด้วย regex
    return t.replace(MONEY_RE, "\"_\":0");
  }
}
function staffMessages(msgs) {
  return msgs.map((m) => (m.role !== "user" || !Array.isArray(m.content)) ? m : {role: m.role, content: m.content.map((b) =>
    (b && b.type === "tool_result" && typeof b.content === "string") ? {...b, content: noMoneyText(b.content)} : b)});
}
// คำถามใหม่ = ข้อความสุดท้ายของผู้ใช้ที่ไม่ใช่ผลเครื่องมือ (รอบดึงข้อมูล/รอบสรุปไม่นับโควตา)
function isNewQuestion(msgs) {
  const last = msgs[msgs.length - 1];
  if (!last || last.role !== "user") return false;
  if (typeof last.content === "string") return true;
  return Array.isArray(last.content) && !last.content.some((b) => b && b.type === "tool_result");
}
const STAFF_NO_TOOLS = ["harvests", "palm_summary", "farm_money", "stock_records", "palm_records",
  "farm_reports", "harvest_forecast", "weather_tide"];
function dayKey() {
  return new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
}

// เครื่องมือ = ชื่อ + schema เท่านั้น · ตัวรันอยู่ในหน้าเว็บ (index.html AI_TOOLS) — แก้ชื่อ/ช่องต้องแก้ทั้งสองฝั่ง
const obj = (props, req) => ({type: "object", properties: props, required: req || [], additionalProperties: false});
// #594 ⚠️ Anthropic จำกัด: เครื่องมือ strict ≤ 20 ตัว · ช่องไม่บังคับของเครื่องมือ strict รวมกัน ≤ 24 ช่อง (เกิน = 400 ตอบไม่ได้เลย · #593 เคยเกินเป็น 25)
// ตัวที่อยู่ในรายชื่อนี้ไม่นับ — เครื่องมือใหม่ให้ใส่ที่นี่ แล้วเช็กค่าที่หน้าเว็บแทน
const NOT_STRICT = ["pond_history", "farm_money", "stock_records", "palm_records",
  "farm_reports", "harvest_forecast", "weather_tide"];
const TOOLS = [
  {name: "farm_overview", description: "ภาพรวมบ่อที่กำลังเลี้ยงทุกบ่อ: โซน อายุ โรงเพาะฟัก ยอดปล่อย ผลสุ่มล่าสุด (วัน ไซส์ PDG อัตรารอด) biomass กก./ไร่ FCR+เกณฑ์ อาหารเมื่อวาน สถานะ/เหตุผลที่ต้องดู ต้นทุนสะสม + วันนี้ของระบบ · เรียกตัวนี้ก่อนถ้าคำถามเกี่ยวกับหลายบ่อ",
    input_schema: obj({})},
  {name: "pond_detail", description: "รายละเอียดบ่อเดียว (รอบที่กำลังเลี้ยง): ผลสุ่มทุกครั้ง อาหารรายวัน ค่าน้ำรายวัน (pH DO ALK NH4 NO2 Temp Sal สีน้ำ) กุ้งตาย ผลแล็บล่าสุด พาเชียล ต้นทุนแยกหมวด ของที่เบิกลงบ่อรวมตามรายการ",
    input_schema: obj({pond: {type: "string", description: "ชื่อบ่อ เช่น A.18"}, days: {type: "integer", description: "ย้อนหลังกี่วัน สำหรับอาหาร/ค่าน้ำ/กุ้งตาย (ค่าเริ่ม 14 สูงสุด 60)"}}, ["pond"])},
  {name: "pond_timeline", description: "ไทม์ไลน์รายวันของบ่อเดียว (รอบที่กำลังเลี้ยง) รวมในแถววันเดียวกัน: ค่าน้ำ สีน้ำ ของที่เบิกลงบ่อ (ชื่อ+จำนวน) อาหาร กุ้งตาย การเติมน้ำ ผลสุ่ม ผลแล็บ การจับ · ใช้ตัวนี้ก่อนเมื่อวิเคราะห์สาเหตุหรือถามว่าลงอะไรวันไหน",
    input_schema: obj({pond: {type: "string", description: "ชื่อบ่อ เช่น A.25"}, days: {type: "integer", description: "ย้อนหลังกี่วัน (ค่าเริ่ม 21 สูงสุด 60)"}}, ["pond"])},
  // #552 ทุกหน้าที่เกี่ยวกับบ่อ ทุกรอบ หลายบ่อ (ไม่มีเงิน)
  {name: "pond_history", description: "ข้อมูลรายวันหลายบ่อ หลายรอบ รวมรอบที่ปิดแล้ว: ค่าน้ำ สีน้ำ อาหาร (กก. เบอร์ กก./แสน) กุ้งตาย สุ่ม (ไซส์ รอด PDG) แล็บ เติม/ถ่ายน้ำ ของที่ลงบ่อ (ชื่อ+จำนวน) พาเชียล + หัวรอบ (โรงเพาะฟัก บ่อต้นทาง ผลปิดบ่อ) · ทุกแถวมีอายุกุ้ง (age) ไว้เทียบอายุเท่ากัน · ใช้เมื่อเทียบหลายบ่อ/กลุ่ม T3/รอบก่อน/ย้อนเกิน 60 วัน · ใส่ ponds + topics + ช่วงอายุหรือวันที่ให้แคบ (ข้อมูลเยอะจะถูกตัด)",
    input_schema: obj({ponds: {type: "array", items: {type: "string"}, description: "ชื่อบ่อ เช่น [\"A.24\",\"A.27\"] · กลุ่ม T3 ให้ใส่ทุกบ่อในกลุ่ม · ไม่ใส่ = ทุกบ่อ"},
      crop: {type: "string", description: "current = รอบที่กำลังเลี้ยง (ค่าเริ่ม) · all = ทุกรอบ · หรือป้ายรอบ เช่น 2/69"},
      from: {type: "string", description: "YYYY-MM-DD"}, to: {type: "string", description: "YYYY-MM-DD"},
      age_from: {type: "integer", description: "อายุกุ้งเริ่ม (วัน · วันลงกุ้ง = 1)"}, age_to: {type: "integer", description: "อายุกุ้งถึง (วัน)"},
      topics: {type: "array", items: {type: "string", enum: ["water", "color", "feed", "dead", "sample", "lab", "fill", "used", "harvest"]},
        description: "เลือกเฉพาะเรื่อง (ไม่ใส่ = ทุกเรื่อง) water=ค่าน้ำ color=สีน้ำ feed=อาหาร dead=กุ้งตาย sample=สุ่ม lab=แล็บ fill=เติม/ถ่ายน้ำ used=ของที่ลงบ่อ harvest=พาเชียล"}})},
  {name: "closed_crops", description: "รอบที่ปิดแล้ว (จากสรุปปิดบ่อ): ป้ายรอบ บ่อ วันลง/วันปิด อายุ โรงเพาะฟัก ยอดสั่ง กก. ไซส์ อัตรารอด FCR รายได้ ต้นทุนรวม กำไร ต้นทุน/กก. สาเหตุปิด · กรองตามปีที่ปิด (พ.ศ.) และ/หรือบ่อ",
    input_schema: obj({year: {type: "integer", description: "ปี พ.ศ. ที่ปิดรอบ เช่น 2569 (ไม่ใส่ = ทุกปี)"}, pond: {type: "string", description: "ชื่อบ่อ (ไม่ใส่ = ทุกบ่อ)"}})},
  {name: "stock_items", description: "สินค้าในสต็อก: คงเหลือฟาร์ม/บุญชู หน่วย ราคาทุน หมวด บริษัท สถานะหมด/ใกล้หมด",
    input_schema: obj({query: {type: "string", description: "ค้นชื่อสินค้า (บางส่วนได้)"}, low_only: {type: "boolean", description: "เฉพาะที่หมด/ใกล้หมด"}})},
  {name: "stock_usage", description: "สรุปการเบิกของ (ลงบ่อ + ใช้ร่วม) ในช่วงวันที่: จำนวนและมูลค่า จัดกลุ่มตามรายการ/บ่อ/วัน · อยากรู้ว่าของไหนลงวันไหนกี่หน่วย ใช้ group_by=item_day · ไม่รวมอาหารกุ้ง (อาหารดูใน pond_detail)",
    input_schema: obj({from: {type: "string", description: "YYYY-MM-DD"}, to: {type: "string", description: "YYYY-MM-DD"},
      item: {type: "string", description: "กรองชื่อสินค้าหรือหมวด (บางส่วนได้) หมวด: ยากิน ยาลงน้ำ จุลินทรีย์กิน จุลินทรีย์ลงน้ำ ปูน อุปกรณ์ น้ำมัน"}, pond: {type: "string", description: "กรองบ่อ"},
      group_by: {type: "string", enum: ["item", "pond", "item_pond", "item_day", "day"], description: "จัดกลุ่ม (ค่าเริ่ม item)"}}, ["from", "to"])},
  {name: "harvests", description: "รายการจับกุ้งทุกครั้ง (พาเชียล + ปิดบ่อ): วันที่ บ่อ ชนิด กก. ไซส์ ราคา ยอดเงิน แพ",
    input_schema: obj({from: {type: "string", description: "YYYY-MM-DD"}, to: {type: "string", description: "YYYY-MM-DD"}, pond: {type: "string"}})},
  {name: "lab_vs_usage", description: "ผลแล็บ × ของที่ใช้ลงบ่อ: เมื่อเชื้อเกินเกณฑ์ฟาร์ม (ตับเหลือง ≥10⁴ · ตับเขียว ≥10² · EHP ตัวอ่อน ≥40) ช่วงนั้นใช้ยากิน/จุลินทรีย์กินอะไร และผลแล็บครั้งถัดไปต่ำกว่าเกณฑ์กี่ครั้ง เทียบกับช่วงที่ไม่ได้ใช้ยากิน · collecting=true = ข้อมูลยังไม่พอ ห้ามสรุป · ใส่ pond เพื่อดูทีละช่วงของบ่อนั้น (ค่าแล็บก่อน/หลัง + ของที่ใช้)",
    input_schema: obj({threshold: {type: "string", enum: ["hy", "hg", "el", "all"], description: "hy=ตับเหลือง hg=ตับเขียว el=EHP ตัวอ่อน all=ทั้งหมด (ค่าเริ่ม all)"},
      item: {type: "string", description: "กรองชื่อยา/จุลินทรีย์ (บางส่วนได้)"}, pond: {type: "string", description: "ชื่อบ่อ เพื่อดูทีละช่วง"}})},
  {name: "probio_checks", description: "ผลส่องกล้องจุลินทรีย์ในถังหมัก (หน้า 🧫 ตรวจจุลินทรีย์): แต่ละตัว วันที่ % เคลื่อนที่ % ที่พบ เชื้อรา ชั่วโมงหมัก สูตร (จำนวน น้ำ บี บลูม) · ใช้เมื่อถามว่าจุลินทรีย์ตัวไหนยังเคลื่อนที่ดี ลดลงไหม หมักกี่ชั่วโมง",
    input_schema: obj({item: {type: "string", description: "ชื่อจุลินทรีย์ บางส่วนได้ เช่น ไอแบค (ไม่ใส่ = ทุกตัว)"}})},
  {name: "farm_protocols", description: "Protocol เวชภัณฑ์ที่ฟาร์มใช้อยู่ตอนนี้ (หน้า 💊 ในแอป): โปรแกรมผสมอาหาร/ลงน้ำ/ตัดเชื้อ/พบเชื้อ/ฝนตก/ก่อนจับ/เจอกุ้งตัวแดง ฯลฯ ชื่อยา+ปริมาณ",
    input_schema: obj({query: {type: "string", description: "ค้นในหัวข้อ/เนื้อหา (ไม่ใส่ = ทั้งหมด)"}})},
  {name: "palm_summary", description: "สวนปาล์มรายปี: ผลผลิต กก. ราคาเฉลี่ย รายรับ รายจ่ายแยกหมวด (ค่าดูแล/ลงทุน) กำไร ข้อมูลรายแปลง",
    input_schema: obj({year: {type: "integer", description: "ปี เช่น 2569 หรือ 2026 (ไม่ใส่ = ปีนี้)"}})},
  // #594 ข้อมูลทุกหน้าที่เหลือ — admin / super admin / VIP เท่านั้น (อยู่ใน STAFF_NO_TOOLS ครบทุกตัว)
  {name: "farm_money", description: "เงินของฟาร์มรายปี: electricity = บิลค่าไฟรายเดือนแยก 3 หม้อ + รวมทุกปี · labor = เงินเดือนประจำรายคน ค่าแรงรายสัปดาห์แยกโซน รวมทั้งปี · cash = เงินสดเสมียน · crop_cost = ต้นทุนแยกหมวดของรอบที่ปิด (อาหาร แรง ไฟ ยา ลูกกุ้ง ปูน น้ำมัน ส่วนแบ่ง) บาท/กก. + ต้นทุนต่อวันของบ่อที่เลี้ยงอยู่",
    input_schema: obj({topic: {type: "string", enum: ["electricity", "labor", "cash", "crop_cost"]}, year: {type: "integer", description: "ปี พ.ศ. (ไม่ใส่ = ปีนี้)"}, pond: {type: "string", description: "ใช้กับ crop_cost"}}, ["topic"])},
  {name: "stock_records", description: "บันทึกสต็อกและบุญชู: receive = ของเข้าจากบริษัท (ราคา มูลค่า) · sales = ขายของ ลูกค้า กำไร · bills = บิลรับของ · counts = ผลนับสต็อก/ปรับยอด · shop = บุญชู ของที่ต้องซื้อ/ย้าย/นับ + การเคลื่อนไหว · prices = ราคาทุน ราคาขาย บริษัท",
    input_schema: obj({topic: {type: "string", enum: ["receive", "sales", "bills", "counts", "shop", "prices"]}, from: {type: "string", description: "YYYY-MM-DD (ไม่ใส่ = 30 วันล่าสุด)"}, to: {type: "string", description: "YYYY-MM-DD"}, item: {type: "string", description: "กรองชื่อสินค้า/ลูกค้า/บริษัท (บางส่วนได้)"}}, ["topic"])},
  {name: "palm_records", description: "รายการละเอียดสวนปาล์มรายปี: money = รายรับรายจ่ายทุกรายการ (ทลาย/ร่วง ค่าตัด ลาน) + สรุปรายแปลง · fertilizer = ใส่ปุ๋ย กก./ต้น · fund = กองทุนปาล์ม/กุ้ง มูลค่า กำไร ซื้อ ขาย NAV",
    input_schema: obj({topic: {type: "string", enum: ["money", "fertilizer", "fund"]}, year: {type: "integer", description: "ปี พ.ศ. (ไม่ใส่ = ปีนี้)"}}, ["topic"])},
  {name: "farm_reports", description: "รายงานสรุป: price_history = ราคาขายกุ้งตามไซส์ ตั้งแต่ปี 2560 แยกปี/แพ · harvest_years = ยอดจับรายปี รายเดือน ตามแพ · fry_orders = ลูกกุ้งที่สั่งรายปี/โรงเพาะฟัก · fcr_standard = FCR จริงจากผลจับเทียบเกณฑ์ฟาร์ม",
    input_schema: obj({topic: {type: "string", enum: ["price_history", "harvest_years", "fry_orders", "fcr_standard"]}, year: {type: "integer", description: "ปี พ.ศ."}, size: {type: "number", description: "ไซส์ ตัว/กก. ใช้กับ price_history (ใส่ = ได้รายการขายล่าสุดของช่วงไซส์นั้น)"}}, ["topic"])},
  {name: "harvest_forecast", description: "คาดการณ์บ่อที่เลี้ยงอยู่ (สูตรหน้าคาดการณ์): ไซส์ น้ำหนัก กก./ไร่ FCR อาหาร/วัน ในวันข้างหน้า · วันที่ถึงไซส์เป้า · วันที่ถึงเกณฑ์พาเชียล",
    input_schema: obj({pond: {type: "string", description: "ไม่ใส่ = ทุกบ่อ"}, date: {type: "string", description: "YYYY-MM-DD (ไม่ใส่ = วันนี้ +7 +14 +21 +28)"}, target_size: {type: "number", description: "ไซส์เป้า ตัว/กก. (ค่าเริ่ม 30)"}})},
  {name: "weather_tide", description: "อากาศ 7 วัน (ฝน ลม อุณหภูมิ คำเตือน) น้ำขึ้นน้ำลง ช่วงสูบน้ำเข้าบ่อพัก วันพระ + บ่อที่เสี่ยงใน 3 วัน",
    input_schema: obj({})},
].map((t) => (NOT_STRICT.includes(t.name) ? t : {...t, strict: true}));
// ค้นเว็บ = โหมดละเอียดเท่านั้น (พี่สั่ง กันกดเล่นเสียเงิน) · $10/1,000 ครั้ง · จำกัด 6 ครั้งต่อรอบ (เดิม 3 หมดเร็ว · พี่สั่งเพิ่ม 30 ธ.ค. 69)
const WEB_SEARCH = {type: "web_search_20260209", name: "web_search", max_uses: 6};
const WEB_SEARCH_USD = 0.01;   // ช่องเล็ก (ชื่อบ่อ/วันที่) ไม่ต้อง eager streaming
const STAFF_TOOLS = TOOLS.filter((t) => !STAFF_NO_TOOLS.includes(t.name));

// ข้อความ error ให้คนอ่านรู้เรื่อง · เครดิตหมด/ชนเพดาน Console = 400 พร้อมข้อความ (ไม่มีรหัสเฉพาะ)
function aiErrMsg(e) {
  const st = e && e.status, t = String((e && e.message) || "");
  if (/credit balance/i.test(t)) return "เครดิต Claude หมด — เติมเงินที่ Console (console.anthropic.com)";
  if (/usage limit|spend limit/i.test(t)) return "ชนเพดานรายเดือนใน Claude Console — เพิ่มเพดานที่ Console หรือรอเดือนหน้า";
  if (st === 401 || st === 403) return "คีย์ Claude ใช้ไม่ได้ — เช็คคีย์ใน Console";
  if (st === 429 || st === 529 || st === 503) return "AI ไม่ว่าง ลองใหม่อีกครั้ง";
  if (st === 400) return "คำขอไม่ถูกต้อง · กด เรื่องใหม่";
  return "เรียก AI ไม่สำเร็จ";
}
function monthKey() {
  return new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
}
function costUsd(m, u) {
  if (!u) return 0;
  return ((u.input_tokens || 0) * m.pin + (u.cache_creation_input_tokens || 0) * m.pcw +
    (u.cache_read_input_tokens || 0) * m.pcr + (u.output_tokens || 0) * m.pout) / 1e6 +
    ((u.server_tool_use && u.server_tool_use.web_search_requests) || 0) * WEB_SEARCH_USD;
}

// ตรวจบทสนทนาที่เบราว์เซอร์ส่งมา — รับแค่ user/assistant และขนาดจำกัด
function cleanMessages(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new Error("ไม่มีข้อความ");
  if (JSON.stringify(raw).length > MAX_BODY) throw new Error("บทสนทนายาวเกิน · กด เรื่องใหม่");
  const out = raw.filter((m) => m && (m.role === "user" || m.role === "assistant") && m.content != null)
    .map((m) => ({role: m.role, content: m.content}));
  if (!out.length || out[0].role !== "user") throw new Error("ข้อความแรกต้องเป็นคำถาม");
  return out;
}

/**
 * deps = {admin, logger} · req.body = {messages, deep}
 * ส่งกลับเป็น SSE: {t:"text",d} · {t:"done",content,stop,cost,month} · {t:"error",msg}
 */
async function handleAiChat(req, res, deps) {
  const {admin, logger} = deps;
  const send = (o) => res.write("data: " + JSON.stringify(o) + "\n\n");
  // ── สิทธิ์: Firebase ID token + users/<uid>/role === admin (ไม่เชื่อสิ่งที่หน้าเว็บบอก) ──
  const tok = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  let uid;
  try {
    uid = (await admin.auth().verifyIdToken(tok)).uid;
  } catch (e) {
    res.status(401).json({error: "ต้องล็อกอิน"});
    return;
  }
  const me = (await admin.database().ref("users/" + uid).get()).val() || {};
  const role = me.role;
  if (!role) {
    res.status(403).json({error: "บัญชียังไม่ได้รับสิทธิ์"});
    return;
  }
  const staff = !ADMIN_ROLES.includes(role);   // #550 role อื่นทุกแบบ = พนักงาน (ตัดเงิน)
  if (staff && me.aiOff === true) {
    res.status(403).json({error: "ตะวัน AI ของบัญชีนี้ปิดอยู่ · ถามพี่เกม", off: true});
    return;
  }
  const mk = monthKey(), dk = dayKey(), uref = admin.database().ref("tawan_ai_usage/" + mk);
  const used = (await uref.get()).val() || {};
  const usedThb = (used.usd || 0) * THB_PER_USD;
  const mine = (used.u && used.u[uid]) || {};
  const dayQ = mine.day === dk ? (mine.dq || 0) : 0, dayCalls = mine.day === dk ? (mine.dc || 0) : 0;
  const dayDeep = mine.day === dk ? (mine.dd || 0) : 0;   // #552 คำถามละเอียดวันนี้
  if (req.method === "GET") {
    if (staff) {
      const o = {staff: true, quota: STAFF_DAY_Q, left: Math.max(0, STAFF_DAY_Q - dayQ)};
      if (isDeepStaff(me)) {   // #552
        o.deepQuota = STAFF_DEEP_Q;
        o.deepLeft = Math.max(0, STAFF_DEEP_Q - dayDeep);
      }
      res.json(o);
      return;
    }
    // admin: ใช้รายคน (พนักงาน) + เปิด/ปิด
    const users = (await admin.database().ref("users").get()).val() || {};
    const uu = used.u || {};
    const list = Object.keys(users).filter((k) => users[k] && users[k].role && !ADMIN_ROLES.includes(users[k].role))
      .map((k) => ({uid: k, name: users[k].displayName || users[k].email || k, n: (uu[k] && uu[k].q) || 0,
        d: isDeepStaff(users[k]) ? ((uu[k] && uu[k].qd) || 0) : null,   // #552 คำถามละเอียดทั้งเดือน (null = ไม่มีสิทธิ์)
        thb: Math.round(((uu[k] && uu[k].usd) || 0) * THB_PER_USD * 100) / 100, off: users[k].aiOff === true}))
      .sort((a, b) => b.n - a.n || String(a.name).localeCompare(String(b.name), "th"));
    res.json({month: mk, thb: Math.round(usedThb * 100) / 100, cap: AI_CAP_THB, n: used.n || 0, staffQuota: STAFF_DAY_Q,
      deepQuota: STAFF_DEEP_Q, deepStaff: DEEP_STAFF, users: list});
    return;
  }
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-Accel-Buffering", "no");
  if (usedThb >= AI_CAP_THB) {
    send({t: "error", msg: "งบเดือนนี้ครบ ฿" + AI_CAP_THB + " แล้ว · ใช้ได้อีกครั้งต้นเดือนหน้า"});
    res.end();
    return;
  }
  let messages;
  try {
    messages = cleanMessages(req.body && req.body.messages);
  } catch (e) {
    send({t: "error", msg: e.message});
    res.end();
    return;
  }
  const newQ = isNewQuestion(messages);
  // #552 ละเอียด: admin ได้เสมอ · พนักงานเฉพาะ DEEP_STAFF (คำถามใหม่ต้องเหลือโควตาละเอียด)
  const deepOk = staff ? isDeepStaff(me) : true;
  const deep = deepOk && !!(req.body && req.body.deep);
  if (staff && deep && newQ && dayDeep >= STAFF_DEEP_Q) {
    send({t: "error", msg: "วันนี้ใช้ละเอียดครบ " + STAFF_DEEP_Q + " ครั้งแล้ว · ใช้ ⚡ เร็ว ได้"});
    res.end();
    return;
  }
  if (staff) {
    if (newQ && dayQ >= STAFF_DAY_Q) {
      send({t: "error", msg: "วันนี้ถามครบ " + STAFF_DAY_Q + " ครั้งแล้ว · พรุ่งนี้ถามใหม่ได้"});
      res.end();
      return;
    }
    if (dayCalls >= STAFF_DAY_CALLS) {
      send({t: "error", msg: "วันนี้ใช้ครบแล้ว · พรุ่งนี้ถามใหม่ได้"});
      res.end();
      return;
    }
    messages = staffMessages(messages);
  }
  const m = deep ? MODELS.deep : MODELS.quick;
  // ⚠️ ห้ามเติม/แก้ข้อความใน messages ฝั่งนี้ — ในรอบเครื่องมือ บทสนทนาต้องต่อท้ายอย่างเดียว (thinking ผูกกับประวัติ)
  //    วันที่ของระบบ = หน้าเว็บใส่ท้ายคำถามเองตั้งแต่ต้น (ไม่ใส่ใน system กันแคชพัง)
  const client = new Anthropic({apiKey: process.env.ANTHROPIC_API_KEY});
  const params = {
    model: m.id, max_tokens: m.maxTokens, system: staff ? staffSystem(me.displayName, deep) : SYSTEM_BLOCKS,
    tools: (staff ? STAFF_TOOLS : TOOLS).concat(deep ? [WEB_SEARCH] : []), messages,
    cache_control: {type: "ephemeral"},
  };
  // #461 รอบสุดท้ายของคำถาม: ห้ามเรียกเครื่องมือ ให้สรุปจากข้อมูลที่มี
  if (req.body.final) params.tool_choice = {type: "none"};
  let msg;
  try {
    // Sonnet 5.5: ขอ fallback ฝั่งเซิร์ฟเวอร์ไว้ (ถ้าถูกปฏิเสธ) · Haiku 5.5 ไม่มี fallback
    const stream = deep ?
      client.beta.messages.stream({...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default"}) :
      client.messages.stream(params);
    stream.on("text", (d) => send({t: "text", d}));
    msg = await stream.finalMessage();
  } catch (e) {
    logger.error("aiChat claude", e && e.status, e && e.message);
    send({t: "error", msg: aiErrMsg(e)});
    res.end();
    return;
  }
  const usd = costUsd(m, msg.usage);
  try {
    await uref.transaction((v) => {
      v = v || {};
      v.usd = (v.usd || 0) + usd;
      v.n = (v.n || 0) + 1;
      v[m.label] = (v[m.label] || 0) + usd;
      // #550 รายคน: q = คำถามทั้งเดือน · day/dq/dc = คำถาม/รอบเรียกของวันนี้ (โควตาพนักงาน)
      v.u = v.u || {};
      const x = v.u[uid] || {};
      if (x.day !== dk) {
        x.day = dk;
        x.dq = 0;
        x.dc = 0;
        x.dd = 0;
      }
      x.usd = (x.usd || 0) + usd;
      x.dc = (x.dc || 0) + 1;
      if (newQ) {
        x.q = (x.q || 0) + 1;
        x.dq = (x.dq || 0) + 1;
        if (deep) {   // #552 dd = ละเอียดวันนี้ · qd = ละเอียดทั้งเดือน
          x.dd = (x.dd || 0) + 1;
          x.qd = (x.qd || 0) + 1;
        }
      }
      v.u[uid] = x;
      return v;
    });
  } catch (e) {
    logger.error("aiChat usage", e);
  }
  // เบราว์เซอร์ต้องได้ content ของ assistant ครบ (thinking/tool_use/fallback) ไว้ต่อท้ายส่งกลับรอบหน้าแบบไม่แก้
  if (staff) {   // #550 พนักงานไม่เห็นเงิน — ส่งแค่ครั้งที่เหลือวันนี้
    const dn = {t: "done", content: msg.content, stop: msg.stop_reason, model: m.label, staff: true, quota: STAFF_DAY_Q,
      left: Math.max(0, STAFF_DAY_Q - dayQ - (newQ ? 1 : 0))};
    if (deepOk) {   // #552
      dn.deepQuota = STAFF_DEEP_Q;
      dn.deepLeft = Math.max(0, STAFF_DEEP_Q - dayDeep - (newQ && deep ? 1 : 0));
    }
    send(dn);
  } else {
    send({t: "done", content: msg.content, stop: msg.stop_reason, model: m.label,
      cost: Math.round(usd * THB_PER_USD * 100) / 100, month: Math.round((usedThb + usd * THB_PER_USD) * 100) / 100, cap: AI_CAP_THB});
  }
  res.end();
}

module.exports = {handleAiChat, TOOLS, SYSTEM, SYSTEM_BLOCKS, KNOWLEDGE, MODELS, costUsd, cleanMessages, aiErrMsg, AI_CAP_THB, THB_PER_USD,
  STAFF_TOOLS, STAFF_KNOWLEDGE, staffKnowledge, staffSystem, noMoney, noMoneyText, staffMessages, isNewQuestion, MONEY_KEYS, STAFF_DAY_Q,
  DEEP_STAFF, STAFF_DEEP_Q, isDeepStaff};
