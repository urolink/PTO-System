/* ══════════════════════════════════════════════════════════════
   UroLink 연차관리 — 애플리케이션 로직
   저장소: localStorage(config 비어있을 때, 테스트용) 또는 Supabase(연차 전용 별도 프로젝트).
   ══════════════════════════════════════════════════════════════ */

/* ───────────────────────── 1. 상수 ───────────────────────── */
const LS_KEY = 'urolink_leave_v1';
/* 배포 버전 — index.html 의 ?v= 값과 version.json 과 반드시 동일하게 유지 */
const APP_VERSION = '20261214c';

const NL = String.fromCharCode(10);   // alert/confirm 문구의 줄바꿈
const HALF_TYPES = ['오전반차', '오후반차'];
/* 경조사는 연차와 별도 휴가라 잔여 연차에서 차감하지 않는다 */
const DEDUCT_TYPES = ['연차', '오전반차', '오후반차'];

/* ───────────────────────── 2. 유틸 ───────────────────────── */
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = v => { const n = Number(String(v == null ? '' : v).replace(/[^\d.-]/g, '')); return isFinite(n) ? n : 0; };
function pad(n) { return String(n).padStart(2, '0'); }
function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function today() { return ymd(new Date()); }
function parseD(s) { if (!s) return null; const p = String(s).slice(0, 10).split('-'); const d = new Date(+p[0], +p[1] - 1, +p[2]); return isNaN(d) ? null : d; }
function fmtDate(s) { return s ? String(s).slice(0, 10).replace(/-/g, '.') : '-'; }
/* onclick="fn('…')" 처럼 HTML 속성 안의 JS 문자열에 넣을 값 — 먼저 JS 이스케이프, 그다음 HTML 이스케이프.
   (esc 만 쓰면 &#39; 가 속성 파싱 때 다시 ' 로 돌아와 문자열을 탈출할 수 있다) */
const jsq = s => esc(String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]/g, ' '));
/* createdAt/decidedAt 은 UTC ISO 로 저장된다 — 그대로 앞 10자를 쓰면 한국 시간 새벽(00~09시)에는 '어제' 날짜가 된다.
   화면·문서번호에 쓸 때는 이 함수로 '이 컴퓨터의 날짜'로 바꾼다. */
function isoDay(s) {
  if (!s) return '';
  const str = String(s);
  if (str.length > 10 && str.indexOf('T') > 0) { const d = new Date(str); if (!isNaN(d)) return ymd(d); }
  return str.slice(0, 10);
}
const MAX_SPAN_DAYS = 366;   // 한 번에 신청할 수 있는 최대 기간 — 연도를 잘못 입력해 수십만 일을 계산하느라 화면이 멈추는 것도 막는다
const spanDays = (s, e) => { const a = parseD(s), b = parseD(e); return a && b ? Math.round((b - a) / 86400000) : 0; };
function addYearsD(d, n) { const r = new Date(d); r.setFullYear(r.getFullYear() + n); return r; }
function toast(msg) {
  $('toast-msg').textContent = msg || '저장되었습니다';
  const t = $('toast'); t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1800);
}

/* ───────────────────────── 3. 연차 계산 (근로기준법 60조 기준 추정치)
   - 입사 1년 미만: 개근한 달마다 1일(최대 11일)
   - 입사 1년 이상: 15일 + (근속연수-1)/2 마다 1일 가산, 최대 25일
   - 관리자가 직원 관리에서 수동조정(이월·차감)을 더할 수 있음
   - 연차 사용연도는 "입사일 기준"(입사기념일~다음 입사기념일 전날)으로 계산 ─────── */
function yearsBetween(hire, ref) {
  let y = ref.getFullYear() - hire.getFullYear();
  const anniv = new Date(ref.getFullYear(), hire.getMonth(), hire.getDate());
  if (anniv > ref) y--;
  return y;
}
function monthsBetween(hire, ref) {
  let m = (ref.getFullYear() - hire.getFullYear()) * 12 + (ref.getMonth() - hire.getMonth());
  if (ref.getDate() < hire.getDate()) m--;
  return Math.max(0, m);
}
function leaveYearStart(hireDate, ref) {
  const hire = parseD(hireDate); if (!hire) return null;
  ref = ref || parseD(today());
  let anniv = new Date(ref.getFullYear(), hire.getMonth(), hire.getDate());
  if (anniv > ref) anniv.setFullYear(anniv.getFullYear() - 1);
  return anniv;
}
function grantedDays(hireDate, ref) {
  const hire = parseD(hireDate); if (!hire) return 0;
  ref = ref || parseD(today());
  const years = yearsBetween(hire, ref);
  if (years < 1) return Math.min(11, monthsBetween(hire, ref));
  return Math.min(25, 15 + Math.floor((years - 1) / 2));
}
function usedDays(profileId, hireDate, ref) {
  const start = leaveYearStart(hireDate, ref); if (!start) return 0;
  const end = addYearsD(start, 1);
  return (DB.leaves || []).filter(l => l.requesterId === profileId && l.status === '승인' && DEDUCT_TYPES.includes(l.type)
    && parseD(l.startDate) >= start && parseD(l.startDate) < end)
    .reduce((s, l) => s + num(l.days), 0);
}
function remainingDays(p) {
  if (!p || !p.hire_date) return null;
  return grantedDays(p.hire_date) + num(p.adjust_days) - usedDays(p.id, p.hire_date);
}

/* ───────────────────────── 4. 데이터 계층 ───────────────────────── */
let DB = null;
const CFG = window.UROLINK_CONFIG || {};
let SB = null, ME = null, MODE = 'local', SHADOW = {}, SYNCING = 0;
let PROFILES = [];   // 팀원 프로필 목록 (remote: ul_profiles / local: DB.employees)

const isRemote = () => MODE === 'remote';
const isAdmin = () => !!(ME && ME.role === 'admin');
const clone = o => JSON.parse(JSON.stringify(o));

let SAVE_SEQ = 0;    // 저장할 때마다 +1 — 서버에서 새로 받아오는 사이에 내가 바꾼 게 있으면 받은 데이터로 덮어쓰지 않기 위해
function blankDB() { return { leaves: [], holidays: [], employees: [], meta: { ver: 1 } }; }
function fixShape() {
  const b = blankDB();
  Object.keys(b).forEach(k => { if (DB[k] == null) DB[k] = b[k]; });
}

function loadLocal() {
  try { const raw = localStorage.getItem(LS_KEY); DB = raw ? JSON.parse(raw) : null; }
  catch (e) { DB = null; }
  if (!DB || typeof DB !== 'object') {
    DB = blankDB();
    ME = { id: 'me', email: 'test@urolink.co.kr', display_name: '테스트관리자', department: '영업팀', job_title: '대리', phone: '010-0000-0000', role: 'admin',
           hire_date: '2022-03-02', adjust_days: 0, active: true };
    DB.employees = [ME];
    save(true);
  }
  fixShape();
  PROFILES = DB.employees;
  if (!ME) ME = PROFILES[0];
}

function save(silent) {
  SAVE_SEQ++;
  try { localStorage.setItem(isRemote() ? LS_KEY + '_cache' : LS_KEY, JSON.stringify(DB)); } catch (e) {}
  if (isRemote()) pushDiff(silent);
  else if (!silent) toast();
}

function syncing(on) {
  SYNCING = Math.max(0, SYNCING + (on ? 1 : -1));
  const badge = $('sync-badge'), text = $('sync-badge-text');
  if (!badge || !text) return;
  clearTimeout(syncing._t);
  if (SYNCING) { badge.classList.add('show', 'syncing'); badge.classList.remove('done'); text.textContent = '서버 동기화 중...'; }
  else badge.classList.remove('show', 'done', 'syncing');
}
function syncOk() {
  const badge = $('sync-badge'), text = $('sync-badge-text');
  if (!badge || !text) return;
  clearTimeout(syncing._t);
  badge.classList.add('show', 'done'); badge.classList.remove('syncing');
  text.textContent = '저장됨';
  syncing._t = setTimeout(() => badge.classList.remove('show', 'done'), 1200);
}

/* ── 서버 컬렉션 — 연차 신청(leaves)과 회사 휴무일(holidays) ──
   holidays 는 migration.sql 3번을 아직 실행하지 않은 환경도 있어서 '선택적'이다.
   서버에 테이블이 없으면 오류로 막지 않고 이 브라우저(캐시)에만 보관한다. */
const COLLS = { leaves: 'ul_leaves', holidays: 'ul_company_holidays' };
const OPTIONAL_COLLS = ['holidays'];
const MISSING = new Set();
const isMissingRelation = m => /relation .* does not exist|could not find the table|schema cache/i.test(String(m || ''));

async function pushDiff(silent) {
  if (!SB) return;
  const ops = [], where = [];
  Object.keys(COLLS).forEach(coll => {
    if (MISSING.has(coll)) return;                 // 서버에 테이블이 없는 컬렉션은 건너뛴다(캐시에는 남아 있음)
    const cur = DB[coll] || [], prev = SHADOW[coll] || [];
    const curMap = new Map(), prevMap = new Map();
    cur.forEach(r => curMap.set(r.id, r));
    prev.forEach(r => prevMap.set(r.id, r));
    const ups = [], dels = [];
    curMap.forEach((row, k) => {
      const p = prevMap.get(k);
      if (!p || JSON.stringify(p) !== JSON.stringify(row)) ups.push({ id: k, data: row });
    });
    prevMap.forEach((_, k) => { if (!curMap.has(k)) dels.push(k); });
    if (ups.length) { ops.push(SB.from(COLLS[coll]).upsert(ups)); where.push(coll); }
    if (dels.length) { ops.push(SB.from(COLLS[coll]).delete().in('id', dels)); where.push(coll); }
  });
  if (!ops.length) { if (!silent) toast('변경된 내용이 없습니다'); return; }

  syncing(true);
  let res;
  try { res = await Promise.all(ops); }
  catch (e) { syncing(false); toast('네트워크 오류 — 서버에 저장하지 못했습니다'); console.error(e); return; }
  syncing(false);
  const bi = res.findIndex(r => r && r.error);
  if (bi >= 0) {
    const bad = res[bi], m = String(bad.error.message || ''), coll = where[bi];
    if (OPTIONAL_COLLS.indexOf(coll) >= 0 && isMissingRelation(m)) {
      MISSING.add(coll);
      toast('회사 휴무일을 저장할 서버 테이블이 아직 없어 이 브라우저에만 보관됩니다 (migration.sql 3번 실행 필요)');
      return;
    }
    toast(/row-level security|permission|policy/i.test(m) ? '권한이 없어 저장하지 못했습니다' : '저장 실패: ' + m);
    console.error(bad.error);
    return;
  }
  SHADOW = clone(DB);
  if (!silent) syncOk();
}

async function pullRemote(seq) {
  const names = Object.keys(COLLS);
  const res = await Promise.all([
    SB.from('ul_profiles').select('id,email,display_name,department,job_title,phone,role,hire_date,adjust_days,active').order('display_name')
  ].concat(names.map(n => SB.from(COLLS[n]).select('id,data'))));
  /* 받아오는 사이에 내가 저장한 게 있으면(아직 서버에 안 올라갔을 수 있다) 받은 값으로 덮어쓰면 내 변경이 사라진다 */
  if (seq != null && seq !== SAVE_SEQ) return false;
  const pf = res[0];
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(LS_KEY + '_cache') || 'null'); } catch (e) {}
  const next = { employees: [], meta: { ver: 1 } };
  names.forEach((n, i) => {
    const r = res[i + 1];
    if (r.error) {
      /* 선택적 컬렉션의 테이블이 아직 없으면 오류로 보지 않고, 이 브라우저에 있던 값을 이어간다 */
      if (OPTIONAL_COLLS.indexOf(n) >= 0 && isMissingRelation(r.error.message)) { MISSING.add(n); next[n] = (cached && cached[n]) || []; return; }
      if (n === 'leaves') toast('데이터를 불러오지 못했습니다: ' + r.error.message);
      next[n] = [];
      return;
    }
    next[n] = (r.data || []).map(x => Object.assign({ id: x.id }, x.data));
  });
  DB = next;
  fixShape();
  CMP_MAP = null;
  if (!pf.error) {
    PROFILES = pf.data || [];
    /* 관리자가 입사일·수동조정·부서 등을 바꿨으면 내 정보(ME)도 새로 반영 — 안 그러면 다시 로그인할 때까지 대시보드 잔여 연차가 옛 값으로 보인다.
       차단됐거나 권한이 바뀐 경우는 화면 상태가 어긋나므로 새로 고쳐 다시 로그인하게 한다. */
    const mine = ME && PROFILES.find(x => x.id === ME.id);
    if (mine) {
      if (mine.active === false || mine.role !== ME.role) { setTimeout(() => location.reload(), 300); }
      else Object.assign(ME, mine);
    }
  }
  SHADOW = clone(DB);
  return true;
}
/* 다른 사람이 낸 신청·처리한 결과를 반영 — 탭으로 돌아올 때, 승인 관리를 열 때.
   (로그인할 때 한 번만 불러오면 관리자 화면에 새 신청이 안 보이고, 오래된 복사본으로 승인하다 신청자의 수정을 덮어쓸 수 있다) */
let CUR_PAGE = 'dashboard';
async function refreshData() {
  if (!isRemote() || !SB || SYNCING || !ME) return;
  const seq = SAVE_SEQ;
  try {
    if (await pullRemote(seq) && !document.querySelector('.modal.show')) showPage(CUR_PAGE, true);
  } catch (e) { console.warn('[새로고침 실패]', e); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshData(); checkVersion(); } });

/* ───────────────────────── 5. 인증 ───────────────────────── */
function showLogin() { document.body.classList.add('locked'); $('login-screen').classList.add('on'); setTimeout(() => $('lg-email').focus(), 100); }
function hideLogin() { document.body.classList.remove('locked'); $('login-screen').classList.remove('on'); }
function lgMsg(m) { $('lg-msg').textContent = m || ''; }

async function doLogin() {
  const email = $('lg-email').value.trim(), pw = $('lg-pw').value;
  if (!email || !pw) return lgMsg('이메일과 비밀번호를 입력해주세요.');
  $('lg-btn').disabled = true; lgMsg('로그인 중...');
  let data, error;
  try { ({ data, error } = await SB.auth.signInWithPassword({ email, password: pw })); }
  catch (e) { error = { message: '네트워크 오류 — 인터넷 연결을 확인해주세요.' }; }   // 예외가 나면 버튼이 '로그인 중...' 으로 영영 잠긴다
  $('lg-btn').disabled = false;
  if (error) {
    const m = String(error.message || '');
    return lgMsg(/invalid login|invalid credentials/i.test(m) ? '이메일 또는 비밀번호가 올바르지 않습니다.'
      : /not confirmed/i.test(m) ? '이메일 확인이 완료되지 않은 계정입니다. 관리자에게 문의하세요.' : m);
  }
  lgMsg('');
  await afterLogin(data.session);
}

async function afterLogin(session) {
  const { data: p } = await SB.from('ul_profiles')
    .select('id,email,display_name,department,job_title,phone,role,hire_date,adjust_days,active').eq('id', session.user.id).maybeSingle();
  ME = p || { id: session.user.id, email: session.user.email,
              display_name: String(session.user.email || '').split('@')[0], role: 'user', adjust_days: 0, active: true };
  if (p && p.active === false) {
    await SB.auth.signOut(); ME = null; showLogin();
    lgMsg('접속이 차단된 계정입니다. 관리자에게 문의해주세요.');
    return;
  }
  try { await pullRemote(); }
  catch (e) {
    console.error(e);
    lgMsg('데이터를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.');
    showLogin();
    return;
  }
  hideLogin();
  startApp();
}

async function doLogout() {
  if (!confirm('로그아웃할까요?')) return;
  try { await SB.auth.signOut(); } catch (e) {}
  location.reload();
}
function accountBoxHtml() {
  return `<b>${esc(ME.display_name || ME.email)}</b>${isAdmin() ? ' <span class="badge-admin">관리자</span>' : ''}`;
}

/* ── 비밀번호 변경 (본인) ── */
function openPwModal() {
  if (!isRemote()) { alert('테스트 모드에서는 비밀번호 변경을 쓸 수 없습니다.'); return; }
  $('pw-new').value = ''; $('pw-confirm').value = ''; $('pw-msg').textContent = '';
  new bootstrap.Modal($('modal-pw')).show();
}
async function changePassword() {
  const pw = $('pw-new').value, pw2 = $('pw-confirm').value;
  if (pw.length < 6) return $('pw-msg').textContent = '비밀번호는 6자 이상이어야 합니다.';
  if (pw !== pw2) return $('pw-msg').textContent = '비밀번호가 서로 일치하지 않습니다.';
  $('pw-msg').textContent = '변경 중...';
  const { error } = await SB.auth.updateUser({ password: pw });
  if (error) { $('pw-msg').textContent = error.message; return; }
  bootstrap.Modal.getInstance($('modal-pw')).hide();
  toast('비밀번호가 변경되었습니다');
}

/* ── 알림 메일 (send-mail Edge Function 필요 — 없거나 실패해도 조용히 무시) ──
   메일 발송은 사용자 조작을 막으면 안 되는 부가 기능이라 항상 try/catch 로 감싸고,
   실패해도 화면에는 알리지 않는다(콘솔에만 남김). */
async function sendMail(to, subject, html, fromName, replyTo) {
  if (!isRemote() || !SB || !to.length) return;
  try {
    const { error } = await SB.functions.invoke('send-mail', { body: { to, subject, html, fromName, replyTo } });
    if (error) console.warn('[메일 발송 실패]', error);
  } catch (e) { console.warn('[메일 발송 실패]', e); }
}
function appLink() { return location.origin + location.pathname; }
function notifyCeoOfSubmission(l) {
  const ceos = (PROFILES || []).filter(p => p.job_title === '대표이사' && p.email && p.active !== false).map(p => p.email);
  if (!ceos.length) return;
  const requester = (PROFILES || []).find(p => p.id === l.requesterId);
  const html = `<p>${esc(l.requesterName)}${l.requesterDept ? ' (' + esc(l.requesterDept) + ')' : ''}님이 휴가를 신청했습니다.</p>
    <p>구분: ${esc(l.type)}<br>기간: ${fmtDate(l.startDate)}${l.endDate !== l.startDate ? ' ~ ' + fmtDate(l.endDate) : ''} (${num(l.days)}일)<br>사유: ${esc(l.reason || '-')}</p>
    <p><a href="${esc(appLink())}">연차관리 시스템에서 확인하기</a></p>`;
  sendMail(ceos, `[연차신청] ${l.requesterName} · ${l.type} 승인 요청`, html,
    `${l.requesterName} (연차관리 시스템)`, requester ? requester.email : '');
}
function notifyRequesterOfDecision(l) {
  const p = (PROFILES || []).find(x => x.id === l.requesterId);
  if (!p || !p.email) return;
  const ok = l.status === '승인';
  const html = `<p>신청하신 휴가가 <b>${ok ? '승인' : '반려'}</b>되었습니다.</p>
    <p>구분: ${esc(l.type)}<br>기간: ${fmtDate(l.startDate)}${l.endDate !== l.startDate ? ' ~ ' + fmtDate(l.endDate) : ''} (${num(l.days)}일)<br>처리자: ${esc(l.decidedBy || '-')}</p>
    ${!ok && l.rejectReason ? `<p>반려 사유: ${esc(l.rejectReason)}</p>` : ''}
    <p><a href="${esc(appLink())}">연차관리 시스템에서 확인하기</a></p>`;
  sendMail([p.email], `[연차${ok ? '승인' : '반려'}] ${l.type} ${fmtDate(l.startDate)}`, html,
    `${l.decidedBy || '연차관리 시스템'} (연차관리 시스템)`, l.decidedByEmail || '');
}

/* ───────────────────────── 6. 라우팅 ───────────────────────── */
const PAGES = ['dashboard', 'apply', 'calendar', 'approvals', 'employees', 'holidays'];
function showPage(p, noRefresh) {
  if (!PAGES.includes(p)) p = 'dashboard';
  if ((p === 'approvals' || p === 'employees' || p === 'holidays') && !isAdmin()) p = 'dashboard';
  CUR_PAGE = p;
  if (p === 'approvals' && !noRefresh) refreshData();   // 새 신청이 와 있을 수 있다
  PAGES.forEach(x => { $('page-' + x).classList.toggle('active', x === p); });
  document.querySelectorAll('.nav-link[data-page]').forEach(el => el.classList.toggle('active', el.dataset.page === p));
  if (p === 'dashboard') renderDashboard();
  if (p === 'apply') renderMyLeaves();
  if (p === 'calendar') renderCalendar();
  if (p === 'approvals') renderApprovals();
  if (p === 'employees') renderEmployees();
  if (p === 'holidays') renderCompanyHolidays();
  location.hash = p;
}

function startApp() {
  $('nav-approvals').style.display = isAdmin() ? '' : 'none';
  $('nav-employees').style.display = isAdmin() ? '' : 'none';
  $('nav-holidays').style.display = isAdmin() ? '' : 'none';
  $('account-box').innerHTML = accountBoxHtml();
  const p = location.hash.replace('#', '');
  showPage(PAGES.includes(p) ? p : 'dashboard');
  checkVersion();
}

/* ───────────────────────── 7. 대시보드 ───────────────────────── */
function renderDashboard() {
  const granted = grantedDays(ME.hire_date), used = usedDays(ME.id, ME.hire_date), adjust = num(ME.adjust_days);
  const remain = ME.hire_date ? (granted + adjust - used) : null;
  $('dash-band').innerHTML = `
    <div class="wt-hero">
      <div class="l">내 올해 잔여 연차</div>
      <b style="${remain != null && remain < 0 ? 'color:#dc2626' : ''}">${remain == null ? '-' : remain}</b>
      <div class="s">${remain == null ? '입사일이 등록되지 않았습니다. 관리자에게 요청해주세요' : (remain < 0 ? '발생 연차보다 더 사용(신청)한 상태입니다' : '&nbsp;')}</div>
    </div>
    <div class="wt-fact"><div class="l">입사일</div><b style="font-size:16px">${ME.hire_date ? fmtDate(ME.hire_date) : '미등록'}</b><div class="s">&nbsp;</div></div>
    <div class="wt-fact"><div class="l">발생</div><b>${granted}</b><div class="s">일</div></div>
    <div class="wt-fact"><div class="l">사용</div><b>${used}</b><div class="s">일</div></div>
    <div class="wt-fact"><div class="l">수동조정</div><b class="${adjust < 0 ? 'rd' : ''}">${adjust >= 0 ? '+' : ''}${adjust}</b><div class="s">일</div></div>
    <div class="wt-fact"><div class="l">대기중 신청</div><b>${(DB.leaves || []).filter(l => l.requesterId === ME.id && l.status === '대기').length}</b><div class="s">건</div></div>
  `;
  /* 이번 달에 걸쳐 있는 휴가 전부 — 지난달에 시작해 이번 달까지 이어지는 휴가도 포함 */
  const now = new Date(), mStart = ymd(new Date(now.getFullYear(), now.getMonth(), 1)), mEnd = ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0));
  const monthLeaves = (DB.leaves || []).filter(l => l.status === '승인' && String(l.startDate) <= mEnd && String(l.endDate || l.startDate) >= mStart)
    .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
  $('dash-month-list').innerHTML = monthLeaves.length ? monthLeaves.map(l =>
    `<div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--border);font-size:13px">
       <span>${l.requesterDept ? esc(l.requesterDept) + ' · ' : ''}${esc(l.requesterName)}${l.requesterTitle ? ' ' + esc(l.requesterTitle) : ''} · ${esc(l.type)}</span>
       <span style="color:#64748b">${fmtDate(l.startDate)}${l.endDate !== l.startDate ? ' ~ ' + fmtDate(l.endDate) : ''}</span>
     </div>`).join('') : '<div class="empty-ul">이번 달 승인된 휴가가 없습니다</div>';
}

/* ───────────────────────── 8. 연차 신청 ───────────────────────── */
let EDITING_LEAVE_ID = null;
function openApplyModal(editId) {
  const editing = editId && (DB.leaves || []).find(l => l.id === editId && l.requesterId === ME.id && l.status === '대기');
  EDITING_LEAVE_ID = editing ? editing.id : null;
  $('apply-modal-title').textContent = editing ? '연차 신청 수정' : '연차 신청';
  $('apply-submit-btn').textContent = editing ? '저장' : '신청';
  $('ap-type').value = editing ? editing.type : '연차';
  $('ap-start').value = editing ? editing.startDate : today();
  $('ap-end').value = editing ? editing.endDate : today();
  $('ap-reason').value = editing ? (editing.reason || '') : '';
  applyTypeChange();
  new bootstrap.Modal($('modal-apply')).show();
}
function applyTypeChange() {
  const half = HALF_TYPES.includes($('ap-type').value);
  $('ap-end-wrap').style.display = half ? 'none' : '';
  if (half) $('ap-end').value = $('ap-start').value;
  applyDaysRecalc();
}
/* ───────── 공휴일 ─────────
   holidays.js 의 확정 데이터(KR_HOLIDAYS)를 쓰고, 확정 데이터가 없는 연도는 법정 규칙으로 '예상 계산'한다.
   · 고정 공휴일 + 음력 명절(KR_LUNAR, 한국천문연구원 기준) + 대체공휴일 규칙(2023년 이후 기준)
   · 임시공휴일·선거일은 미리 알 수 없어 예상 계산에는 들어가지 않는다 → 매년 holidays.js 를 갱신할 것
   · 2023~2027년 확정 데이터와 대조해 날짜가 모두 일치함을 확인했다 */
const KRH = window.KR_HOLIDAYS || {}, KRH_YEARS = window.KR_HOLIDAY_YEARS || [], KRL = window.KR_LUNAR || {};
const HOL_CACHE = {};
const dowOfStr = s => new Date(s + 'T12:00:00Z').getUTCDay();             // 0=일 ... 6=토
function addDaysStr(s, n) { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function holidayCompute(y) {
  const H = {};                                                              // 날짜 → [{ n: 이름, sub: 대체 대상, multi: 설날·추석 연휴 }]
  const add = (d, n, sub, multi) => (H[d] = H[d] || []).push({ n: n, sub: !!sub, multi: !!multi });
  const f = (m, d) => y + '-' + pad(m) + '-' + pad(d);
  add(f(1, 1), '신정', false);
  add(f(3, 1), '삼일절', true);
  if (y >= 2026) add(f(5, 1), '노동절', y >= 2027);                          // 2026년 공휴일 지정, 대체공휴일은 2027년부터
  add(f(5, 5), '어린이날', true);
  add(f(6, 6), '현충일', false);                                             // 현충일·신정은 대체공휴일 대상이 아니다
  if (y >= 2026) add(f(7, 17), '제헌절', y >= 2027);
  add(f(8, 15), '광복절', true);
  add(f(10, 3), '개천절', true);
  add(f(10, 9), '한글날', true);
  add(f(12, 25), '성탄절', true);
  const L = KRL[y];
  if (L) {
    add(addDaysStr(L[0], -1), '설날 연휴', true, true); add(L[0], '설날', true, true); add(addDaysStr(L[0], 1), '설날 연휴', true, true);
    add(L[1], '부처님오신날', true);
    add(addDaysStr(L[2], -1), '추석 연휴', true, true); add(L[2], '추석', true, true); add(addDaysStr(L[2], 1), '추석 연휴', true, true);
  }
  /* 대체공휴일 — 설날·추석 연휴는 '일요일'과 겹칠 때만(토요일은 대상 아님), 나머지는 토·일요일과 겹칠 때.
     다른 공휴일과 같은 날이면(예: 어린이날=부처님오신날) 하루 대체한다. 대체일은 그 뒤 첫 '평일이면서 공휴일이 아닌 날'. */
  const bases = [], seen = {};
  Object.keys(H).sort().forEach(d => {
    const items = H[d], subs = items.filter(x => x.sub);
    if (!subs.length) return;
    const multi = subs.some(x => x.multi), dow = dowOfStr(d);
    if (!(multi ? dow === 0 : (dow === 0 || dow === 6)) && items.length < 2) return;
    let end = d, label = subs[subs.length - 1].n;
    if (multi) {                                                             // 연휴는 여러 날이어도 대체는 1건 — 연휴 마지막 날 다음부터 찾는다
      const key = subs.find(x => x.multi).n.slice(0, 2);
      label = key;
      while (H[addDaysStr(end, 1)] && H[addDaysStr(end, 1)].some(x => x.multi && x.n.slice(0, 2) === key)) end = addDaysStr(end, 1);
    }
    if (seen[end]) return;
    seen[end] = 1; bases.push({ base: end, label: label });
  });
  bases.sort((a, b) => a.base.localeCompare(b.base)).forEach(b => {
    let c = addDaysStr(b.base, 1);
    while (dowOfStr(c) === 0 || dowOfStr(c) === 6 || H[c]) c = addDaysStr(c, 1);
    add(c, '대체공휴일(' + b.label + ')', false);
  });
  const map = {};
  Object.keys(H).forEach(d => { map[d] = H[d].map(x => x.n).filter((n, i, a) => a.indexOf(n) === i).join('·'); });
  return map;
}
/* 해당 연도의 공휴일 { map: {날짜: 이름}, estimated: 예상 계산 여부, noLunar: 음력 명절 표가 없음 } */
function holidaysOf(y) {
  if (HOL_CACHE[y]) return HOL_CACHE[y];
  let r;
  if (KRH_YEARS.indexOf(y) >= 0) {
    const map = {};
    Object.keys(KRH).forEach(d => { if (d.slice(0, 4) === String(y)) map[d] = KRH[d]; });
    r = { map: map, estimated: false, noLunar: false };
  } else {
    r = { map: holidayCompute(y), estimated: true, noLunar: !KRL[y] };
  }
  return (HOL_CACHE[y] = r);
}
/* 회사 자체 휴무일(관리자가 등록) — 법정 공휴일과 같이 '쉬는 날'로 취급한다 */
let CMP_MAP = null;
function cmpMap() {
  if (CMP_MAP) return CMP_MAP;
  CMP_MAP = {};
  ((DB && DB.holidays) || []).forEach(h => { if (h.date) CMP_MAP[h.date] = h.name || '회사 휴무'; });
  return CMP_MAP;
}
const companyHolidayName = s => cmpMap()[String(s).slice(0, 10)] || '';
const publicHolidayName = s => holidaysOf(+String(s).slice(0, 4)).map[String(s).slice(0, 10)] || '';
const holidayName = s => publicHolidayName(s) || companyHolidayName(s);
/* 쉬는 날(주말 또는 공휴일) — 연차 일수에서 빠지고, 캘린더에 휴가를 표시하지 않는다 */
function isOffDay(s) { const d = parseD(s); return !d || d.getDay() === 0 || d.getDay() === 6 || !!holidayName(s); }
/* 기간 안의 '평일인데 공휴일'인 날들 — 연차 일수에서 제외된 날을 보여주기 위해 쓴다 */
function holidaysOnWeekdays(s, e) {
  const a = parseD(s), b = parseD(e), out = [];
  if (!a || !b || b < a || spanDays(s, e) > MAX_SPAN_DAYS) return out;
  for (let d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) {
    const k = ymd(d), wd = d.getDay();
    if (wd !== 0 && wd !== 6 && holidayName(k)) out.push({ date: k, name: holidayName(k) });
  }
  return out;
}
/* 근무일 수 — 주말과 공휴일은 연차를 쓰지 않는다 */
function countWorkdays(s, e) {
  const a = parseD(s), b = parseD(e); if (!a || !b || b < a || spanDays(s, e) > MAX_SPAN_DAYS) return 0;
  let n = 0;
  for (let d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) if (!isOffDay(ymd(d))) n++;
  return n;
}
/* 시작일을 바꿨는데 종료일이 그보다 빠르면 종료일을 시작일에 맞춘다(0일로 계산돼 신청이 안 되는 혼란 방지) */
function applyStartChange() {
  const s = $('ap-start').value, e = $('ap-end').value;
  if (s && (!e || e < s)) $('ap-end').value = s;
  applyDaysRecalc();
}
function applyDaysRecalc() {
  const type = $('ap-type').value, s = $('ap-start').value;
  const half = HALF_TYPES.includes(type);
  const e = half ? s : $('ap-end').value;
  let days = half ? (s ? 0.5 : 0) : countWorkdays(s, e), note = '';
  if (half && s && isOffDay(s)) {
    days = 0;
    note = ' (쉬는 날은 신청할 수 없습니다' + (holidayName(s) ? ': ' + holidayName(s) : '') + ')';
  } else if (!half && s && e && spanDays(s, e) > MAX_SPAN_DAYS) {
    days = 0;
    note = ' (한 번에 최대 1년까지 신청할 수 있습니다)';
  } else if (!half && s && e) {
    const h = holidaysOnWeekdays(s, e);
    if (h.length) note = ' (휴일 ' + h.length + '일 제외: ' + h.map(x => x.name).join(', ') + ')';
  }
  $('ap-days-view').textContent = days;
  $('ap-hol-note').textContent = note;
  /* 신청 후 잔여 — 이미 낸 대기중 신청과 이번 신청 일수까지 뺀 값. 모자라면 마이너스로 빨갛게 보인다 */
  const remain = ME.hire_date ? remainingDays(ME) : null;
  const pend = (DB.leaves || []).filter(l => l.requesterId === ME.id && l.status === '대기' && l.id !== EDITING_LEAVE_ID && DEDUCT_TYPES.includes(l.type))
    .reduce((t, l) => t + num(l.days), 0);
  const after = remain == null ? null : remain - pend - (DEDUCT_TYPES.includes(type) ? days : 0);
  const rv = $('ap-remain-view');
  rv.textContent = after == null ? '-' : after;
  rv.style.color = after != null && after < 0 ? '#dc2626' : '';
}
/* 내 신청(반려 제외) 중 이 기간과 겹치는 것. 오전반차+오후반차처럼 같은 날 서로 다른 반차는 겹치지 않는다. */
function findOverlap(start, end, type, ignoreId) {
  const half = HALF_TYPES.includes(type);
  return (DB.leaves || []).find(l => {
    if (l.requesterId !== ME.id || l.status === '반려' || l.id === ignoreId) return false;
    if (!(start <= String(l.endDate) && end >= String(l.startDate))) return false;
    if (half && HALF_TYPES.includes(l.type) && l.type !== type) return false;
    return true;
  });
}
function submitApply() {
  const type = $('ap-type').value, start = $('ap-start').value;
  const half = HALF_TYPES.includes(type);
  const end = half ? start : $('ap-end').value;
  if (!start || !end) return alert('날짜를 입력해주세요.');
  if (end < start) return alert('종료일이 시작일보다 빠를 수 없습니다.');
  if (spanDays(start, end) > MAX_SPAN_DAYS) return alert('한 번에 최대 1년(366일)까지만 신청할 수 있습니다.' + NL + '날짜(특히 연도)를 확인해주세요.');
  if (half && isOffDay(start)) return alert('주말·공휴일·회사 휴무일에는 반차를 신청할 수 없습니다.' + (holidayName(start) ? '\n(' + holidayName(start) + ')' : ''));
  const days = half ? 0.5 : countWorkdays(start, end);
  if (days <= 0) return alert('근무일(주말·공휴일·회사 휴무일 제외)이 포함된 기간을 선택해주세요.');
  const reason = $('ap-reason').value.trim();
  /* 같은 날 이미 신청(대기·승인)한 휴가가 있으면 막는다 — 겹쳐 신청하면 연차가 이중으로 차감된다 */
  const dup = findOverlap(start, end, type, EDITING_LEAVE_ID);
  if (dup) return alert('이미 신청한 휴가와 기간이 겹칩니다.' + NL + NL + dup.type + ' · ' + fmtDate(dup.startDate) + (dup.endDate !== dup.startDate ? ' ~ ' + fmtDate(dup.endDate) : '') + ' (' + dup.status + ')');

  if (EDITING_LEAVE_ID) {
    const l = (DB.leaves || []).find(x => x.id === EDITING_LEAVE_ID);
    if (!l || l.status !== '대기') { alert('이미 처리된 신청은 수정할 수 없습니다.'); return; }
    l.type = type; l.startDate = start; l.endDate = end; l.days = days; l.reason = reason;
    save();
    EDITING_LEAVE_ID = null;
    bootstrap.Modal.getInstance($('modal-apply')).hide();
    renderMyLeaves();
    toast('수정되었습니다');
    return;
  }

  DB.leaves = DB.leaves || [];
  const createdAt = new Date().toISOString();
  const newLeave = {
    id: uid(), docNo: genDocNo(createdAt),
    requesterId: ME.id, requesterName: ME.display_name || ME.email, requesterDept: ME.department || '', requesterTitle: ME.job_title || '', requesterPhone: ME.phone || '',
    type, startDate: start, endDate: end, days,
    reason, status: '대기',
    decidedBy: '', decidedTitle: '', decidedAt: '', rejectReason: '', createdAt
  };
  DB.leaves.push(newLeave);
  save();
  notifyCeoOfSubmission(newLeave);
  bootstrap.Modal.getInstance($('modal-apply')).hide();
  renderMyLeaves();
  toast('신청되었습니다');
}
function renderMyLeaves() {
  const rows = (DB.leaves || []).filter(l => l.requesterId === ME.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  $('my-leaves-body').innerHTML = rows.length ? rows.map(l => `
    <tr>
      <td>${l.status === '대기'
        ? `<a href="#" onclick="event.preventDefault();openApplyModal('${jsq(l.id)}')" style="color:var(--blue);text-decoration:underline;font-weight:600" title="클릭해서 수정">${esc(l.type)}</a>`
        : esc(l.type)}</td>
      <td>${fmtDate(l.startDate)}${l.endDate !== l.startDate ? ' ~ ' + fmtDate(l.endDate) : ''}</td>
      <td>${num(l.days)}일</td>
      <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.reason || '-')}</td>
      <td>${stBadge(l.status)}${l.status === '반려' && l.rejectReason ? `<div style="font-size:11px;color:#94a3b8;margin-top:2px">${esc(l.rejectReason)}</div>` : ''}</td>
      <td style="white-space:nowrap">
        <button class="btn btn-sm btn-outline-secondary" onclick="openLeaveForm('${jsq(l.id)}')" title="신청서 보기/인쇄"><i class="bi bi-printer"></i></button>
        ${l.status === '대기' ? `<button class="btn btn-sm btn-outline-danger" onclick="cancelLeave('${jsq(l.id)}')">취소</button>` : ''}
      </td>
    </tr>`).join('') : `<tr><td colspan="6" class="empty-ul">신청 내역이 없습니다</td></tr>`;
}
function stBadge(s) {
  const cls = s === '승인' ? 'ok' : s === '반려' ? 'no' : 'wait';
  return `<span class="badge-st ${cls}">${esc(s)}</span>`;
}
function cancelLeave(id) {
  const row = (DB.leaves || []).find(l => l.id === id);
  if (!row || row.status !== '대기') return;
  if (!confirm('이 신청을 취소할까요?')) return;
  DB.leaves = DB.leaves.filter(l => l.id !== id);
  save();
  renderMyLeaves(); renderDashboard();
}

/* ───────────────────────── 8-1. 연차 신청서 (회사 공식 양식, 인쇄 / PDF 저장) ─────────────────────────
   별도 다운로드 라이브러리 없이, 새 창에 인쇄용 문서를 그려서
   브라우저 인쇄 대화상자의 "PDF로 저장"을 파일 다운로드로 쓴다.
   문서번호 형식: PTO + 신청일(YYYYMMDD) + '-' + 그 날짜의 신청 순번(2자리). */
function genDocNo(createdAtIso) {
  const d = isoDay(createdAtIso).replace(/-/g, '');
  const prefix = 'PTO' + d + '-';
  /* 개수+1 로 매기면 같은 날 신청 하나를 취소한 뒤 새로 신청할 때 이미 있는 번호와 겹친다 → 가장 큰 번호 +1 */
  const n = (DB.leaves || []).reduce((m, x) => {
    const t = String(x.docNo || '');
    return t.startsWith(prefix) ? Math.max(m, parseInt(t.slice(prefix.length), 10) || 0) : m;
  }, 0) + 1;
  return prefix + pad(n);
}
function leaveFormHtml(l) {
  const p = (PROFILES || []).find(x => x.id === l.requesterId) || {};
  const decided = l.status !== '대기';
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8">
<title>휴가신청서 - ${esc(l.docNo || '')}</title>
<script src="https://cdn.jsdelivr.net/npm/html2pdf.js@0.10.1/dist/html2pdf.bundle.min.js"><\/script>
<style>
  body{font-family:'Malgun Gothic','Noto Sans KR',sans-serif;color:#111;max-width:720px;margin:0 auto;padding:36px 30px 50px}
  .toolbar{text-align:center;margin-bottom:26px;display:flex;gap:8px;justify-content:center}
  .toolbar button{padding:9px 20px;font-size:13px;font-weight:700;border:1px solid #0e7490;background:#0e7490;color:#fff;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
  .toolbar button.dl{background:#fff;color:#0e7490}
  .brandmark{text-align:right;font-size:15px;font-weight:800;letter-spacing:-.4px;margin-bottom:14px}
  .brandmark .a{color:#0B1220}.brandmark .b{color:#42A5F5}
  .doc-head{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:22px}
  .doc-title{font-size:27px;font-weight:800;letter-spacing:6px;padding-top:10px}
  .appr{border:1px solid #333;display:flex}
  .appr .lb{writing-mode:vertical-rl;padding:4px 3px;border-right:1px solid #333;font-weight:700;font-size:12.5px;letter-spacing:3px;display:flex;align-items:center;justify-content:center}
  .appr .slot{width:96px;display:flex;flex-direction:column}
  .appr .role{height:30px;border-bottom:1px solid #333;font-size:12px;text-align:center;display:flex;align-items:center;justify-content:center}
  .appr .sign{height:56px;font-size:13.5px;font-weight:700;text-align:center;display:flex;align-items:center;justify-content:center}
  table.frm{width:100%;border-collapse:collapse}
  table.frm th, table.frm td{border:1px solid #333;padding:9px 12px;font-size:13.5px}
  table.frm th{background:#f4f5f7;font-weight:700;text-align:center;white-space:nowrap}
  .reason{min-height:90px;white-space:pre-wrap;text-align:left;vertical-align:top}
  .statement{text-align:center;margin:28px 0 22px;font-size:14px}
  .dateline{text-align:center;font-size:14px;margin-bottom:26px;letter-spacing:3px}
  .company{text-align:center;font-size:17px;font-weight:800;letter-spacing:3px}
  @media print{ .toolbar{display:none} body{padding:0} }
</style></head><body>
<div class="toolbar">
  <button onclick="window.print()"><i>🖨</i> 인쇄</button>
  <button class="dl" onclick="downloadPdf()"><i>⬇</i> 다운로드(PDF)</button>
</div>
<div id="doc-body">
<div class="brandmark"><span class="a">Uro</span><span class="b">LinK</span></div>
<div class="doc-head">
  <div class="doc-title">휴 가 신 청 서</div>
  <div class="appr">
    <div class="lb">결재</div>
    <div class="slot">
      <div class="role">${decided ? esc(l.decidedTitle || '-') : ''}</div>
      <div class="sign">${decided ? esc(l.decidedBy || '-') : ''}</div>
    </div>
  </div>
</div>
<table class="frm">
  <tr><th style="width:100px">문서번호</th><td colspan="5">${esc(l.docNo || '-')}</td></tr>
  <tr>
    <th style="width:100px">신청일자</th><td style="width:130px">${fmtDate(isoDay(l.createdAt))}</td>
    <th style="width:80px">신청자</th><td style="width:110px">${esc(l.requesterName)}</td>
    <th style="width:80px">부서</th><td>${esc(l.requesterDept || p.department || '-')}</td>
  </tr>
  <tr>
    <th>직급</th><td>${esc(l.requesterTitle || p.job_title || '-')}</td>
    <th>연락처</th><td colspan="3">${esc(l.requesterPhone || p.phone || '-')}</td>
  </tr>
  <tr><th>휴가구분</th><td colspan="5">${esc(l.type)}</td></tr>
  <tr><th>휴가기간</th><td colspan="5">${fmtDate(l.startDate)}${l.endDate !== l.startDate ? ' ~ ' + fmtDate(l.endDate) : ''} (${num(l.days)}일)</td></tr>
  <tr><th>휴가사유</th><td colspan="5" class="reason">${esc(l.reason || '-')}</td></tr>
</table>
<div class="statement">위와 같이 휴가를 신청하오니 재가하여 주시기 바랍니다.</div>
<div class="dateline">${isoDay(l.createdAt).slice(0, 4)}년&nbsp;&nbsp;${num(isoDay(l.createdAt).slice(5, 7))}월&nbsp;&nbsp;${num(isoDay(l.createdAt).slice(8, 10))}일</div>
<div class="company">주식회사 유로링크</div>
</div>
<script>
function downloadPdf(){
  html2pdf().set({
    filename: ${JSON.stringify((l.docNo || 'leave-form') + '.pdf')},
    margin: 10,
    html2canvas: { scale: 2 },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
  }).from(document.getElementById('doc-body')).save();
}
<\/script>
</body></html>`;
}
function openLeaveForm(id) {
  const l = (DB.leaves || []).find(x => x.id === id);
  if (!l) return;
  if (!l.docNo) { l.docNo = genDocNo(l.createdAt); save(true); }   // 기능 추가 전 신청건 소급 부여
  const w = window.open('', '_blank');
  if (!w) { alert('팝업이 차단되었습니다. 브라우저 팝업 차단을 해제한 뒤 다시 시도해주세요.'); return; }
  w.document.write(leaveFormHtml(l));
  w.document.close();
}

/* ───────────────────────── 9. 팀 캘린더 ───────────────────────── */
let CAL_Y = new Date().getFullYear(), CAL_M = new Date().getMonth();
function calMove(d) {
  CAL_M += d;
  if (CAL_M < 0) { CAL_M = 11; CAL_Y--; } else if (CAL_M > 11) { CAL_M = 0; CAL_Y++; }
  renderCalendar();
}
function renderCalendar() {
  $('cal-title').textContent = `${CAL_Y}년 ${CAL_M + 1}월`;
  $('cal-dow').innerHTML = ['일', '월', '화', '수', '목', '금', '토']
    .map((d, i) => `<div class="cal-dow${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}">${d}</div>`).join('');
  const first = new Date(CAL_Y, CAL_M, 1), startDow = first.getDay();
  const daysInMonth = new Date(CAL_Y, CAL_M + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  const approved = (DB.leaves || []).filter(l => l.status === '승인');
  const tday = today();
  const PUB = holidaysOf(CAL_Y).map;
  $('cal-grid').innerHTML = cells.map((d, idx) => {
    if (!d) return `<div class="cal-cell other"></div>`;
    const dateStr = `${CAL_Y}-${pad(CAL_M + 1)}-${pad(d)}`;
    const dow = idx % 7;                                  // 한 줄이 일요일부터 7칸이라 칸 번호로 요일을 안다
    const pub = PUB[dateStr] || '';                       // 법정 공휴일
    const cmp = pub ? '' : companyHolidayName(dateStr);   // 회사 자체 휴무일(법정 공휴일과 겹치면 법정 공휴일만 보여준다)
    const hol = pub || cmp;
    const off = dow === 0 || dow === 6 || !!hol;
    /* 휴가는 근무일에만 표시 — 주말·휴일에 이름이 붙으면 그날도 쉬는 것처럼 보인다 */
    const hits = off ? [] : approved.filter(l => dateStr >= l.startDate && dateStr <= l.endDate);
    const cls = (dateStr === tday ? ' today' : '') + (pub ? ' hol' : cmp ? ' cmp' : '') + (dow === 0 ? ' sun' : dow === 6 ? ' sat' : '');
    return `<div class="cal-cell${cls}">
      <div class="d">${d}</div>
      ${hol ? `<span class="cal-hol${cmp ? ' cmp' : ''}" title="${esc(hol)}${cmp ? ' (회사 휴무)' : ''}">${esc(hol)}</span>` : ''}
      ${hits.map(l => `<span class="cal-tag" title="${esc(l.requesterDept || '')} ${esc(l.requesterTitle || '')} ${esc(l.requesterName)} ${esc(l.type)}">${l.requesterDept ? esc(l.requesterDept) + ' · ' : ''}${esc(l.requesterName)}${l.requesterTitle ? ' ' + esc(l.requesterTitle) : ''}${HALF_TYPES.includes(l.type) ? '(' + esc(l.type.slice(0, 2)) + ')' : ''}</span>`).join('')}
    </div>`;
  }).join('');
  /* 이번 달 휴일 목록(좁은 화면에서는 칸 안 이름이 잘리므로) + 예상 계산 안내 */
  const H = holidaysOf(CAL_Y), ym = `${CAL_Y}-${pad(CAL_M + 1)}`;
  const items = Object.keys(H.map).filter(k => k.slice(0, 7) === ym).map(k => ({ k: k, t: H.map[k] }));
  Object.keys(cmpMap()).filter(k => k.slice(0, 7) === ym && !H.map[k]).forEach(k => items.push({ k: k, t: cmpMap()[k] + ' (회사)' }));
  items.sort((a, b) => a.k.localeCompare(b.k));
  $('cal-note').innerHTML = (items.length
      ? '<b>이번 달 휴일</b> ' + items.map(x => `${+x.k.slice(8)}일 ${esc(x.t)}`).join(' · ')
      : '이번 달에는 휴일이 없습니다.')
    + (H.estimated ? `<span class="est">※ ${CAL_Y}년 공휴일은 법정 기준으로 계산한 예상입니다. 임시공휴일은 포함되지 않았습니다.${H.noLunar ? ' (음력 명절은 반영되지 않았습니다)' : ''}</span>` : '');
}

/* ───────────────────────── 10. 승인 관리 ───────────────────────── */
function renderApprovals() {
  const pending = (DB.leaves || []).filter(l => l.status === '대기').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  $('pending-body').innerHTML = pending.length ? pending.map(l => `
    <tr>
      <td>${esc(l.requesterName)}</td>
      <td>${esc(l.requesterDept || '-')}</td>
      <td>${esc(l.requesterTitle || '-')}</td>
      <td>${esc(l.type)}</td>
      <td>${fmtDate(l.startDate)}${l.endDate !== l.startDate ? ' ~ ' + fmtDate(l.endDate) : ''}</td>
      <td>${num(l.days)}일</td>
      <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.reason || '-')}</td>
      <td>${fmtDate(isoDay(l.createdAt))}</td>
      <td>
        <button class="btn btn-sm btn-success" onclick="decideLeave('${jsq(l.id)}','승인')">승인</button>
        <button class="btn btn-sm btn-outline-danger" onclick="decideLeave('${jsq(l.id)}','반려')">반려</button>
      </td>
    </tr>`).join('') : `<tr><td colspan="9" class="empty-ul">대기중인 신청이 없습니다</td></tr>`;

  const decided = (DB.leaves || []).filter(l => l.status !== '대기').sort((a, b) => (b.decidedAt || '').localeCompare(a.decidedAt || '')).slice(0, 50);
  $('decided-body').innerHTML = decided.length ? decided.map(l => `
    <tr>
      <td>${esc(l.requesterName)}</td>
      <td>${esc(l.requesterDept || '-')}</td>
      <td>${esc(l.requesterTitle || '-')}</td>
      <td>${esc(l.type)}</td>
      <td>${fmtDate(l.startDate)}${l.endDate !== l.startDate ? ' ~ ' + fmtDate(l.endDate) : ''}</td>
      <td>${num(l.days)}일</td>
      <td>${stBadge(l.status)}</td>
      <td>${esc(l.decidedBy || '-')}</td>
      <td>${fmtDate(isoDay(l.decidedAt))}</td>
      <td style="white-space:nowrap">
        <button class="btn btn-sm btn-outline-secondary" onclick="openLeaveForm('${jsq(l.id)}')" title="신청서 보기/인쇄"><i class="bi bi-printer"></i></button>
        <button class="btn btn-sm btn-outline-warning" onclick="undecideLeave('${jsq(l.id)}')" title="대기중으로 되돌리기">결정 취소</button>
      </td>
    </tr>`).join('') : `<tr><td colspan="10" class="empty-ul">처리 이력이 없습니다</td></tr>`;
}
function decideLeave(id, decision) {
  if (!isAdmin()) return;
  const row = (DB.leaves || []).find(l => l.id === id);
  if (!row) return;
  let reason = '';
  if (decision === '반려') {
    const ans = prompt('반려 사유를 입력해주세요(선택):');
    if (ans === null) return;                 // 취소를 누르면 반려하지 않는다
    reason = ans.trim();
  }
  row.status = decision; row.decidedBy = ME.display_name || ME.email; row.decidedTitle = ME.job_title || ''; row.decidedByEmail = ME.email || '';
  row.decidedAt = new Date().toISOString(); row.rejectReason = reason;
  save();
  notifyRequesterOfDecision(row);
  renderApprovals(); renderDashboard();
}
/* 잘못 승인/반려한 건을 대기 상태로 되돌린다.
   승인 취소 시 잔여 연차·팀 캘린더는 status==='승인' 필터를 쓰므로 자동으로 반영됨. */
function undecideLeave(id) {
  if (!isAdmin()) return;
  const row = (DB.leaves || []).find(l => l.id === id);
  if (!row) return;
  if (!confirm(`${row.requesterName}님의 ${row.type} 신청(${row.status})을 대기중으로 되돌릴까요?`)) return;
  row.status = '대기'; row.decidedBy = ''; row.decidedTitle = ''; row.decidedByEmail = ''; row.decidedAt = ''; row.rejectReason = '';
  save();
  renderApprovals(); renderDashboard();
}

/* ───────────────────────── 11. 직원 관리 ───────────────────────── */
function renderEmployees() {
  const rows = (PROFILES || []).slice().sort((a, b) => String(a.display_name || '').localeCompare(String(b.display_name || '')));
  $('emp-body').innerHTML = rows.length ? rows.map(p => {
    const remain = p.hire_date ? remainingDays(p) : null;
    return `<tr>
      <td>${esc(p.display_name || '-')}</td>
      <td>${esc(p.department || '-')}</td>
      <td>${esc(p.job_title || '-')}</td>
      <td>${esc(p.phone || '-')}</td>
      <td>${esc(p.email || '-')}</td>
      <td>${p.role === 'admin' ? '<span class="badge-admin">관리자</span>' : '일반'}</td>
      <td>${p.hire_date ? fmtDate(p.hire_date) : '<span style="color:#cbd5e1">미등록</span>'}</td>
      <td>${remain == null ? '-' : remain + '일'}</td>
      <td>${num(p.adjust_days) >= 0 ? '+' : ''}${num(p.adjust_days)}</td>
      <td>${p.active === false ? '<span class="badge-st no">차단</span>' : '<span class="badge-st ok">활성</span>'}</td>
      <td><button class="btn btn-sm btn-outline-secondary" onclick="openEmpModal('${jsq(p.id)}')"><i class="bi bi-pencil"></i></button></td>
    </tr>`;
  }).join('') : `<tr><td colspan="11" class="empty-ul">직원이 없습니다</td></tr>`;
}
function openEmpModal(id) {
  const p = PROFILES.find(x => x.id === id); if (!p) return;
  $('em-id').value = p.id;
  $('em-email').textContent = p.email || '';
  $('em-name').value = p.display_name || '';
  $('em-dept').value = p.department || '';
  $('em-title').value = p.job_title || '';
  $('em-phone').value = p.phone || '';
  $('em-hire').value = p.hire_date || '';
  $('em-adjust').value = num(p.adjust_days);
  $('em-role').value = p.role === 'admin' ? 'admin' : 'user';
  $('em-active').checked = p.active !== false;
  new bootstrap.Modal($('modal-emp')).show();
}
async function saveEmp() {
  const id = $('em-id').value;
  const p = PROFILES.find(x => x.id === id);
  const name = $('em-name').value.trim();
  const patch = {
    display_name: name || (p.email || '').split('@')[0],
    department: $('em-dept').value.trim(),
    job_title: $('em-title').value.trim(),
    phone: $('em-phone').value.trim(),
    hire_date: $('em-hire').value || null,
    adjust_days: num($('em-adjust').value),
    role: $('em-role').value,
    active: $('em-active').checked
  };
  /* 본인 계정의 관리자 권한을 내리거나 차단하면 아무도 이 화면을 쓸 수 없게 될 수 있다 */
  if (id === ME.id && (patch.role !== 'admin' || !patch.active)) {
    return alert('본인 계정의 관리자 권한을 해제하거나 계정을 차단할 수 없습니다.' + NL + '다른 관리자 계정으로 변경해주세요.');
  }
  if (isRemote()) {
    syncing(true);
    /* .select() 로 실제 바뀐 행을 돌려받는다 — 권한 때문에 0건이 바뀌어도 오류가 안 나서 '저장되었습니다'만 뜨는 것을 막는다 */
    const { data: changed, error } = await SB.from('ul_profiles').update(patch).eq('id', id).select('id');
    syncing(false);
    if (error) { toast('저장 실패: ' + error.message); return; }
    if (!changed || !changed.length) { toast('저장되지 않았습니다 (권한을 확인해주세요)'); return; }
    Object.assign(p, patch);
  } else {
    Object.assign(p, patch);
    save(true);
  }
  if (id === ME.id) { Object.assign(ME, patch); $('account-box').innerHTML = accountBoxHtml(); }
  bootstrap.Modal.getInstance($('modal-emp')).hide();
  renderEmployees();
  toast('저장되었습니다');
}

/* ───────────────────────── 11-1. 회사 휴무일 (관리자) ─────────────────────────
   창립기념일·여름휴가처럼 회사가 정한 휴무일을 관리자가 등록한다. 법정 공휴일과 같이 '쉬는 날'로 취급되어
   팀 캘린더에 표시되고 연차 일수에서 빠진다. 한 번에 기간(시작~종료)으로 넣으면 날짜마다 한 건씩 저장하되
   같은 group 으로 묶어 목록에서는 한 줄로 보여주고 한 번에 지운다.
   주말·법정 공휴일·이미 등록된 날은 이미 쉬는 날이라 건너뛴다. */
function addCompanyHoliday() {
  if (!isAdmin()) return;
  const s = $('ch-start').value, e = $('ch-end').value || s, name = $('ch-name').value.trim();
  if (!s) return alert('시작일을 입력해주세요.');
  if (e < s) return alert('종료일이 시작일보다 빠를 수 없습니다.');
  if (!name) return alert('이름을 입력해주세요.');
  const a = parseD(s), b = parseD(e);
  if ((b - a) / 86400000 > 62) return alert('한 번에 약 2개월(62일)까지만 등록할 수 있습니다.');
  const group = uid(), rows = [], skipped = [], iso = new Date().toISOString(), by = ME.display_name || ME.email;
  for (let d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) {
    const k = ymd(d), wd = d.getDay();
    if (wd === 0 || wd === 6 || publicHolidayName(k) || companyHolidayName(k)) { skipped.push(k); continue; }
    rows.push({ id: uid() + rows.length, date: k, name: name, group: group, by: by, createdAt: iso });
  }
  if (!rows.length) return alert('등록할 날이 없습니다.\n선택한 기간이 모두 주말·공휴일이거나 이미 등록된 휴무일입니다.');
  DB.holidays = (DB.holidays || []).concat(rows);
  CMP_MAP = null;
  save(true);
  $('ch-start').value = ''; $('ch-end').value = ''; $('ch-name').value = '';
  renderCompanyHolidays();
  toast(rows.length + '일 등록되었습니다' + (skipped.length ? ' (주말·공휴일 등 ' + skipped.length + '일 제외)' : ''));
  /* 이미 신청된 연차의 일수는 자동으로 바뀌지 않는다 — 관리자가 알 수 있게 알려준다 */
  const hit = (DB.leaves || []).filter(l => l.status !== '반려' && rows.some(r => r.date >= l.startDate && r.date <= l.endDate)).length;
  if (hit) alert('이 기간에 이미 신청된 연차가 ' + hit + '건 있습니다.\n이미 신청된 건의 일수는 자동으로 바뀌지 않습니다.\n필요하면 직원 관리의 "수동조정"으로 맞춰주세요.');
}
function removeCompanyHoliday(key) {
  if (!isAdmin()) return;
  const rows = (DB.holidays || []).filter(h => (h.group || h.id) === key);
  if (!rows.length) return;
  const dates = rows.map(h => h.date).sort();
  if (!confirm('"' + rows[0].name + '" (' + fmtDate(dates[0]) + (dates.length > 1 ? ' ~ ' + fmtDate(dates[dates.length - 1]) : '') + ') 휴무일을 삭제할까요?\n삭제해도 이미 신청된 연차의 일수는 바뀌지 않습니다.')) return;
  DB.holidays = DB.holidays.filter(h => (h.group || h.id) !== key);
  CMP_MAP = null;
  save(true);
  renderCompanyHolidays();
  toast('삭제되었습니다');
}
function renderCompanyHolidays() {
  if (!isAdmin()) return;
  const rows = (DB.holidays || []).slice().sort((x, y) => String(x.date).localeCompare(String(y.date)));
  const groups = [], byKey = {};
  rows.forEach(h => {
    const k = h.group || h.id;
    const g = byKey[k] || (byKey[k] = { key: k, name: h.name, by: h.by, dates: [] });
    if (g.dates.length === 0) groups.push(g);
    g.dates.push(h.date);
  });
  const td = today();
  $('ch-body').innerHTML = groups.length ? groups.map(g => {
    const a = g.dates[0], b = g.dates[g.dates.length - 1];
    return '<tr' + (b < td ? ' style="opacity:.55"' : '') + '><td>' + fmtDate(a) + (b !== a ? ' ~ ' + fmtDate(b) : '') + '</td>'
      + '<td>' + esc(g.name) + '</td><td>' + g.dates.length + '일</td><td>' + esc(g.by || '-') + '</td>'
      + '<td><button class="btn btn-sm btn-outline-danger" onclick="removeCompanyHoliday(\'' + jsq(g.key) + '\')">삭제</button></td></tr>';
  }).join('') : '<tr><td colspan="5" class="empty-ul">등록된 회사 휴무일이 없습니다</td></tr>';
  const miss = MISSING.has('holidays');
  $('ch-warn').style.display = miss ? '' : 'none';
}

/* ───────────────────────── 12. 자동 최신화 ───────────────────────── */
async function checkVersion() {
  if (location.protocol === 'file:') return;
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    if (!j || !j.version || j.version === APP_VERSION) return;
    $('update-bar').classList.add('on');
  } catch (e) {}
}
function applyUpdate() { location.reload(); }
setInterval(checkVersion, 10 * 60 * 1000);

/* ───────────────────────── 13. 부팅 ───────────────────────── */
(async function boot() {
  const hasCfg = CFG.SUPABASE_URL && CFG.SUPABASE_KEY;
  if (hasCfg && window.supabase) {
    MODE = 'remote';
    SB = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY);
    let session = null;
    try { session = (await SB.auth.getSession()).data.session; } catch (e) {}
    if (!session) { showLogin(); return; }
    await afterLogin(session);
    return;
  }
  if (hasCfg && !window.supabase) {
    alert('Supabase 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인해주세요.\n우선 테스트 모드로 실행합니다.');
  }
  MODE = 'local';
  loadLocal();
  startApp();
})();
