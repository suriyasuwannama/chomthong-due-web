/**
 * ระบบประเมินการใช้ยาต้านจุลชีพควบคุม (DUE) — โรงพยาบาลจอมทอง
 * Google Apps Script Backend API (ผูกกับ Google Sheet "DUE databse")
 *
 * วิธีติดตั้ง / Deploy:
 * 1. เปิด Google Sheet "DUE databse" -> ส่วนขยาย (Extensions) -> Apps Script
 * 2. วางโค้ดไฟล์นี้ทั้งหมดแทนที่ของเดิมใน Code.gs แล้วกดบันทึก (Ctrl+S)
 * 3. กด "ทำให้ใช้งานได้" (Deploy) -> "การทำให้ใช้งานได้รายการใหม่" (New deployment)
 *    - เลือกประเภท: เว็บแอป (Web app)
 *    - ดำเนินการในชื่อ (Execute as): ฉัน (Me)
 *    - ผู้ที่มีสิทธิ์เข้าถึง (Who has access): ทุกคน (Anyone)
 * 4. คัดลอก URL เว็บแอป (https://script.google.com/macros/s/.../exec) ไปตั้งค่าที่ GitHub Variable: VITE_GAS_API_URL
 */

const SPREADSHEET_ID = '1npsfhQj-XztkkWlg32NCo0ztpJWUYS8t86vC9omD-L8';
const SESSION_TTL_SECONDS = 21600; // 6 ชั่วโมง (ค่าสูงสุดของ CacheService)
const MASTER_CACHE_TTL_SECONDS = 300; // แคช Master Data 5 นาที
const PATIENT_CACHE_TTL_SECONDS = 21600; // แคชข้อมูลผู้ป่วยที่ถูกใช้งาน 6 ชั่วโมง

const TABS = {
  USERS: 'Users',
  PATIENTS: 'Patients',
  DUE: 'DUE',
  CULTURES: 'Cultures',
  ORGANISMS: 'Organisms',
  INDICATIONS: 'IndicationOptions',
  DOSE_RULES: 'DoseRules',
  DEESCALATE: 'DeEscalate',
  CONTINUATION: 'Continuation',
  CONSULTS: 'Consults',
};

const KEY_COL_BY_TAB = {
  Users: 0,
  Patients: 0,
  DUE: 0,
  Cultures: 0,
  Organisms: 0,
  IndicationOptions: 0,
  DoseRules: 0,
  DeEscalate: 0,
  Continuation: 0,
  Consults: 0,
};

function getSpreadsheet_() {
  try {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
  } catch (err) {
    // fallback to openById
  }
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function doGet() {
  return jsonOut_({
    ok: true,
    service: 'Chomthong Hospital DUE Backend API',
    version: '2.3',
    spreadsheetId: SPREADSHEET_ID,
  });
}

/**
 * รับคำขอแบบ POST (Content-Type: text/plain เพื่อหลีกเลี่ยง CORS preflight จาก GitHub Pages)
 */
function doPost(e) {
  try {
    const raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const action = String(body.action || '').trim();

    if (action === 'ping') {
      return jsonOut_({ ok: true, service: 'Chomthong Hospital DUE Backend API', version: '2.3' });
    }
    if (action === 'login') {
      return jsonOut_(handleLogin_(body));
    }
    if (action === 'logout') {
      return jsonOut_(handleLogout_(body));
    }

    // ทุก action อื่นต้องมี Session Token ที่ถูกต้อง
    const session = verifySession_(body.token);
    if (!session) {
      return jsonOut_({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'เซสชันหมดอายุหรือยังไม่ได้เข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่อีกครั้ง',
      });
    }

    switch (action) {
      case 'bootstrap':
        return jsonOut_(handleBootstrap_(session));
      case 'lookupPatient':
        return jsonOut_(handleLookupPatient_(session, body));
      case 'appendRows':
        return jsonOut_(handleAppendRows_(session, body));
      case 'updateRow':
        return jsonOut_(handleUpdateRow_(session, body));
      case 'batchUpdate':
        return jsonOut_(handleBatchUpdate_(session, body));
      case 'createUser':
        return jsonOut_(handleCreateUser_(session, body));
      case 'updateUser':
        return jsonOut_(handleUpdateUser_(session, body));
      default:
        return jsonOut_({ ok: false, error: 'ไม่รองรับคำสั่ง: ' + action });
    }
  } catch (err) {
    return jsonOut_({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

/* ==================== Password & Session Helpers ==================== */

function sha256Hex_(text) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    text,
    Utilities.Charset.UTF_8
  );
  return bytes
    .map(function (b) {
      const v = b < 0 ? b + 256 : b;
      return ('0' + v.toString(16)).slice(-2);
    })
    .join('');
}

function hashPassword_(plain) {
  const salt = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  const digest = sha256Hex_(salt + ':' + plain);
  return 'sha256:' + salt + ':' + digest;
}

function verifyPassword_(plain, stored) {
  const s = String(stored || '');
  if (!s || !plain) return { ok: false, needsUpgrade: false };
  if (s.indexOf('sha256:') === 0) {
    const parts = s.split(':');
    if (parts.length !== 3) return { ok: false, needsUpgrade: false };
    const expected = sha256Hex_(parts[1] + ':' + plain);
    return { ok: expected === parts[2], needsUpgrade: false };
  }
  // รองรับรหัสผ่านข้อความธรรมดาที่เภสัชกรพิมพ์ลงในชีต แล้วอัปเกรดเป็น SHA-256 อัตโนมัติเมื่อล็อกอินสำเร็จ
  return { ok: plain === s, needsUpgrade: plain === s };
}

function sessionKey_(token) {
  return 'due_sess_' + String(token || '');
}

function verifySession_(token) {
  if (!token) return null;
  const cache = CacheService.getScriptCache();
  const raw = cache.get(sessionKey_(token));
  if (!raw) return null;
  try {
    const sess = JSON.parse(raw);
    // ตรวจสอบซ้ำว่าบัญชียัง active อยู่
    const users = readUsersInternal_();
    const current = users.find(function (u) {
      return u.user_id === sess.user_id && u.active;
    });
    if (!current) {
      cache.remove(sessionKey_(token));
      return null;
    }
    return {
      user_id: current.user_id,
      email: current.email,
      name: current.name,
      role: current.role,
      line_id: current.line_id,
      active: current.active,
    };
  } catch (err) {
    return null;
  }
}

/* ==================== Users Sheet Helper (7 columns) ==================== */
/**
 * โครงสร้างแท็บ Users (รองรับทั้ง 7 คอลัมน์ที่มี password ที่คอลัมน์ C):
 * A: user_id | B: email | C: password | D: name | E: role | F: line_id | G: active
 */
function readUsersInternal_() {
  const sheet = getSpreadsheet_().getSheetByName(TABS.USERS);
  if (!sheet) throw new Error('ไม่พบแท็บ Users ใน Google Sheet');
  const values = sheet.getDataRange().getDisplayValues();
  if (values.length <= 1) return [];

  const header = values[0].map(function (h) {
    return String(h || '').trim().toLowerCase();
  });
  const hasPasswordCol = header.indexOf('password') === 2;

  const list = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (!r[0] && !r[1]) continue;
    var userId = String(r[0] || '').trim();
    var email = String(r[1] || '').trim().toLowerCase();
    var password = hasPasswordCol ? String(r[2] || '').trim() : '';
    var name = String((hasPasswordCol ? r[3] : r[2]) || '').trim();
    var role = String((hasPasswordCol ? r[4] : r[3]) || 'doctor').trim();
    var lineId = String((hasPasswordCol ? r[5] : r[4]) || '').trim();
    var activeStr = String((hasPasswordCol ? r[6] : r[5]) || 'TRUE').trim().toUpperCase();
    list.push({
      rowIndex: i + 1,
      hasPasswordCol: hasPasswordCol,
      user_id: userId,
      email: email,
      password: password,
      name: name,
      role: role,
      line_id: lineId,
      active: activeStr !== 'FALSE',
    });
  }
  return list;
}

function handleLogin_(body) {
  const identifier = String(body.email || body.identifier || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!identifier || !password) {
    return { ok: false, error: 'กรุณากรอกอีเมล (หรือรหัสผู้ใช้) และรหัสผ่าน' };
  }

  const users = readUsersInternal_();
  const matched = users.find(function (u) {
    return (
      u.email === identifier ||
      u.user_id.toLowerCase() === identifier
    );
  });

  if (!matched) {
    return { ok: false, error: 'ไม่พบบัญชีผู้ใช้งานนี้ในระบบ' };
  }
  if (!matched.active) {
    return { ok: false, error: 'บัญชีนี้ถูกปิดการใช้งาน กรุณาติดต่อเภสัชกรผู้ดูแลระบบ' };
  }

  const check = verifyPassword_(password, matched.password);
  if (!check.ok) {
    return { ok: false, error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' };
  }

  // อัปเกรดรหัสผ่านข้อความธรรมดาเป็น SHA-256 อัตโนมัติ (ปลอดภัย ไม่ทิ้ง plaintext ในชีต)
  if (check.needsUpgrade && matched.hasPasswordCol) {
    try {
      const lock = LockService.getScriptLock();
      if (lock.tryLock(5000)) {
        const sheet = getSpreadsheet_().getSheetByName(TABS.USERS);
        sheet.getRange(matched.rowIndex, 3).setNumberFormat('@').setValue(hashPassword_(password));
        lock.releaseLock();
      }
    } catch (upgradeErr) {
      // ไม่ขวางการล็อกอินหากอัปเกรดไม่สำเร็จชั่วคราว
    }
  }

  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const publicUser = {
    user_id: matched.user_id,
    email: matched.email,
    name: matched.name,
    role: matched.role,
    line_id: matched.line_id,
    active: matched.active,
  };

  CacheService.getScriptCache().put(
    sessionKey_(token),
    JSON.stringify(publicUser),
    SESSION_TTL_SECONDS
  );

  return {
    ok: true,
    token: token,
    user: publicUser,
  };
}

function handleLogout_(body) {
  if (body.token) {
    CacheService.getScriptCache().remove(sessionKey_(body.token));
  }
  return { ok: true };
}

/* ==================== Read / Bootstrap (Server-side Role Filtering) ==================== */

function readTabDisplayValues_(tabName) {
  const sheet = getSpreadsheet_().getSheetByName(tabName);
  if (!sheet) return [];
  return sheet.getDataRange().getDisplayValues();
}

function getCachedMasterData_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('due_master_v1');
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (err) {
      // fall through
    }
  }
  const data = {
    Organisms: readTabDisplayValues_(TABS.ORGANISMS),
    IndicationOptions: readTabDisplayValues_(TABS.INDICATIONS),
    DoseRules: readTabDisplayValues_(TABS.DOSE_RULES),
  };
  try {
    const serialized = JSON.stringify(data);
    if (serialized.length < 95000) {
      cache.put('due_master_v1', serialized, MASTER_CACHE_TTL_SECONDS);
    }
  } catch (err) {
    // ignore cache overflow
  }
  return data;
}

function invalidateMasterCache_() {
  CacheService.getScriptCache().remove('due_master_v1');
}

/* ==================== Fast Patient Lookup & Cache (supports 330K+ rows) ==================== */

function patientCacheKey_(hn) {
  return 'due_pt_' + String(hn || '').trim();
}

function escapeRegex_(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cachePatientRow_(rowValues) {
  if (!rowValues || !rowValues[0]) return;
  try {
    CacheService.getScriptCache().put(
      patientCacheKey_(rowValues[0]),
      JSON.stringify(rowValues),
      PATIENT_CACHE_TTL_SECONDS
    );
  } catch (err) {
    // ignore cache error
  }
}

function findPatientRowByHn_(sheet, hn) {
  const cleanHn = String(hn || '').trim();
  if (!cleanHn) return null;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const lastCol = Math.max(sheet.getLastColumn(), 7);
  const hit = sheet
    .getRange(2, 1, lastRow - 1, 1)
    .createTextFinder(cleanHn)
    .matchEntireCell(true)
    .findNext();
  if (!hit) return null;
  const rowNum = hit.getRow();
  const rowData = sheet.getRange(rowNum, 1, 1, lastCol).getDisplayValues()[0];
  return { rowNum: rowNum, rowData: rowData };
}

/**
 * อ่านข้อมูลผู้ป่วยเฉพาะ HN ที่ถูกใช้งานในใบ DUE (ใช้ CacheService + TextFinder แทนการโหลดทั้ง 330,000+ แถว)
 */
function readPatientsForHns_(hnList) {
  const sheet = getSpreadsheet_().getSheetByName(TABS.PATIENTS);
  const defaultHeader = ['hn', 'full_name', 'sex', 'birth_date', 'age_year', 'created_at', 'updated_at'];
  if (!sheet) return [defaultHeader];
  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(sheet.getLastColumn(), 7);
  const header = lastRow >= 1 ? sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0] : defaultHeader;

  const uniqueMap = {};
  const uniqueHns = [];
  for (var i = 0; i < hnList.length; i++) {
    var h = String(hnList[i] || '').trim();
    if (h && !uniqueMap[h]) {
      uniqueMap[h] = true;
      uniqueHns.push(h);
    }
  }
  if (uniqueHns.length === 0 || lastRow < 2) {
    return [header];
  }

  // ถ้าตารางมีไม่เกิน 2,000 แถว อ่านตรงๆ ได้เลยเร็วกว่า
  if (lastRow <= 2000) {
    const all = sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues();
    const outSmall = [all[0]];
    for (var s = 1; s < all.length; s++) {
      var shn = String(all[s][0] || '').trim();
      if (uniqueMap[shn]) outSmall.push(all[s]);
    }
    return outSmall;
  }

  const cache = CacheService.getScriptCache();
  const rowsByHn = {};
  const missingHns = [];

  // 1. ตรวจ CacheService แบบ batch (ทีละ 100 keys)
  for (var c = 0; c < uniqueHns.length; c += 100) {
    var slice = uniqueHns.slice(c, c + 100);
    var keys = slice.map(patientCacheKey_);
    var cached = cache.getAll(keys);
    for (var j = 0; j < slice.length; j++) {
      var raw = cached[keys[j]];
      if (raw) {
        try {
          rowsByHn[slice[j]] = JSON.parse(raw);
          continue;
        } catch (err) {
          // fallback to sheet lookup
        }
      }
      missingHns.push(slice[j]);
    }
  }

  // 2. ค้นหา HN ที่ยังไม่ติดแคชด้วย TextFinder (regex batch ทีละ 40 HN)
  if (missingHns.length > 0) {
    const colRange = sheet.getRange(2, 1, lastRow - 1, 1);
    const toCache = {};
    for (var m = 0; m < missingHns.length; m += 40) {
      var grp = missingHns.slice(m, m + 40);
      var pattern = '^(' + grp.map(escapeRegex_).join('|') + ')$';
      var matches = colRange
        .createTextFinder(pattern)
        .useRegularExpression(true)
        .matchEntireCell(true)
        .findAll();
      for (var k = 0; k < matches.length; k++) {
        var rNum = matches[k].getRow();
        var rData = sheet.getRange(rNum, 1, 1, lastCol).getDisplayValues()[0];
        var foundHn = String(rData[0] || '').trim();
        if (foundHn && !rowsByHn[foundHn]) {
          rowsByHn[foundHn] = rData;
          toCache[patientCacheKey_(foundHn)] = JSON.stringify(rData);
        }
      }
    }
    try {
      if (Object.keys(toCache).length > 0) {
        cache.putAll(toCache, PATIENT_CACHE_TTL_SECONDS);
      }
    } catch (err) {
      // ignore cache put errors
    }
  }

  const result = [header];
  for (var u = 0; u < uniqueHns.length; u++) {
    if (rowsByHn[uniqueHns[u]]) {
      result.push(rowsByHn[uniqueHns[u]]);
    }
  }
  return result;
}

function handleLookupPatient_(session, body) {
  const cleanHn = String(body.hn || '').trim();
  if (!cleanHn) {
    return { ok: true, found: false, patient: null };
  }
  const sheet = getSpreadsheet_().getSheetByName(TABS.PATIENTS);
  if (!sheet) {
    return { ok: true, found: false, patient: null };
  }
  const hit = findPatientRowByHn_(sheet, cleanHn);
  if (!hit) {
    return { ok: true, found: false, patient: null };
  }
  cachePatientRow_(hit.rowData);
  return {
    ok: true,
    found: true,
    patient: hit.rowData,
  };
}

function handleBootstrap_(session) {
  const isDoctor = session.role === 'doctor';
  const isApprover = session.role === 'approver';
  const allUsers = readUsersInternal_();

  // NEVER send password column to client!
  const usersRows = [['user_id', 'email', 'name', 'role', 'line_id', 'active']];
  allUsers.forEach(function (u) {
    usersRows.push([
      u.user_id,
      session.role === 'pharmacist' || u.user_id === session.user_id ? u.email : '',
      u.name,
      u.role,
      session.role === 'pharmacist' ? u.line_id : '',
      u.active ? 'TRUE' : 'FALSE',
    ]);
  });

  const dueAll = readTabDisplayValues_(TABS.DUE);
  const culturesAll = readTabDisplayValues_(TABS.CULTURES);
  const deEscAll = readTabDisplayValues_(TABS.DEESCALATE);
  const contAll = readTabDisplayValues_(TABS.CONTINUATION);
  const consultsAll = readTabDisplayValues_(TABS.CONSULTS);
  const master = getCachedMasterData_();

  if (!isDoctor && !isApprover) {
    const activeHns = [];
    for (var a = 1; a < dueAll.length; a++) {
      var fStatus = String(dueAll[a][42] || '').trim();
      if (fStatus !== 'deleted') {
        activeHns.push(String(dueAll[a][4] || '').trim());
      }
    }
    const patientsFiltered = readPatientsForHns_(activeHns);
    return {
      ok: true,
      user: session,
      tables: {
        Users: usersRows,
        Patients: patientsFiltered,
        DUE: dueAll,
        Cultures: culturesAll,
        Organisms: master.Organisms,
        IndicationOptions: master.IndicationOptions,
        DoseRules: master.DoseRules,
        DeEscalate: deEscAll,
        Continuation: contAll,
        Consults: consultsAll,
      },
    };
  }

  // แพทย์ (doctor) เห็นใบของตัวเอง + Consult ที่ส่งถึงตน; แพทย์ผู้อนุมัติ (approver) เห็นใบขอใช้ยาต่อที่ส่งมาขออนุมัติด้วย
  const ownDueIds = {};
  const reviewDueIds = {};
  const consultDueIds = {};
  const allowedDueIds = {};
  const allowedHnList = [];

  if (isApprover) {
    for (var c = 1; c < contAll.length; c++) {
      var cStatus = String(contAll[c][8] || '').trim();
      if (cStatus === 'pending_approval' || cStatus === 'approved' || cStatus === 'rejected') {
        var cDueId = String(contAll[c][1] || '').trim();
        if (cDueId) reviewDueIds[cDueId] = true;
      }
    }
  }

  for (var cn = 1; cn < consultsAll.length; cn++) {
    if (String(consultsAll[cn][4] || '').trim() === session.user_id) {
      var cnDueId = String(consultsAll[cn][1] || '').trim();
      if (cnDueId) consultDueIds[cnDueId] = true;
    }
  }

  const dueFiltered = dueAll.length > 0 ? [dueAll[0]] : [];
  const visitKeys = {};
  for (var i = 1; i < dueAll.length; i++) {
    var row = dueAll[i];
    var dueId = String(row[0] || '').trim();
    var docId = String(row[6] || '').trim();
    var fillStatus = String(row[42] || '').trim();
    if (fillStatus === 'deleted') continue;
    var isOwn = docId === session.user_id;
    var isReviewRef = isApprover && Boolean(reviewDueIds[dueId]);
    var isConsultRef = Boolean(consultDueIds[dueId]);
    if (isOwn || isReviewRef || isConsultRef) {
      dueFiltered.push(row);
      allowedDueIds[dueId] = true;
      if (isOwn) ownDueIds[dueId] = true;
      var hnVal = String(row[4] || '').trim();
      var vnVal = String(row[5] || '').trim();
      var ordVal = String(row[1] || '').trim();
      allowedHnList.push(hnVal);
      if (hnVal) {
        visitKeys[hnVal + '|' + (vnVal || ordVal)] = true;
      }
    }
  }

  // รวม due_id ใน Visit เดียวกันเพื่อดึงผลเพาะเชื้อร่วม Visit ให้แพทย์/ผู้อนุมัติเห็นครบ
  const cultureDueIds = {};
  for (var dIdx = 1; dIdx < dueAll.length; dIdx++) {
    var dRow = dueAll[dIdx];
    if (String(dRow[42] || '').trim() === 'deleted') continue;
    var dId = String(dRow[0] || '').trim();
    var dHn = String(dRow[4] || '').trim();
    var dVn = String(dRow[5] || '').trim();
    var dOrd = String(dRow[1] || '').trim();
    if (allowedDueIds[dId] || (dHn && visitKeys[dHn + '|' + (dVn || dOrd)])) {
      cultureDueIds[dId] = true;
    }
  }

  const filterBySet = function (allRows, colIdx, allowedMap) {
    const out = allRows.length > 0 ? [allRows[0]] : [];
    for (var k = 1; k < allRows.length; k++) {
      var key = String(allRows[k][colIdx] || '').trim();
      if (allowedMap[key]) out.push(allRows[k]);
    }
    return out;
  };

  // Continuation: doctor เห็นเฉพาะของตนเอง; approver เห็นของตนเอง + ทุกรายการที่ส่งมาขออนุมัติ/พิจารณาแล้ว
  const contFiltered = contAll.length > 0 ? [contAll[0]] : [];
  for (var ct = 1; ct < contAll.length; ct++) {
    var ctRow = contAll[ct];
    var ctDueId = String(ctRow[1] || '').trim();
    var ctStatus = String(ctRow[8] || '').trim();
    if (ctStatus === 'deleted') continue;
    if (ownDueIds[ctDueId]) {
      contFiltered.push(ctRow);
    } else if (
      isApprover &&
      (ctStatus === 'pending_approval' || ctStatus === 'approved' || ctStatus === 'rejected')
    ) {
      contFiltered.push(ctRow);
    }
  }

  // Consults: แพทย์เห็น Consult ที่ระบุชื่อตัวเอง หรือผูกกับใบ DUE ของตัวเอง
  const consultsFiltered = consultsAll.length > 0 ? [consultsAll[0]] : [];
  for (var cj = 1; cj < consultsAll.length; cj++) {
    var cRow = consultsAll[cj];
    var targetDoc = String(cRow[4] || '').trim();
    var cDue = String(cRow[1] || '').trim();
    if (targetDoc === session.user_id || ownDueIds[cDue]) {
      consultsFiltered.push(cRow);
    }
  }

  return {
    ok: true,
    user: session,
    tables: {
      Users: usersRows,
      Patients: readPatientsForHns_(allowedHnList),
      DUE: dueFiltered,
      Cultures: filterBySet(culturesAll, 1, cultureDueIds),
      Organisms: master.Organisms,
      IndicationOptions: master.IndicationOptions,
      DoseRules: master.DoseRules,
      DeEscalate: filterBySet(deEscAll, 1, ownDueIds),
      Continuation: contFiltered,
      Consults: consultsFiltered,
    },
  };
}

/* ==================== Write Operations (with ScriptLock & RBAC) ==================== */

function assertCanAppend_(session, tabName) {
  if (session.role === 'pharmacist') return;
  // แพทย์ ผู้อนุมัติ และพยาบาลสามารถให้ระบบสร้างใบ De-escalate อัตโนมัติตอนส่งใบ DUE Empirical ได้
  if (
    tabName === TABS.DEESCALATE &&
    (session.role === 'doctor' || session.role === 'approver' || session.role === 'nurse')
  ) {
    return;
  }
  if (tabName === TABS.CONTINUATION && session.role === 'nurse') {
    return;
  }
  throw new Error('ไม่มีสิทธิ์เพิ่มข้อมูลในแท็บ ' + tabName);
}

function isOwnerOfDue_(dueId, userId) {
  var dues = readTabDisplayValues_(TABS.DUE);
  for (var i = 1; i < dues.length; i++) {
    if (
      String(dues[i][0] || '').trim() === dueId &&
      String(dues[i][6] || '').trim() === userId
    ) {
      return true;
    }
  }
  return false;
}

function assertCanUpdateRow_(session, tabName, existingRow) {
  if (session.role === 'pharmacist') return;
  if (session.role === 'nurse') {
    if (
      tabName === TABS.DUE ||
      tabName === TABS.DEESCALATE ||
      tabName === TABS.CONTINUATION ||
      tabName === TABS.CONSULTS
    ) {
      return;
    }
    throw new Error('พยาบาลไม่มีสิทธิ์แก้ไขแท็บ ' + tabName);
  }
  // Doctor / Approver: only own DUE & DeEscalate
  if (tabName === TABS.DUE) {
    if (String(existingRow[6] || '').trim() !== session.user_id) {
      throw new Error('แพทย์แก้ไขได้เฉพาะใบ DUE ของตนเองเท่านั้น');
    }
    return;
  }
  if (tabName === TABS.DEESCALATE) {
    var parentDeDueId = String(existingRow[1] || '').trim();
    if (!isOwnerOfDue_(parentDeDueId, session.user_id)) {
      throw new Error('แพทย์แก้ไขได้เฉพาะใบงานของตนเองเท่านั้น');
    }
    return;
  }
  if (tabName === TABS.CONTINUATION) {
    // แพทย์ผู้อนุมัติ (approver) สามารถพิจารณาอนุมัติ/ไม่อนุมัติใบขอใช้ยาต่อของแพทย์ทุกท่านได้
    if (session.role === 'approver') return;
    var parentContDueId = String(existingRow[1] || '').trim();
    if (!isOwnerOfDue_(parentContDueId, session.user_id)) {
      throw new Error('แพทย์แก้ไขได้เฉพาะใบขอใช้ยาต่อของตนเองเท่านั้น');
    }
    return;
  }
  if (tabName === TABS.CONSULTS) {
    var targetDocId = String(existingRow[4] || '').trim();
    var consultDueId = String(existingRow[1] || '').trim();
    if (targetDocId === session.user_id || isOwnerOfDue_(consultDueId, session.user_id)) {
      return;
    }
    throw new Error('แพทย์สามารถตอบกลับได้เฉพาะ Consult ที่ส่งถึงตนเองเท่านั้น');
  }
  throw new Error('ไม่มีสิทธิ์แก้ไขแท็บ ' + tabName);
}

function writeRowPreservingText_(sheet, rowNum, rowValues) {
  const range = sheet.getRange(rowNum, 1, 1, rowValues.length);
  range.setNumberFormat('@');
  range.setValues([rowValues.map(function (v) { return v === null || v === undefined ? '' : String(v); })]);
}

function handleAppendRows_(session, body) {
  const tabName = String(body.tabName || '').trim();
  const rows = body.rows;
  if (!tabName || !Array.isArray(rows) || rows.length === 0) {
    throw new Error('ข้อมูลไม่ครบถ้วนสำหรับ appendRows');
  }
  if (tabName === TABS.USERS) {
    throw new Error('กรุณาใช้คำสั่ง createUser สำหรับเพิ่มผู้ใช้งาน');
  }
  assertCanAppend_(session, tabName);

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getSpreadsheet_().getSheetByName(tabName);
    if (!sheet) throw new Error('ไม่พบแท็บ ' + tabName);
    const startRow = sheet.getLastRow() + 1;
    const width = rows[0].length;
    const normalized = rows.map(function (r) {
      return r.map(function (v) {
        return v === null || v === undefined ? '' : String(v);
      });
    });
    const range = sheet.getRange(startRow, 1, normalized.length, width);
    range.setNumberFormat('@');
    range.setValues(normalized);
    if (tabName === TABS.PATIENTS) {
      for (var p = 0; p < normalized.length; p++) {
        cachePatientRow_(normalized[p]);
      }
    }
    if (tabName === TABS.DOSE_RULES || tabName === TABS.ORGANISMS || tabName === TABS.INDICATIONS) {
      invalidateMasterCache_();
    }
    return { ok: true, appended: normalized.length };
  } finally {
    lock.releaseLock();
  }
}

function findRowByKey_(sheet, keyColIdx, keyValue) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const cleanKey = String(keyValue).trim();

  // ตารางขนาดใหญ่ (เช่น Patients 330,000+ แถว) ใช้ TextFinder ค้นหาฝั่งเซิร์ฟเวอร์โดยตรง
  if (lastRow > 1000) {
    const hit = sheet
      .getRange(2, keyColIdx + 1, lastRow - 1, 1)
      .createTextFinder(cleanKey)
      .matchEntireCell(true)
      .findNext();
    if (!hit) return null;
    const rNum = hit.getRow();
    const lastCol = Math.max(sheet.getLastColumn(), 1);
    return { rowNum: rNum, rowData: sheet.getRange(rNum, 1, 1, lastCol).getDisplayValues()[0] };
  }

  const values = sheet.getDataRange().getDisplayValues();
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][keyColIdx] || '').trim() === cleanKey) {
      return { rowNum: i + 1, rowData: values[i] };
    }
  }
  return null;
}

function handleUpdateRow_(session, body) {
  const tabName = String(body.tabName || '').trim();
  const keyValue = String(body.keyValue || '').trim();
  const rowValues = body.rowValues;
  if (!tabName || !keyValue || !Array.isArray(rowValues)) {
    throw new Error('ข้อมูลไม่ครบถ้วนสำหรับ updateRow');
  }
  if (tabName === TABS.USERS) {
    throw new Error('กรุณาใช้คำสั่ง updateUser สำหรับแก้ไขผู้ใช้งาน');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getSpreadsheet_().getSheetByName(tabName);
    if (!sheet) throw new Error('ไม่พบแท็บ ' + tabName);
    const keyCol = KEY_COL_BY_TAB[tabName] || 0;
    const found = findRowByKey_(sheet, keyCol, keyValue);
    if (!found) throw new Error('ไม่พบรายการรหัส ' + keyValue + ' ในแท็บ ' + tabName);

    assertCanUpdateRow_(session, tabName, found.rowData);

    // ป้องกันแพทย์/พยาบาลแก้ไขฟิลด์ของเภสัชกร (stop_date, outcome, eval_*) ใน DUE
    var finalValues = rowValues.slice();
    if (tabName === TABS.DUE && session.role !== 'pharmacist') {
      // คอลัมน์ 33..41 (stop_date .. pharmacist_note) และ 43 (eval_status) ให้คงค่าเดิมจากฝั่งเซิร์ฟเวอร์ ยกเว้นค่าเริ่มต้น eval_indication/eval_dose ที่ยังไม่เคยถูกประเมิน
      if (String(found.rowData[43] || '').trim() === 'evaluated') {
        for (var c = 33; c <= 41; c++) {
          finalValues[c] = found.rowData[c] || '';
        }
        finalValues[43] = found.rowData[43] || 'evaluated';
      } else {
        finalValues[33] = found.rowData[33] || '';
        finalValues[34] = found.rowData[34] || '';
        finalValues[35] = found.rowData[35] || '';
        finalValues[38] = found.rowData[38] || '';
        finalValues[39] = found.rowData[39] || '';
        finalValues[40] = found.rowData[40] || '';
        finalValues[41] = found.rowData[41] || '';
        finalValues[43] = found.rowData[43] || 'pending';
      }
      // ห้ามแพทย์/พยาบาล soft delete
      if (finalValues[42] === 'deleted') {
        throw new Error('เฉพาะเภสัชกรเท่านั้นที่สามารถลบใบ DUE ได้');
      }
    }

    // ป้องกันสิทธิ์การอนุมัติใน Continuation
    if (tabName === TABS.CONTINUATION) {
      var newStatus = String(finalValues[8] || '').trim();
      var newAppr = String(finalValues[15] || '').trim();
      if (session.role !== 'approver' && session.role !== 'pharmacist') {
        if (
          newStatus === 'approved' ||
          newStatus === 'rejected' ||
          newAppr === 'approved' ||
          newAppr === 'rejected'
        ) {
          throw new Error('เฉพาะแพทย์ผู้อนุมัติเท่านั้นที่สามารถอนุมัติหรือไม่อนุมัติใบขอใช้ยาต่อได้');
        }
      }
      // หากผู้อนุมัติพิจารณาใบของแพทย์ท่านอื่น ให้คงข้อมูลฝั่งผู้ขอเดิมไว้และอัปเดตเฉพาะผลการอนุมัติ
      if (session.role === 'approver' && !isOwnerOfDue_(String(found.rowData[1] || '').trim(), session.user_id)) {
        var preserved = found.rowData.slice();
        while (preserved.length < finalValues.length) preserved.push('');
        preserved[8] = finalValues[8];   // status
        preserved[11] = finalValues[11]; // updated_by
        preserved[12] = finalValues[12]; // updated_at
        preserved[15] = finalValues[15]; // approval_status
        preserved[16] = finalValues[16]; // approval_note
        preserved[17] = finalValues[17]; // approved_by
        preserved[18] = finalValues[18]; // approved_at
        finalValues = preserved;
      }
    }

    // หากแพทย์/พยาบาลตอบกลับ Consult ให้คงข้อความเดิมของเภสัชกรไว้และอัปเดตเฉพาะช่องคำตอบ
    if (tabName === TABS.CONSULTS && session.role !== 'pharmacist') {
      var preservedConsult = found.rowData.slice();
      while (preservedConsult.length < finalValues.length) preservedConsult.push('');
      preservedConsult[6] = 'replied';          // status
      preservedConsult[7] = finalValues[7];     // doctor_reply
      preservedConsult[8] = finalValues[8];     // replied_by
      preservedConsult[9] = finalValues[9];     // replied_at
      preservedConsult[11] = finalValues[11];   // updated_at
      finalValues = preservedConsult;
    }

    writeRowPreservingText_(sheet, found.rowNum, finalValues);
    if (tabName === TABS.PATIENTS) {
      cachePatientRow_(finalValues);
    }
    if (tabName === TABS.DOSE_RULES || tabName === TABS.ORGANISMS || tabName === TABS.INDICATIONS) {
      invalidateMasterCache_();
    }
    return { ok: true, updated: 1 };
  } finally {
    lock.releaseLock();
  }
}

function handleBatchUpdate_(session, body) {
  const updates = body.updates;
  if (!Array.isArray(updates) || updates.length === 0) {
    throw new Error('ไม่มีรายการสำหรับ batchUpdate');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var count = 0;
    for (var i = 0; i < updates.length; i++) {
      var u = updates[i];
      var tabName = String(u.tabName || '').trim();
      var keyValue = String(u.keyValue || '').trim();
      if (tabName === TABS.USERS) throw new Error('ไม่อนุญาตแก้ไข Users ผ่าน batchUpdate');
      var sheet = getSpreadsheet_().getSheetByName(tabName);
      if (!sheet) throw new Error('ไม่พบแท็บ ' + tabName);
      var found = findRowByKey_(sheet, KEY_COL_BY_TAB[tabName] || 0, keyValue);
      if (!found) throw new Error('ไม่พบรายการรหัส ' + keyValue + ' ในแท็บ ' + tabName);
      assertCanUpdateRow_(session, tabName, found.rowData);
      writeRowPreservingText_(sheet, found.rowNum, u.rowValues);
      if (tabName === TABS.PATIENTS) {
        cachePatientRow_(u.rowValues);
      }
      count++;
    }
    return { ok: true, updated: count };
  } finally {
    lock.releaseLock();
  }
}

/* ==================== Pharmacist User Management (with SHA-256) ==================== */

function handleCreateUser_(session, body) {
  if (session.role !== 'pharmacist') {
    throw new Error('เฉพาะเภสัชกรเท่านั้นที่สามารถเพิ่มผู้ใช้งานได้');
  }
  const u = body.user || {};
  const userId = String(u.user_id || '').trim();
  const email = String(u.email || '').trim().toLowerCase();
  const password = String(body.password || '').trim();
  const name = String(u.name || '').trim();
  const role = String(u.role || 'doctor').trim();
  const lineId = String(u.line_id || '').trim();
  const active = u.active !== false;

  if (!userId || !email || !password || !name) {
    throw new Error('กรุณากรอก รหัสผู้ใช้, อีเมล, รหัสผ่าน และชื่อ-นามสกุล ให้ครบถ้วน');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const existing = readUsersInternal_();
    if (existing.some(function (x) { return x.user_id === userId || x.email === email; })) {
      throw new Error('รหัสผู้ใช้หรืออีเมลนี้มีอยู่ในระบบแล้ว');
    }
    const sheet = getSpreadsheet_().getSheetByName(TABS.USERS);
    const nextRow = sheet.getLastRow() + 1;
    writeRowPreservingText_(sheet, nextRow, [
      userId,
      email,
      hashPassword_(password),
      name,
      role,
      lineId,
      active ? 'TRUE' : 'FALSE',
    ]);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function handleUpdateUser_(session, body) {
  if (session.role !== 'pharmacist') {
    throw new Error('เฉพาะเภสัชกรเท่านั้นที่สามารถแก้ไขผู้ใช้งานได้');
  }
  const userId = String(body.user_id || '').trim();
  if (!userId) throw new Error('ไม่ระบุ user_id');

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const existing = readUsersInternal_();
    const found = existing.find(function (x) { return x.user_id === userId; });
    if (!found) throw new Error('ไม่พบผู้ใช้งาน ' + userId);

    const newEmail = body.email !== undefined ? String(body.email).trim().toLowerCase() : found.email;
    const newPass = body.newPassword ? hashPassword_(String(body.newPassword).trim()) : found.password;
    const newName = body.name !== undefined ? String(body.name).trim() : found.name;
    const newRole = body.role !== undefined ? String(body.role).trim() : found.role;
    const newLineId = body.line_id !== undefined ? String(body.line_id).trim() : found.line_id;
    const newActive = body.active !== undefined ? Boolean(body.active) : found.active;

    const sheet = getSpreadsheet_().getSheetByName(TABS.USERS);
    writeRowPreservingText_(sheet, found.rowIndex, [
      found.user_id,
      newEmail,
      newPass,
      newName,
      newRole,
      newLineId,
      newActive ? 'TRUE' : 'FALSE',
    ]);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}
