# ระบบประเมินการใช้ยาต้านจุลชีพควบคุม (DUE) — โรงพยาบาลจอมทอง

เว็บแอปพลิเคชันสำหรับติดตามและประเมินการใช้ยาต้านจุลชีพควบคุม 8 รายการ (`Meropenem`, `Sulperazone`, `Sulbactam`, `Ertapenem`, `Vancomycin`, `Levofloxacin`, `Colistin`, `Piperacillin/Tazobactam`)

- **หน้าเว็บ (Frontend):** React + TypeScript + Vite โฮสต์ฟรีบน **GitHub Pages**
- **หลังบ้านและฐานข้อมูล (Backend & DB):** Google Apps Script ([`gas/Code.gs`](gas/Code.gs)) + Google Sheets (`DUE databse` 9 แท็บ) — **ฟรี 0 บาท ไม่ต้องผูกบัตรเครดิต**
- **ความปลอดภัย:** ล็อกอินด้วย **Email + Password** ตรวจสอบและกรองข้อมูลตามสิทธิ์แพทย์ฝั่งเซิร์ฟเวอร์ (ไม่แชร์ไฟล์ Sheet ให้แพทย์/พยาบาล และเข้ารหัสรหัสผ่านด้วย SHA-256 อัตโนมัติ)

## วิธีติดตั้ง Apps Script Backend (ทำครั้งเดียว)

1. เปิด Google Sheet `DUE databse` → **ส่วนขยาย (Extensions) → Apps Script**
2. คัดลอกโค้ดทั้งหมดจาก [`gas/Code.gs`](gas/Code.gs) ไปวางใน `Code.gs` แล้วกดบันทึก
3. กด **ทำให้ใช้งานได้ (Deploy) → การทำให้ใช้งานได้รายการใหม่ (New deployment)**
   - ประเภท: **เว็บแอป (Web app)**
   - ดำเนินการในชื่อ (Execute as): **ฉัน (Me)**
   - ผู้ที่มีสิทธิ์เข้าถึง (Who has access): **ทุกคน (Anyone)**
4. คัดลอก **URL เว็บแอป** (`https://script.google.com/macros/s/.../exec`) ไปตั้งค่าใน GitHub Repository:
   - `Settings → Secrets and variables → Actions → Variables`
   - เพิ่ม Variable ชื่อ `VITE_GAS_API_URL` แล้วรัน Workflow `Deploy DUE Web App to GitHub Pages` ใหม่
