# ระบบประเมินการใช้ยาต้านจุลชีพควบคุม (DUE) — โรงพยาบาลจอมทอง

เว็บแอปพลิเคชันสำหรับติดตามและประเมินการใช้ยาต้านจุลชีพควบคุม 8 รายการ (`Meropenem`, `Sulperazone`, `Sulbactam`, `Ertapenem`, `Vancomycin`, `Levofloxacin`, `Colistin`, `Piperacillin/Tazobactam`) เชื่อมต่อฐานข้อมูล Google Sheets โดยตรงผ่าน Google Sheets API v4 และโฮสต์ฟรีบน **GitHub Pages** (ไม่จำเป็นต้องผูกบัตรเครดิต)

## โครงสร้างฐานข้อมูล Google Sheets (9 แท็บ)

1. `Users` — บัญชีผู้ใช้และบทบาท (`doctor` / `nurse` / `pharmacist`)
2. `Patients` — ทะเบียนผู้ป่วย (รักษาเลข 0 นำหน้าของ `hn`)
3. `DUE` — ใบ DUE หลัก ข้อมูลคลินิก คำนวณขนาดยา วันหยุดยา และการประเมิน 3 ด้านของเภสัชกร
4. `Cultures` — สิ่งส่งตรวจ (AMASS Section 03) และเชื้อที่พบ
5. `Organisms` — พจนานุกรมเชื้อ AMASS (157 รายการ พร้อมธงเชื้อปนเปื้อน)
6. `IndicationOptions` — ข้อบ่งใช้ตามแบบฟอร์มครบทั้ง 8 รายการยา (56 ข้อ)
7. `DoseRules` — เกณฑ์ขนาดยาผู้ใหญ่/เด็กและปรับตามค่าไต/การฟอกไต (86 กฎ พร้อมธงให้เภสัชกรตรวจยืนยัน)
8. `DeEscalate` — แบบรายงาน De-escalate (กำหนดวันที่ 6 หลังเริ่มยา Empirical; ข้อ 2 เลือกเหตุผลได้เพียง 1 ข้อ)
9. `Continuation` — แบบขอใช้ยาต่อเนื่อง (วันที่ 8, 15, 22, 29... ทุก 7 วัน จนกว่าจะลงวันหยุดยา)

## การตั้งค่า Google OAuth 2.0 Web Client ID (ฟรี ไม่ต้องผูก Billing)

เพื่อให้ผู้ใช้เข้าสู่ระบบด้วยบัญชี Google และอ่าน/เขียนไฟล์ Google Sheet ได้จากหน้าเว็บ:

1. เปิด [Google Cloud Console — Google Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com) สร้างโปรเจกต์ใหม่ (ไม่ต้องผูกบัตรเครดิต) แล้วกด **Enable**
2. ไปที่ **Google Auth Platform → Audience** เลือก `External` และเพิ่มอีเมลบุคลากรที่ใช้งานใน **Test users** (หรือ Publish แอป)
3. ไปที่ **Google Auth Platform → Clients → Create Client** เลือก **Web application**
   - เพิ่ม **Authorized JavaScript origins**: `https://suriyasuwannama.github.io` (และ `http://localhost:5173` หากทดสอบในเครื่อง)
4. คัดลอก **Client ID** (`*.apps.googleusercontent.com`) ไปตั้งค่าใน GitHub Repository:
   - `Settings → Secrets and variables → Actions → Variables`
   - เพิ่ม Variable ชื่อ `VITE_GOOGLE_CLIENT_ID` ใส่ค่า Client ID แล้วรัน Workflow `Deploy DUE Web App to GitHub Pages` ใหม่ (หรือกรอกผ่านหน้าตั้งค่าบนหน้าเว็บได้ทันที)
5. แชร์สิทธิ์ **Editor** ของไฟล์ Google Sheet `DUE databse` ให้กับอีเมลบุคลากรที่ลงทะเบียนไว้ในแท็บ `Users`

## การพัฒนาในเครื่อง

```bash
npm install
cp .env.example .env
npm run dev
```
