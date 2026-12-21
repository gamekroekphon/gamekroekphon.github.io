// #620 สร้างโฟลเดอร์ _site สำหรับ Firebase Hosting (tawanfarm-efd8b.web.app)
// ขึ้นเฉพาะไฟล์ที่แอปใช้ (รายการอนุญาต) — ห้ามมี .md / functions / backup_drive / สคริปต์ข้อมูล
// ดึงจาก git HEAD เท่านั้น: งานที่ยังไม่ commit ในเครื่องจะไม่หลุดขึ้นเว็บ (เว็บ = ตัวเดียวกับ GitHub)
// ใช้: node scripts/build_site.js && firebase deploy --only hosting
const {execFileSync}=require('child_process'),fs=require('fs'),path=require('path');
const ROOT=path.resolve(__dirname,'..'),OUT=path.join(ROOT,'_site');
const ALLOW=[/^index\.html$/,/^manifest\.json$/,/^version\.json$/,/^icons\/[^/]+\.png$/,/^icons\/login\/[a-z0-9_-]+\.webp$/];
const git=(...a)=>execFileSync('git',a,{cwd:ROOT,maxBuffer:64<<20});
fs.rmSync(OUT,{recursive:true,force:true});
const files=git('ls-tree','-r','--name-only','HEAD').toString().split('\n').filter(f=>ALLOW.some(r=>r.test(f)));
for(const f of files){const p=path.join(OUT,f);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,git('show','HEAD:'+f));}
if(!files.includes('index.html'))throw new Error('ไม่มี index.html');
console.log('_site: '+files.length+' ไฟล์ · build '+JSON.parse(fs.readFileSync(path.join(OUT,'version.json'))).build);
