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
const MASTER_CACHE_TTL_SECONDS = 1800; // แคช Master Data แยกแท็บ 30 นาที
const PATIENT_CACHE_TTL_SECONDS = 21600; // แคชข้อมูลผู้ป่วยที่ถูกใช้งาน 6 ชั่วโมง
const USERS_CACHE_TTL_SECONDS = 180; // แคชรายชื่อผู้ใช้งาน 3 นาที (ล้างแคชทันทีเมื่อมีการแก้ไข)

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

function isPharmacistLike_(role) {
  return role === 'pharmacist' || role === 'admin';
}

function isAdmin_(role) {
  return role === 'admin';
}

function doGet() {
  return jsonOut_({
    ok: true,
    service: 'Chomthong Hospital DUE Backend API',
    version: '2.6',
  });
}

/**
 * รับคำขอแบบ POST:
 * - รองรับ LINE Messaging API Webhook (payload ที่มี array `events`)
 * - รองรับ Web App / LIFF API (Content-Type: text/plain เพื่อหลีกเลี่ยง CORS preflight)
 */
function doPost(e) {
  try {
    const raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const body = JSON.parse(raw);

    // 1. LINE Messaging API Webhook Events
    if (body && Array.isArray(body.events)) {
      handleLineWebhook_(body);
      return jsonOut_({ ok: true });
    }

    const action = String(body.action || '').trim();

    if (action === 'ping') {
      return jsonOut_({ ok: true, service: 'Chomthong Hospital DUE Backend API', version: '2.5' });
    }
    if (action === 'login') {
      return jsonOut_(handleLogin_(body));
    }
    if (action === 'logout') {
      return jsonOut_(handleLogout_(body));
    }
    if (action === 'liffLogin') {
      return jsonOut_(handleLiffLogin_(body));
    }
    if (action === 'liffRegister') {
      return jsonOut_(handleLiffRegister_(body));
    }
    if (action === 'liffBind') {
      return jsonOut_(handleLiffBind_(body));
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
      case 'sendTestLine':
        return jsonOut_(handleSendTestLine_(session, body));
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
function invalidateUsersCache_() {
  try {
    CacheService.getScriptCache().remove('due_users_v1');
  } catch (err) {
    // ignore
  }
}

function readUsersInternal_(bypassCache) {
  const cache = CacheService.getScriptCache();
  if (!bypassCache) {
    const cached = cache.get('due_users_v1');
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (err) {
        // fall through
      }
    }
  }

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

  try {
    const serialized = JSON.stringify(list);
    if (serialized.length < 95000) {
      cache.put('due_users_v1', serialized, USERS_CACHE_TTL_SECONDS);
    }
  } catch (err) {
    // ignore cache overflow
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
        invalidateUsersCache_();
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

  const response = {
    ok: true,
    token: token,
    user: publicUser,
  };

  // รวมข้อมูล bootstrap กลับไปในรอบเดียว ลดเวลารอ HTTP 2 รอบเหลือ 1 รอบ
  if (body.includeBootstrap) {
    const boot = handleBootstrap_(publicUser, users);
    response.tables = boot.tables;
  }

  return response;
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

function readCachedTab_(cache, cacheKey, tabName) {
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (err) {
      // fall through
    }
  }
  const rows = readTabDisplayValues_(tabName);
  try {
    const serialized = JSON.stringify(rows);
    if (serialized.length < 95000) {
      cache.put(cacheKey, serialized, MASTER_CACHE_TTL_SECONDS);
    }
  } catch (err) {
    // ignore cache overflow
  }
  return rows;
}

function getCachedMasterData_() {
  const cache = CacheService.getScriptCache();
  return {
    Organisms: readCachedTab_(cache, 'due_master_org_v2', TABS.ORGANISMS),
    IndicationOptions: readCachedTab_(cache, 'due_master_ind_v2', TABS.INDICATIONS),
    DoseRules: readCachedTab_(cache, 'due_master_dose_v2', TABS.DOSE_RULES),
  };
}

function invalidateMasterCache_() {
  try {
    CacheService.getScriptCache().removeAll([
      'due_master_v1',
      'due_master_org_v2',
      'due_master_ind_v2',
      'due_master_dose_v2',
    ]);
  } catch (err) {
    // ignore
  }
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

function handleBootstrap_(session, preloadedUsers) {
  const isDoctor = session.role === 'doctor';
  const isApprover = session.role === 'approver';
  const allUsers = preloadedUsers || readUsersInternal_();

  // NEVER send password column to client!
  const usersRows = [['user_id', 'email', 'name', 'role', 'line_id', 'active']];
  allUsers.forEach(function (u) {
    usersRows.push([
      u.user_id,
      isPharmacistLike_(session.role) || u.user_id === session.user_id ? u.email : '',
      u.name,
      u.role,
      isPharmacistLike_(session.role) ? u.line_id : '',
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
  if (isPharmacistLike_(session.role)) return;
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
  if (isPharmacistLike_(session.role)) return;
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
    if (tabName === TABS.DUE && !isPharmacistLike_(session.role)) {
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
        throw new Error('เฉพาะเภสัชกรหรือแอดมินเท่านั้นที่สามารถลบใบ DUE ได้');
      }
    }

    // ป้องกันสิทธิ์การอนุมัติใน Continuation
    if (tabName === TABS.CONTINUATION) {
      var newStatus = String(finalValues[8] || '').trim();
      var newAppr = String(finalValues[15] || '').trim();
      if (session.role !== 'approver' && !isPharmacistLike_(session.role)) {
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
    if (tabName === TABS.CONSULTS && !isPharmacistLike_(session.role)) {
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

/* ==================== Pharmacist / Admin User Management (with SHA-256) ==================== */

function handleCreateUser_(session, body) {
  if (!isPharmacistLike_(session.role)) {
    throw new Error('เฉพาะเภสัชกรหรือแอดมินเท่านั้นที่สามารถเพิ่มผู้ใช้งานได้');
  }
  const u = body.user || {};
  const userId = String(u.user_id || '').trim();
  const email = String(u.email || '').trim().toLowerCase();
  const password = String(body.password || '').trim();
  const name = String(u.name || '').trim();
  const role = String(u.role || 'doctor').trim();
  const lineId = String(u.line_id || '').trim();
  const active = u.active !== false;

  if (role === 'admin' && !isAdmin_(session.role)) {
    throw new Error('เฉพาะแอดมิน (Admin) เท่านั้นที่สามารถสร้างบัญชีสิทธิ์แอดมินได้');
  }
  if (!userId || !email || !password || !name) {
    throw new Error('กรุณากรอก รหัสผู้ใช้, อีเมล, รหัสผ่าน และชื่อ-นามสกุล ให้ครบถ้วน');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const existing = readUsersInternal_(true);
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
    invalidateUsersCache_();
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function handleUpdateUser_(session, body) {
  if (!isPharmacistLike_(session.role)) {
    throw new Error('เฉพาะเภสัชกรหรือแอดมินเท่านั้นที่สามารถแก้ไขผู้ใช้งานได้');
  }
  const userId = String(body.user_id || '').trim();
  if (!userId) throw new Error('ไม่ระบุ user_id');

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const existing = readUsersInternal_(true);
    const found = existing.find(function (x) { return x.user_id === userId; });
    if (!found) throw new Error('ไม่พบผู้ใช้งาน ' + userId);

    const newEmail = body.email !== undefined ? String(body.email).trim().toLowerCase() : found.email;
    const newPass = body.newPassword ? hashPassword_(String(body.newPassword).trim()) : found.password;
    const newName = body.name !== undefined ? String(body.name).trim() : found.name;
    const newRole = body.role !== undefined ? String(body.role).trim() : found.role;
    const newLineId = body.line_id !== undefined ? String(body.line_id).trim() : found.line_id;
    const newActive = body.active !== undefined ? Boolean(body.active) : found.active;

    if ((found.role === 'admin' || newRole === 'admin') && !isAdmin_(session.role)) {
      throw new Error('เฉพาะแอดมิน (Admin) เท่านั้นที่สามารถแก้ไขหรือกำหนดสิทธิ์แอดมินได้');
    }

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
    invalidateUsersCache_();

    // หากเภสัชกรเพิ่งกดอนุมัติบัญชีที่ลงทะเบียนผ่าน LINE (FALSE -> TRUE) ให้แจ้งเตือนเจ้าตัวทาง LINE 1 ครั้ง
    if (!found.active && newActive && newLineId && newLineId.indexOf('U') === 0) {
      try {
        sendLineApprovalNotice_({
          user_id: found.user_id,
          name: newName,
          role: newRole,
          line_id: newLineId,
        });
      } catch (lineErr) {
        Logger.log('Approval LINE notice failed: ' + lineErr);
      }
    }

    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/* ==================== LINE Messaging API, Webhook & LIFF (v2.4) ==================== */

function getLineProp_(key, fallback) {
  const val = PropertiesService.getScriptProperties().getProperty(key);
  return val ? String(val).trim() : String(fallback || '');
}

function getLiffBaseUrl_() {
  const liffId = getLineProp_('LINE_LIFF_ID', '2013390469-q3FwnqrF');
  return 'https://liff.line.me/' + liffId;
}

function todayBkkGas_() {
  return Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
}

function formatThaiDateGas_(isoDate) {
  if (!isoDate) return '-';
  const parts = String(isoDate).slice(0, 10).split('-');
  if (parts.length !== 3) return String(isoDate);
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!y || !m || !d) return String(isoDate);
  const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  return d + ' ' + months[m - 1] + ' ' + (y + 543);
}

function createSessionForUser_(userObj) {
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const publicUser = {
    user_id: userObj.user_id,
    email: userObj.email,
    name: userObj.name,
    role: userObj.role,
    line_id: userObj.line_id,
    active: userObj.active,
  };
  CacheService.getScriptCache().put(
    sessionKey_(token),
    JSON.stringify(publicUser),
    SESSION_TTL_SECONDS
  );
  return { token: token, user: publicUser };
}

/**
 * ตรวจสอบความถูกต้องของ LIFF ID Token กับ LINE OAuth2 Verify API
 * ใช้ LINE_LOGIN_CHANNEL_ID จาก Script Properties เพื่อป้องกันการปลอมแปลง line_id
 */
function verifyLineIdToken_(idToken) {
  const tokenStr = String(idToken || '').trim();
  if (!tokenStr) {
    throw new Error('ไม่พบ LINE ID Token กรุณาเปิดผ่านมินิแอปใน LINE ใหม่อีกครั้ง');
  }
  const cache = CacheService.getScriptCache();
  const cacheKey = 'line_idt_' + sha256Hex_(tokenStr).slice(0, 32);
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (err) {
      // fall through
    }
  }

  const channelId = getLineProp_('LINE_LOGIN_CHANNEL_ID', '2013390469');
  const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'post',
    payload: {
      id_token: tokenStr,
      client_id: channelId,
    },
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  const data = JSON.parse(res.getContentText() || '{}');
  if (code !== 200 || !data.sub) {
    throw new Error(
      'ไม่สามารถยืนยันตัวตนกับ LINE ได้ (' + (data.error_description || data.error || code) + ')'
    );
  }
  const verified = {
    sub: String(data.sub).trim(),
    name: String(data.name || '').trim(),
    picture: String(data.picture || '').trim(),
  };
  try {
    cache.put(cacheKey, JSON.stringify(verified), 900);
  } catch (err) {
    // ignore
  }
  return verified;
}

function generateNextUserId_(role, existingUsers) {
  var prefix = 'DOC';
  if (role === 'nurse') prefix = 'NUR';
  else if (isPharmacistLike_(role)) prefix = 'PHARM';

  var maxNum = 0;
  var pattern = new RegExp('^' + prefix + '-(\\d+)$', 'i');
  for (var i = 0; i < existingUsers.length; i++) {
    var m = String(existingUsers[i].user_id || '').trim().match(pattern);
    if (m) {
      var n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
  }
  var next = maxNum + 1;
  var padded = next < 10 ? '0' + next : String(next);
  return prefix + '-' + padded;
}

/** Auto-Login ผ่าน LINE LIFF ID Token (รองรับ includeBootstrap เพื่อจบใน 1 รอบ) */
function handleLiffLogin_(body) {
  const verified = verifyLineIdToken_(body.idToken);
  const users = readUsersInternal_(Boolean(body.forceFreshUsers));
  const matched = users.find(function (u) {
    return u.line_id && u.line_id === verified.sub;
  });

  if (!matched) {
    return {
      ok: false,
      code: 'LINE_NOT_LINKED',
      lineUserId: verified.sub,
      lineDisplayName: verified.name,
      error: 'บัญชี LINE นี้ยังไม่ได้ลงทะเบียนหรือผูกกับระบบ DUE',
    };
  }

  const publicUser = {
    user_id: matched.user_id,
    email: matched.email,
    name: matched.name,
    role: matched.role,
    line_id: matched.line_id,
    active: matched.active,
  };

  if (!matched.active) {
    return {
      ok: false,
      code: 'PENDING_APPROVAL',
      user: publicUser,
      error: 'บัญชีของท่าน (' + matched.user_id + ') อยู่ระหว่างรอเภสัชกรอนุมัติเปิดใช้งาน',
    };
  }

  const sess = createSessionForUser_(matched);
  const response = { ok: true, token: sess.token, user: sess.user };
  if (body.includeBootstrap) {
    const boot = handleBootstrap_(sess.user, users);
    response.tables = boot.tables;
  }
  return response;
}

/** ลงทะเบียนผู้ใช้งานใหม่ผ่าน LINE LIFF (รัน user_id อัตโนมัติ + active=FALSE รอเภสัชกรอนุมัติ) */
function handleLiffRegister_(body) {
  const verified = verifyLineIdToken_(body.idToken);
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '').trim();
  const role = String(body.role || 'doctor').trim();

  if (!name || !email || !password) {
    return { ok: false, error: 'กรุณากรอก ชื่อ-นามสกุล อีเมล และรหัสผ่าน ให้ครบถ้วน' };
  }
  if (password.length < 4) {
    return { ok: false, error: 'กรุณาตั้งรหัสผ่านอย่างน้อย 4 ตัวอักษร' };
  }
  if (role !== 'doctor' && role !== 'nurse' && role !== 'pharmacist') {
    return { ok: false, error: 'บทบาทผู้ใช้งานไม่ถูกต้อง' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const existing = readUsersInternal_(true);
    const alreadyLine = existing.find(function (u) {
      return u.line_id && u.line_id === verified.sub;
    });
    if (alreadyLine) {
      return {
        ok: false,
        code: alreadyLine.active ? 'ALREADY_LINKED' : 'PENDING_APPROVAL',
        error: 'บัญชี LINE นี้ลงทะเบียนไว้แล้วในชื่อ ' + alreadyLine.name + ' (' + alreadyLine.user_id + ')',
      };
    }
    if (existing.some(function (u) { return u.email === email; })) {
      return {
        ok: false,
        error: 'อีเมลนี้มีอยู่ในระบบแล้ว หากท่านมีบัญชีเดิมอยู่แล้ว กรุณาเลือกแท็บ "ผูกกับบัญชีเดิม"',
      };
    }

    const userId = generateNextUserId_(role, existing);
    const sheet = getSpreadsheet_().getSheetByName(TABS.USERS);
    const nextRow = sheet.getLastRow() + 1;
    writeRowPreservingText_(sheet, nextRow, [
      userId,
      email,
      hashPassword_(password),
      name,
      role,
      verified.sub,
      'FALSE',
    ]);
    invalidateUsersCache_();

    return {
      ok: true,
      pendingApproval: true,
      user: {
        user_id: userId,
        email: email,
        name: name,
        role: role,
        line_id: verified.sub,
        active: false,
      },
    };
  } finally {
    lock.releaseLock();
  }
}

/** ผูก LINE กับบัญชีที่มีอยู่แล้วในชีต Users */
function handleLiffBind_(body) {
  const verified = verifyLineIdToken_(body.idToken);
  const identifier = String(body.identifier || body.email || '').trim().toLowerCase();
  const password = String(body.password || '');

  if (!identifier || !password) {
    return { ok: false, error: 'กรุณากรอกอีเมล (หรือรหัสผู้ใช้) และรหัสผ่านเดิม' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const existing = readUsersInternal_(true);
    const matched = existing.find(function (u) {
      return u.email === identifier || u.user_id.toLowerCase() === identifier;
    });
    if (!matched) {
      return { ok: false, error: 'ไม่พบบัญชีผู้ใช้งานนี้ในระบบ' };
    }
    const check = verifyPassword_(password, matched.password);
    if (!check.ok) {
      return { ok: false, error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' };
    }

    const otherBound = existing.find(function (u) {
      return u.line_id === verified.sub && u.user_id !== matched.user_id;
    });
    if (otherBound) {
      return {
        ok: false,
        error: 'บัญชี LINE นี้ถูกผูกไว้กับผู้ใช้งาน ' + otherBound.name + ' (' + otherBound.user_id + ') แล้ว',
      };
    }

    const sheet = getSpreadsheet_().getSheetByName(TABS.USERS);
    const newPass = check.needsUpgrade ? hashPassword_(password) : matched.password;
    writeRowPreservingText_(sheet, matched.rowIndex, [
      matched.user_id,
      matched.email,
      newPass,
      matched.name,
      matched.role,
      verified.sub,
      matched.active ? 'TRUE' : 'FALSE',
    ]);
    invalidateUsersCache_();

    const updatedUser = {
      user_id: matched.user_id,
      email: matched.email,
      name: matched.name,
      role: matched.role,
      line_id: verified.sub,
      active: matched.active,
    };

    if (!matched.active) {
      return { ok: true, pendingApproval: true, user: updatedUser };
    }

    const sess = createSessionForUser_(updatedUser);
    const response = { ok: true, token: sess.token, user: sess.user };
    if (body.includeBootstrap) {
      const boot = handleBootstrap_(sess.user, existing);
      response.tables = boot.tables;
    }
    return response;
  } finally {
    lock.releaseLock();
  }
}

/* ==================== LINE Messaging API Calls & Flex Builders ==================== */

function lineApiPost_(endpoint, payload) {
  const token = getLineProp_('LINE_CHANNEL_ACCESS_TOKEN', '');
  if (!token) {
    throw new Error('ยังไม่ได้ตั้งค่า LINE_CHANNEL_ACCESS_TOKEN ใน Script Properties');
  }
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/' + endpoint, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + token,
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code !== 200) {
    Logger.log('LINE API ' + endpoint + ' error ' + code + ': ' + res.getContentText());
  }
  return { code: code, body: res.getContentText() };
}

function buildWelcomeRegisterFlex_() {
  const registerUrl = getLiffBaseUrl_() + '?page=register';
  return {
    type: 'flex',
    altText: 'ยินดีต้อนรับสู่ระบบ DUE รพ.จอมทอง กรุณาลงทะเบียนหรือผูกบัญชี LINE',
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0f766e',
        paddingAll: '16px',
        contents: [
          {
            type: 'text',
            text: 'DUE รพ.จอมทอง',
            color: '#ffffff',
            weight: 'bold',
            size: 'lg',
          },
          {
            type: 'text',
            text: 'Antimicrobial Stewardship',
            color: '#ccfbf1',
            size: 'xs',
            margin: 'xs',
          },
        ],
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        paddingAll: '16px',
        contents: [
          {
            type: 'text',
            text: 'ยินดีต้อนรับเข้าสู่ระบบแจ้งเตือนใบ DUE',
            weight: 'bold',
            size: 'md',
            wrap: true,
          },
          {
            type: 'text',
            text: 'กรุณากดปุ่มด้านล่างเพื่อ "ลงทะเบียนผู้ใช้งานใหม่" หรือ "ผูกบัญชีเดิมที่มีอยู่แล้ว" เพื่อรับการแจ้งเตือนงานค้างประจำวันและเข้าตอบผ่านมินิแอปได้ทันที',
            size: 'sm',
            color: '#475569',
            wrap: true,
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '12px',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0f766e',
            action: {
              type: 'uri',
              label: 'ลงทะเบียน / ผูกบัญชี LINE',
              uri: registerUrl,
            },
          },
        ],
      },
    },
  };
}

function sendLineApprovalNotice_(user) {
  const quickUrl = getLiffBaseUrl_() + '?quick=due';
  lineApiPost_('push', {
    to: user.line_id,
    messages: [
      {
        type: 'flex',
        altText: 'บัญชี DUE รพ.จอมทอง ของท่านได้รับการอนุมัติแล้ว',
        contents: {
          type: 'bubble',
          header: {
            type: 'box',
            layout: 'vertical',
            backgroundColor: '#15803d',
            paddingAll: '14px',
            contents: [
              {
                type: 'text',
                text: 'อนุมัติบัญชีผู้ใช้งานแล้ว',
                color: '#ffffff',
                weight: 'bold',
                size: 'md',
              },
            ],
          },
          body: {
            type: 'box',
            layout: 'vertical',
            spacing: 'sm',
            paddingAll: '16px',
            contents: [
              {
                type: 'text',
                text: 'เรียน ' + user.name + ' (' + user.user_id + ')',
                weight: 'bold',
                size: 'sm',
                wrap: true,
              },
              {
                type: 'text',
                text: 'เภสัชกรได้เปิดใช้งานบัญชีระบบ DUE รพ.จอมทอง ของท่านเรียบร้อยแล้ว ท่านสามารถกดเข้ามินิแอปหรือพิมพ์ "เช็คงาน" ได้ทันทีครับ',
                size: 'sm',
                color: '#475569',
                wrap: true,
              },
            ],
          },
          footer: {
            type: 'box',
            layout: 'vertical',
            paddingAll: '12px',
            contents: [
              {
                type: 'button',
                style: 'primary',
                color: '#0f766e',
                action: {
                  type: 'uri',
                  label: 'เปิดมินิแอป DUE',
                  uri: quickUrl,
                },
              },
            ],
          },
        },
      },
    ],
  });
}

function loadNotificationDataset_() {
  const dues = readTabDisplayValues_(TABS.DUE).slice(1);
  const deEscalates = readTabDisplayValues_(TABS.DEESCALATE).slice(1);
  const continuations = readTabDisplayValues_(TABS.CONTINUATION).slice(1);
  const consults = readTabDisplayValues_(TABS.CONSULTS).slice(1);
  const dueById = {};
  for (var i = 0; i < dues.length; i++) {
    var id = String(dues[i][0] || '').trim();
    if (id) dueById[id] = dues[i];
  }
  return {
    dues: dues,
    deEscalates: deEscalates,
    continuations: continuations,
    consults: consults,
    dueById: dueById,
    today: todayBkkGas_(),
  };
}

function computePendingSummaryForUser_(user, dataset) {
  const isDocLike = user.role === 'doctor' || user.role === 'approver';
  const isApprover = user.role === 'approver';
  const isPharmacist = isPharmacistLike_(user.role);
  const today = dataset.today;

  var dueCount = 0;
  var dueOverdueCount = 0;
  for (var i = 0; i < dataset.dues.length; i++) {
    var d = dataset.dues[i];
    var fillStatus = String(d[42] || 'pending').trim();
    if (fillStatus === 'deleted') continue;
    var docId = String(d[6] || '').trim();
    if (isDocLike && docId !== user.user_id) continue;
    if (fillStatus === 'pending' || fillStatus === 'draft') {
      dueCount++;
      var dueDate = String(d[7] || '').trim();
      if (dueDate && today > dueDate) {
        dueOverdueCount++;
      }
    }
  }

  var deescCount = 0;
  for (var j = 0; j < dataset.deEscalates.length; j++) {
    var de = dataset.deEscalates[j];
    var deStatus = String(de[10] || '').trim();
    if (deStatus !== 'pending' && deStatus !== 'draft') continue;
    var pDue = dataset.dueById[String(de[1] || '').trim()];
    if (!pDue || String(pDue[42] || '').trim() === 'deleted') continue;
    if (isDocLike && String(pDue[6] || '').trim() !== user.user_id) continue;
    deescCount++;
  }

  var contCount = 0;
  var approvalCount = 0;
  for (var k = 0; k < dataset.continuations.length; k++) {
    var ct = dataset.continuations[k];
    var ctStatus = String(ct[8] || '').trim();
    var pDueCt = dataset.dueById[String(ct[1] || '').trim()];
    if (!pDueCt || String(pDueCt[42] || '').trim() === 'deleted') continue;
    if (ctStatus === 'pending_approval') {
      if (isApprover || isPharmacist) {
        approvalCount++;
      }
      continue;
    }
    if (ctStatus !== 'pending' && ctStatus !== 'draft') continue;
    if (isDocLike && String(pDueCt[6] || '').trim() !== user.user_id) continue;
    contCount++;
  }

  var consultCount = 0;
  for (var m = 0; m < dataset.consults.length; m++) {
    var cs = dataset.consults[m];
    var csStatus = String(cs[6] || '').trim();
    var pDueCs = dataset.dueById[String(cs[1] || '').trim()];
    if (pDueCs && String(pDueCs[42] || '').trim() === 'deleted') continue;
    if (isDocLike) {
      var targetDoc = String(cs[4] || '').trim();
      var ownerDoc = pDueCs ? String(pDueCs[6] || '').trim() : '';
      if (csStatus === 'open' && (targetDoc === user.user_id || ownerDoc === user.user_id)) {
        consultCount++;
      }
    } else if (isPharmacist && csStatus === 'replied') {
      consultCount++;
    }
  }

  return {
    dueCount: dueCount,
    dueOverdueCount: dueOverdueCount,
    deescCount: deescCount,
    contCount: contCount,
    consultCount: consultCount,
    approvalCount: approvalCount,
    total: dueCount + deescCount + contCount + consultCount + approvalCount,
  };
}

function makeFlexSummaryRow_(label, valueText, highlightColor, subText) {
  var rowContents = [
    {
      type: 'box',
      layout: 'baseline',
      spacing: 'sm',
      contents: [
        {
          type: 'text',
          text: label,
          size: 'sm',
          color: '#334155',
          flex: 5,
          wrap: true,
        },
        {
          type: 'text',
          text: valueText,
          size: 'sm',
          weight: 'bold',
          color: highlightColor || '#0f172a',
          align: 'end',
          flex: 3,
        },
      ],
    },
  ];
  if (subText) {
    rowContents.push({
      type: 'text',
      text: subText,
      size: 'xs',
      color: '#dc2626',
      weight: 'bold',
      margin: 'xs',
    });
  }
  return {
    type: 'box',
    layout: 'vertical',
    paddingAll: '8px',
    backgroundColor: '#f8fafc',
    cornerRadius: '8px',
    contents: rowContents,
  };
}

function buildDailyPendingFlex_(user, summary, todayStr) {
  const liffBase = getLiffBaseUrl_();
  const thaiDate = formatThaiDateGas_(todayStr);
  const isApprover = user.role === 'approver';
  const isPharmacist = isPharmacistLike_(user.role);

  var altParts = [];
  if (summary.dueCount > 0) {
    altParts.push(
      'DUE ' + summary.dueCount + ' ใบ' + (summary.dueOverdueCount > 0 ? '(เกินกำหนด ' + summary.dueOverdueCount + ')' : '')
    );
  }
  if (summary.deescCount > 0) altParts.push('De-escalate ' + summary.deescCount + ' ใบ');
  if (summary.contCount > 0) altParts.push('ขอใช้ยาต่อ ' + summary.contCount + ' ใบ');
  if (summary.consultCount > 0) altParts.push('Consult ' + summary.consultCount + ' รายการ');
  if (summary.approvalCount > 0) altParts.push('รออนุมัติ ' + summary.approvalCount + ' ใบ');
  const altText = 'DUE รพ.จอมทอง (' + thaiDate + '): ' + (altParts.join(' | ') || 'ไม่มีรายการค้าง');

  var bodyItems = [
    makeFlexSummaryRow_(
      'ใบ DUE หลัก (pending / draft)',
      'จำนวน ' + summary.dueCount + ' ใบ',
      summary.dueOverdueCount > 0 ? '#dc2626' : summary.dueCount > 0 ? '#0f766e' : '#64748b',
      summary.dueOverdueCount > 0 ? 'เกินกำหนด ' + summary.dueOverdueCount + ' ใบ' : ''
    ),
    makeFlexSummaryRow_(
      'ใบ De-escalate (pending / draft)',
      'จำนวน ' + summary.deescCount + ' ใบ',
      summary.deescCount > 0 ? '#d97706' : '#64748b',
      ''
    ),
    makeFlexSummaryRow_(
      'ใบขอใช้ยาต่อเนื่อง (pending / draft)',
      'จำนวน ' + summary.contCount + ' ใบ',
      summary.contCount > 0 ? '#2563eb' : '#64748b',
      ''
    ),
    makeFlexSummaryRow_(
      isPharmacist ? 'Consult (แพทย์ตอบกลับแล้ว)' : 'Consult เภสัชกร (รอแพทย์ตอบ)',
      'จำนวน ' + summary.consultCount + ' รายการ',
      summary.consultCount > 0 ? '#7c3aed' : '#64748b',
      ''
    ),
  ];

  if (isApprover || summary.approvalCount > 0) {
    bodyItems.push(
      makeFlexSummaryRow_(
        'ใบขอใช้ยาต่อเนื่อง (รออนุมัติ)',
        'จำนวน ' + summary.approvalCount + ' ใบ',
        summary.approvalCount > 0 ? '#dc2626' : '#64748b',
        ''
      )
    );
  }

  // ปุ่มเข้ามินิแอปแยกตามหัวข้อที่มีงานค้างจริง
  var actionButtons = [];
  if (summary.dueCount > 0) {
    actionButtons.push({
      type: 'button',
      style: 'primary',
      height: 'sm',
      color: summary.dueOverdueCount > 0 ? '#dc2626' : '#0f766e',
      action: {
        type: 'uri',
        label: 'ตอบใบ DUE หลัก (' + summary.dueCount + ' ใบ)',
        uri: liffBase + '?quick=due',
      },
    });
  }
  if (summary.deescCount > 0) {
    actionButtons.push({
      type: 'button',
      style: 'primary',
      height: 'sm',
      color: '#d97706',
      action: {
        type: 'uri',
        label: 'ตอบใบ De-escalate (' + summary.deescCount + ' ใบ)',
        uri: liffBase + '?quick=de-escalate',
      },
    });
  }
  if (summary.contCount > 0) {
    actionButtons.push({
      type: 'button',
      style: 'primary',
      height: 'sm',
      color: '#2563eb',
      action: {
        type: 'uri',
        label: 'ตอบใบขอใช้ยาต่อเนื่อง (' + summary.contCount + ' ใบ)',
        uri: liffBase + '?quick=continuation',
      },
    });
  }
  if (summary.consultCount > 0) {
    actionButtons.push({
      type: 'button',
      style: 'primary',
      height: 'sm',
      color: '#7c3aed',
      action: {
        type: 'uri',
        label: isPharmacist
          ? 'ดูคำตอบ Consult (' + summary.consultCount + ')'
          : 'ตอบ Consult เภสัชกร (' + summary.consultCount + ')',
        uri: liffBase + '?quick=consults',
      },
    });
  }
  if (summary.approvalCount > 0) {
    actionButtons.push({
      type: 'button',
      style: 'primary',
      height: 'sm',
      color: '#b91c1c',
      action: {
        type: 'uri',
        label: 'อนุมัติใบขอใช้ยาต่อ (' + summary.approvalCount + ' ใบ)',
        uri: liffBase + '?quick=approvals',
      },
    });
  }

  if (isPharmacist) {
    actionButtons.unshift({
      type: 'button',
      style: 'primary',
      height: 'sm',
      color: '#0d9488',
      action: {
        type: 'uri',
        label: '+ สร้างใบ DUE ใหม่ (เภสัชกร)',
        uri: liffBase + '?quick=create-due',
      },
    });
  }

  if (actionButtons.length === 0) {
    actionButtons.push({
      type: 'button',
      style: 'secondary',
      height: 'sm',
      action: {
        type: 'uri',
        label: 'เปิดมินิแอป DUE',
        uri: liffBase + '?quick=due',
      },
    });
  }

  return {
    type: 'flex',
    altText: altText,
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0f766e',
        paddingAll: '14px',
        contents: [
          {
            type: 'text',
            text: 'DUE รพ.จอมทอง • งานค้างประจำวัน',
            color: '#ffffff',
            weight: 'bold',
            size: 'md',
          },
          {
            type: 'text',
            text: user.name + ' • ' + thaiDate,
            color: '#ccfbf1',
            size: 'xs',
            margin: 'xs',
            wrap: true,
          },
        ],
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '14px',
        contents: bodyItems,
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: actionButtons,
      },
    },
  };
}

function handleLineWebhook_(body) {
  const events = body.events || [];
  if (events.length === 0) return;

  const users = readUsersInternal_();
  var dataset = null;

  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    if (!ev || !ev.replyToken) continue;
    var lineUserId = ev.source && ev.source.userId ? String(ev.source.userId).trim() : '';
    if (!lineUserId) continue;

    var matchedUser = users.find(function (u) {
      return u.line_id && u.line_id === lineUserId;
    });

    if (ev.type === 'follow') {
      if (!matchedUser) {
        lineApiPost_('reply', {
          replyToken: ev.replyToken,
          messages: [buildWelcomeRegisterFlex_()],
        });
      } else if (!matchedUser.active) {
        lineApiPost_('reply', {
          replyToken: ev.replyToken,
          messages: [
            {
              type: 'text',
              text:
                'บัญชีของท่าน ' +
                matchedUser.name +
                ' (' +
                matchedUser.user_id +
                ') อยู่ระหว่างรอเภสัชกรอนุมัติเปิดใช้งานครับ',
            },
          ],
        });
      } else {
        if (!dataset) dataset = loadNotificationDataset_();
        var followSum = computePendingSummaryForUser_(matchedUser, dataset);
        lineApiPost_('reply', {
          replyToken: ev.replyToken,
          messages: [buildDailyPendingFlex_(matchedUser, followSum, dataset.today)],
        });
      }
      continue;
    }

    if (ev.type === 'message' && ev.message && ev.message.type === 'text') {
      var text = String(ev.message.text || '').trim().toLowerCase();

      if (!matchedUser) {
        lineApiPost_('reply', {
          replyToken: ev.replyToken,
          messages: [buildWelcomeRegisterFlex_()],
        });
        continue;
      }

      if (!matchedUser.active) {
        lineApiPost_('reply', {
          replyToken: ev.replyToken,
          messages: [
            {
              type: 'text',
              text:
                'บัญชีของท่าน ' +
                matchedUser.name +
                ' (' +
                matchedUser.user_id +
                ') อยู่ระหว่างรอเภสัชกรอนุมัติเปิดใช้งานครับ กรุณาติดต่อห้องยา รพ.จอมทอง',
            },
          ],
        });
        continue;
      }

      var isCheckCmd =
        text.indexOf('เช็ค') !== -1 ||
        text.indexOf('เช็ก') !== -1 ||
        text.indexOf('งาน') !== -1 ||
        text.indexOf('ค้าง') !== -1 ||
        text.indexOf('สร้าง') !== -1 ||
        text.indexOf('pending') !== -1 ||
        text.indexOf('due') !== -1 ||
        text.indexOf('สรุป') !== -1 ||
        text.indexOf('เมนู') !== -1 ||
        text === 'menu' ||
        text === 'check';

      if (isCheckCmd) {
        if (!dataset) dataset = loadNotificationDataset_();
        var sum = computePendingSummaryForUser_(matchedUser, dataset);
        if (sum.total === 0 && !isPharmacistLike_(matchedUser.role)) {
          lineApiPost_('reply', {
            replyToken: ev.replyToken,
            messages: [
              {
                type: 'text',
                text:
                  'สวัสดีครับ ' +
                  matchedUser.name +
                  '\nวันนี้ไม่มีรายการ DUE / De-escalate / ขอใช้ยาต่อเนื่อง / Consult ค้างครับ',
              },
            ],
          });
        } else {
          lineApiPost_('reply', {
            replyToken: ev.replyToken,
            messages: [buildDailyPendingFlex_(matchedUser, sum, dataset.today)],
          });
        }
      } else {
        lineApiPost_('reply', {
          replyToken: ev.replyToken,
          messages: [
            {
              type: 'text',
              text:
                'สวัสดีครับ ' +
                matchedUser.name +
                ' (' +
                matchedUser.user_id +
                ')\nพิมพ์ "เช็คงาน"' +
                (isPharmacistLike_(matchedUser.role) ? ' หรือ "สร้าง DUE"' : '') +
                ' เพื่อเปิดมินิแอปได้ตลอดเวลาครับ (ฟรี ไม่เสียโควตา)',
            },
          ],
        });
      }
    }
  }
}

/** ให้เภสัชกร/แอดมินกดทดสอบส่ง LINE Push จากหน้าจัดการผู้ใช้ (ส่งเฉพาะผู้ใช้ที่ระบุ 1 คน) */
function handleSendTestLine_(session, body) {
  if (!isPharmacistLike_(session.role)) {
    throw new Error('เฉพาะเภสัชกรหรือแอดมินเท่านั้นที่สามารถทดสอบส่ง LINE ได้');
  }
  const targetUserId = String(body.user_id || '').trim();
  const users = readUsersInternal_();
  const target = users.find(function (u) {
    return u.user_id === targetUserId;
  });
  if (!target) {
    return { ok: false, error: 'ไม่พบผู้ใช้งาน ' + targetUserId };
  }
  if (!target.line_id || target.line_id.indexOf('U') !== 0) {
    return { ok: false, error: 'ผู้ใช้งาน ' + target.name + ' ยังไม่ได้ผูกบัญชี LINE' };
  }
  const dataset = loadNotificationDataset_();
  const summary = computePendingSummaryForUser_(target, dataset);
  const flex = buildDailyPendingFlex_(target, summary, dataset.today);
  const res = lineApiPost_('push', {
    to: target.line_id,
    messages: [flex],
  });
  if (res.code !== 200) {
    return { ok: false, error: 'ส่ง LINE ไม่สำเร็จ (HTTP ' + res.code + '): ' + res.body };
  }
  return { ok: true, sentTo: target.name, totalPending: summary.total };
}

/**
 * ฟังก์ชันหลักสำหรับ Time-driven Trigger ส่งแจ้งเตือนประจำวันเวลา 10:00 น. ทุกวัน
 * ส่ง 1 ข้อความต่อแพทย์ 1 ท่าน เฉพาะแพทย์ที่มี line_id และมีงานค้าง >= 1 รายการ
 */
function sendDailyLineNotifications() {
  const users = readUsersInternal_();
  const dataset = loadNotificationDataset_();
  var sentCount = 0;
  var skippedNoWork = 0;
  var skippedNoLine = 0;

  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    if (!u.active) continue;
    if (u.role !== 'doctor' && u.role !== 'approver') continue;
    if (!u.line_id || u.line_id.indexOf('U') !== 0) {
      skippedNoLine++;
      continue;
    }

    var summary = computePendingSummaryForUser_(u, dataset);
    if (summary.total === 0) {
      skippedNoWork++;
      continue;
    }

    var flex = buildDailyPendingFlex_(u, summary, dataset.today);
    var res = lineApiPost_('push', {
      to: u.line_id,
      messages: [flex],
    });
    if (res.code === 200) {
      sentCount++;
    }
  }

  Logger.log(
    '[Daily LINE 10:00] date=' +
      dataset.today +
      ' sent=' +
      sentCount +
      ' skippedNoWork=' +
      skippedNoWork +
      ' skippedNoLine=' +
      skippedNoLine
  );
}

/**
 * รันฟังก์ชันนี้ 1 ครั้งใน Apps Script Editor เพื่อตั้งเวลาแจ้งเตือนอัตโนมัติ 10:00 น. ทุกวัน (Asia/Bangkok)
 */
function setupDailyLineTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'sendDailyLineNotifications') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('sendDailyLineNotifications')
    .timeBased()
    .inTimezone('Asia/Bangkok')
    .everyDays(1)
    .atHour(10)
    .nearMinute(0)
    .create();
  Logger.log('ติดตั้ง Trigger sendDailyLineNotifications เวลา 10:00 น. ทุกวัน (Asia/Bangkok) เรียบร้อยแล้ว');
}

/**
 * ทดสอบจำลองสรุปงานค้างของแพทย์ทุกคน (Dry-run ไม่ส่งข้อความจริง ไม่เสียโควตา LINE)
 */
function testDailyLineSummary() {
  const users = readUsersInternal_();
  const dataset = loadNotificationDataset_();
  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    if (!u.active || (u.role !== 'doctor' && u.role !== 'approver')) continue;
    var sum = computePendingSummaryForUser_(u, dataset);
    Logger.log(
      u.user_id +
        ' (' +
        u.name +
        ') line=' +
        (u.line_id ? 'YES' : 'NO') +
        ' | DUE=' +
        sum.dueCount +
        '(overdue=' +
        sum.dueOverdueCount +
        ') DE=' +
        sum.deescCount +
        ' CONT=' +
        sum.contCount +
        ' CNS=' +
        sum.consultCount +
        ' APPR=' +
        sum.approvalCount +
        ' TOTAL=' +
        sum.total
    );
  }
}

