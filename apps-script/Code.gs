/**
 * GBP 환전 타이밍 — 알림 구독 관리 서버 (Google Apps Script)
 *
 * 공개 대시보드의 "알림 신청" 폼 → 이 서버 → 관리자에게 [승인]/[거절] 버튼이 담긴 메일
 * 관리자가 승인하면 구독자 목록(관리자 Google 드라이브의 비공개 시트)에 'approved' 로 기록되고,
 * GitHub Actions 가 매시간 이 목록을 받아 알림 메일을 보낸다.
 *
 * 처음 설치할 때 한 번:
 *   1) 편집기에서 setup 함수를 선택하고 ▶ 실행 (권한 승인)
 *   2) 배포 → 새 배포 → 유형: 웹 앱, 실행: 나, 액세스 권한: 모든 사용자 → 배포
 *   3) 실행 로그의 LIST_KEY 와 웹 앱 URL 을 GitHub Secret 에 등록 (README 참고)
 */

const PROPS = PropertiesService.getScriptProperties();
const HEADER = ['email', 'monthly', 'daily', 'status', 'requested_at', 'decided_at', 'id'];
const MAX_PENDING_PER_DAY = 30; // 스팸 신청 방지

/** 처음 한 번 실행: 비밀값과 구독자 시트를 만든다. 다시 실행해도 기존 값은 유지된다. */
function setup() {
  PROPS.setProperty('ADMIN_EMAIL', Session.getEffectiveUser().getEmail());
  if (!PROPS.getProperty('SECRET')) PROPS.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());
  if (!PROPS.getProperty('LIST_KEY')) PROPS.setProperty('LIST_KEY', Utilities.getUuid().replace(/-/g, ''));
  if (!PROPS.getProperty('SHEET_ID')) {
    const ss = SpreadsheetApp.create('GBP 환전 알림 구독자');
    const sh = ss.getSheets()[0];
    sh.setName('구독자');
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
    PROPS.setProperty('SHEET_ID', ss.getId());
  }
  if (!PROPS.getProperty('SITE_URL')) PROPS.setProperty('SITE_URL', 'https://hongkp55555.github.io/gbp-fx-timer/');
  Logger.log('관리자: ' + PROPS.getProperty('ADMIN_EMAIL'));
  Logger.log('LIST_KEY (GitHub Secret SUBSCRIBERS_KEY 에 등록): ' + PROPS.getProperty('LIST_KEY'));
  Logger.log('구독자 시트: ' + SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID')).getUrl());
}

// ------------------------------------------------------------------ 공개: 구독 신청
function doPost(e) {
  let p = {};
  try { p = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ ok: false, error: 'bad_request' }); }
  if (p.website) return json_({ ok: true, status: 'pending' }); // 봇이 채우는 숨은 칸

  const email = String(p.email || '').trim().toLowerCase();
  if (email.length > 120 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return json_({ ok: false, error: 'invalid_email' });
  const monthly = !!p.monthly, daily = !!p.daily;
  if (!monthly && !daily) return json_({ ok: false, error: 'no_option' });

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_();
    const rows = sh.getDataRange().getValues();
    const now = new Date();
    let row = -1, recentPending = 0;
    for (let r = 1; r < rows.length; r++) {
      if (rows[r][0] === email) row = r;
      if (rows[r][3] === 'pending' && now - new Date(rows[r][4]) < 864e5) recentPending++;
    }
    if (row > 0) {
      const [, m0, d0, st] = rows[row];
      if (st === 'approved' && m0 === monthly && d0 === daily) return json_({ ok: true, status: 'already' });
      if (st === 'pending' && now - new Date(rows[row][4]) < 36e5) return json_({ ok: true, status: 'pending' }); // 1시간 안 중복 신청
    }
    if (recentPending >= MAX_PENDING_PER_DAY) return json_({ ok: false, error: 'busy' });

    const id = Utilities.getUuid().slice(0, 12);
    const values = [email, monthly, daily, 'pending', now.toISOString(), '', id];
    if (row > 0) sh.getRange(row + 1, 1, 1, HEADER.length).setValues([values]);
    else sh.appendRow(values);
    notifyAdmin_(email, monthly, daily, id, row > 0 ? rows[row][3] : '');
    return json_({ ok: true, status: 'pending' });
  } finally {
    lock.releaseLock();
  }
}

// ------------------------------------------------------------------ 링크: 승인 / 거절 / 해지 / 목록
function doGet(e) {
  const q = (e && e.parameter) || {};
  const action = q.action || '';

  if (action === 'list') {
    if (!q.key || q.key !== PROPS.getProperty('LIST_KEY')) return json_({ ok: false, error: 'forbidden' });
    const rows = sheet_().getDataRange().getValues().slice(1).filter((r) => r[3] === 'approved');
    return json_({
      ok: true,
      subscribers: rows.map((r) => ({
        email: r[0], monthly: r[1] === true, daily: r[2] === true,
        unsub: unsubUrl_(r[0]),               // 메일 본문용 (대시보드 action.html 경유)
        unsub_direct: unsubDirectUrl_(r[0]),  // List-Unsubscribe 헤더용 (메일 앱이 직접 호출)
      })),
    });
  }
  // 승인·거절·해지 결과는 format=json 이면 JSON 으로, 아니면 HTML 페이지로 돌려준다.
  // 메일의 버튼은 대시보드의 action.html 로 연결되고, 그 페이지가 JSON 으로 이 서버를 호출한다.
  // (브라우저에 구글 계정이 여러 개 로그인돼 있으면 script.google.com 을 직접 열 때
  //  /u/1/ 주소로 바뀌면서 '페이지를 찾을 수 없음' 이 뜨기 때문)
  const page_ = (title, body, ok) => q.format === 'json' ? json_({ ok: ok !== false, title: title, body: body }) : html_(title, body);

  if (action === 'approve' || action === 'reject') {
    if (q.t !== sig_(action + ':' + q.id)) return page_('링크가 올바르지 않습니다', '메일에 있는 버튼을 다시 눌러 주세요.', false);
    const sh = sheet_();
    const rows = sh.getDataRange().getValues();
    for (let r = 1; r < rows.length; r++) {
      if (rows[r][6] !== q.id) continue;
      const email = rows[r][0];
      if (rows[r][3] !== 'pending') return page_('이미 처리된 신청입니다', email + ' · 현재 상태: ' + label_(rows[r][3]));
      const status = action === 'approve' ? 'approved' : 'rejected';
      setStatus_(sh, r, status);
      if (status === 'approved') welcome_(email, rows[r][1], rows[r][2]);
      return page_(status === 'approved' ? '승인했습니다' : '거절했습니다',
        email + (status === 'approved' ? ' 님께 승인 안내 메일을 보냈고, 다음 알림부터 함께 받습니다.' : ' 님의 신청을 거절했습니다. 신청자에게는 따로 알리지 않습니다.'));
    }
    return page_('신청을 찾지 못했습니다', '시트에서 지워졌을 수 있습니다.', false);
  }

  if (action === 'unsubscribe') {
    const email = String(q.e || '').toLowerCase();
    if (q.t !== sig_('unsub:' + email)) return page_('링크가 올바르지 않습니다', '메일 하단의 수신 거부 링크를 다시 눌러 주세요.', false);
    const sh = sheet_();
    const rows = sh.getDataRange().getValues();
    for (let r = 1; r < rows.length; r++) {
      if (rows[r][0] === email && rows[r][3] === 'approved') setStatus_(sh, r, 'unsubscribed');
    }
    return page_('수신 거부했습니다', email + ' 로는 더 이상 환전 알림을 보내지 않습니다. 다시 받으려면 대시보드에서 새로 신청하세요.');
  }

  return page_('GBP 환전 타이밍 알림 서버', '정상 작동 중입니다.');
}

// ------------------------------------------------------------------ 메일
function notifyAdmin_(email, monthly, daily, id, prev) {
  const ok = actionUrl_('action=approve&id=' + id + '&t=' + sig_('approve:' + id));
  const no = actionUrl_('action=reject&id=' + id + '&t=' + sig_('reject:' + id));
  const opts = [monthly ? '월간 알림' : '', daily ? '일간 알림' : ''].filter(String).join(', ');
  const btn = (href, text, bg) => '<a href="' + href + '" style="display:inline-block;padding:10px 22px;margin-right:8px;border-radius:8px;background:' + bg + ';color:#fff;text-decoration:none;font-weight:700">' + text + '</a>';
  MailApp.sendEmail({
    to: PROPS.getProperty('ADMIN_EMAIL'),
    subject: '[환전 알림] 구독 신청: ' + email,
    htmlBody:
      '<div style="font-family:Malgun Gothic,Apple SD Gothic Neo,sans-serif;max-width:520px">' +
      '<p style="color:#888;font-size:13px;margin:0">GBP 환전 타이밍 · 구독 신청</p>' +
      '<h2 style="margin:6px 0 4px">' + escape_(email) + '</h2>' +
      '<p style="margin:0 0 16px;color:#444">받을 알림: <b>' + opts + '</b>' + (prev ? ' · 이전 상태: ' + label_(prev) : '') + '</p>' +
      btn(ok, '승인', '#0ca30c') + btn(no, '거절', '#888') +
      '<p style="color:#999;font-size:12px;margin-top:18px">모르는 주소라면 거절하세요. 승인하면 신청자에게 안내 메일이 가고, 모든 알림 메일 하단에 수신 거부 링크가 붙습니다.' +
      '<br>구독자 목록: ' + SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID')).getUrl() + '</p></div>',
  });
}

function welcome_(email, monthly, daily) {
  const opts = [monthly ? '월간 알림 (이번 달 중 환전하기 좋은 날)' : '', daily ? '일간 알림 (오늘 중 환전하기 좋은 시각)' : ''].filter(String).join('<br>· ');
  MailApp.sendEmail({
    to: email,
    subject: '[환전 알림] 구독이 승인되었습니다',
    htmlBody:
      '<div style="font-family:Malgun Gothic,Apple SD Gothic Neo,sans-serif;max-width:520px">' +
      '<h2 style="margin:0 0 8px">GBP 환전 타이밍 알림 구독 승인</h2>' +
      '<p style="color:#444">다음 알림을 받습니다:<br>· ' + opts + '</p>' +
      '<p><a href="' + PROPS.getProperty('SITE_URL') + '">대시보드 보기 →</a></p>' +
      '<p style="color:#999;font-size:12px">원치 않으면 <a href="' + unsubUrl_(email) + '">수신 거부</a>를 누르세요.</p></div>',
  });
}

// ------------------------------------------------------------------ 도우미
/** r: getValues() 기준 행 번호(0=헤더). status 는 4번째 열, decided_at 은 6번째 열. */
function setStatus_(sh, r, status) {
  sh.getRange(r + 1, 4).setValue(status);
  sh.getRange(r + 1, 6).setValue(new Date().toISOString());
}
function sheet_() {
  return SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID')).getSheets()[0];
}
function sig_(s) {
  const raw = Utilities.computeHmacSha256Signature(s, PROPS.getProperty('SECRET'));
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '').slice(0, 24);
}
/** 메일 버튼이 여는 주소: 대시보드의 action.html 이 이 서버를 대신 호출한다. */
function actionUrl_(query) {
  return PROPS.getProperty('SITE_URL') + 'action.html?' + query;
}
function unsubQuery_(email) {
  return 'action=unsubscribe&e=' + encodeURIComponent(email) + '&t=' + sig_('unsub:' + email);
}
function unsubUrl_(email) {
  return actionUrl_(unsubQuery_(email));
}
function unsubDirectUrl_(email) {
  return ScriptApp.getService().getUrl() + '?' + unsubQuery_(email);
}
function label_(st) {
  return { pending: '승인 대기', approved: '승인됨', rejected: '거절됨', unsubscribed: '수신 거부' }[st] || st;
}
function escape_(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function html_(title, body) {
  return HtmlService.createHtmlOutput(
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<div style="font-family:Malgun Gothic,Apple SD Gothic Neo,sans-serif;max-width:480px;margin:48px auto;padding:0 20px">' +
    '<p style="color:#888;font-size:13px">GBP 환전 타이밍</p><h2>' + escape_(title) + '</h2><p style="color:#444">' + escape_(body) + '</p>' +
    '<p><a href="' + PROPS.getProperty('SITE_URL') + '">대시보드로 →</a></p></div>'
  ).setTitle(title);
}
