/* AI 비서실 — 대시보드 로직
 *
 * 비밀값 없음: 여기에는 Google 클라이언트 ID와 릴레이 주소(config.js)만 쓰고,
 * 세션 토큰은 sessionStorage에만 보관합니다.
 */
(function () {
  'use strict';

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var RELAY_URL = String(CONFIG.RELAY_URL || '').replace(/\/+$/, '');
  var GOOGLE_CLIENT_ID = String(CONFIG.GOOGLE_CLIENT_ID || '').trim();

  var TOKEN_KEY = 'ai_office_token';
  var EMAIL_KEY = 'ai_office_email';
  var TURNS_KEY = 'ai_office_meeting_turns';
  var TURNS3_KEY = 'ai_office_meeting_turns_three';

  // 2인 회의는 4·6·8턴, 3인 합동 회의는 6턴(각 2발언)·9턴(각 3발언).
  var PARTY_TURNS = { two: [4, 6, 8], three: [6, 9] };
  var PARTICIPANTS = {
    two: ['agent-room', 'pickle'],
    three: ['agent-room', 'pickle', 'keyring']
  };

  var OFFICE_POLL_MS = 25000;
  var ROOM_POLL_MS = 28000;

  var GOOGLE_SCRIPT_TIMEOUT_MS = 8000;

  var state = {
    token: null,
    email: null,
    tab: 'office',
    target: 'muse',
    mode: 'single',
    audience: 'pickle',
    party: 'two',
    turnsTwo: 4,
    turnsThree: 6,
    filter: 'all',
    feed: [],
    tidyCut: null,
    syncing: false,
    offline: false,
    sendingOffice: false,
    sendingRoom: false,
    acking: {}
  };

  var timers = { office: null, room: null, google: null };
  var googleReady = false;

  /* ------------------------------------------------------------------ DOM */
  function $(id) { return document.getElementById(id); }

  var dom = {};

  function cacheDom() {
    dom.boot = $('boot');
    dom.login = $('login-view');
    dom.loginError = $('login-error');
    dom.configWarning = $('config-warning');
    dom.googleButton = $('google-button');
    dom.app = $('app-view');
    dom.who = $('who');
    dom.logout = $('logout');
    dom.tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
    dom.panels = { office: $('tab-office'), room: $('tab-room') };
    dom.targetSelect = $('target-select');
    dom.segments = Array.prototype.slice.call(document.querySelectorAll('.segment'));
    dom.officeForm = $('office-form');
    dom.officeInput = $('office-input');
    dom.officeList = $('office-list');
    dom.roomFeed = $('room-feed');
    dom.roomStatus = $('room-status');
    dom.roomDot = $('room-dot');
    dom.modeRow = $('mode-row');
    dom.modes = Array.prototype.slice.call(document.querySelectorAll('.mode'));
    dom.audienceRow = $('audience-row');
    dom.audienceButtons = Array.prototype.slice.call(document.querySelectorAll('.choice[data-audience]'));
    dom.partyRow = $('party-row');
    dom.partyButtons = Array.prototype.slice.call(document.querySelectorAll('.choice[data-party]'));
    dom.turnPillsTwo = $('turn-pills-two');
    dom.turnPillsThree = $('turn-pills-three');
    dom.pills = Array.prototype.slice.call(document.querySelectorAll('.pill'));
    dom.filterChips = Array.prototype.slice.call(document.querySelectorAll('.filter-chip'));
    dom.roomForm = $('room-form');
    dom.roomInput = $('room-input');
    dom.roomHint = $('room-hint');
    dom.tidy = $('tidy');
    dom.restore = $('restore');
    dom.toast = $('toast');
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /* --------------------------------------------------------------- helpers */
  function displaySource(source) {
    if (source === 'pickle') return '피클AI';
    if (source === 'keyring') return '키링AI';
    return '메타 뮤즈';
  }

  function avatarClass(source) {
    if (source === 'pickle') return 'avatar avatar--pickle';
    if (source === 'keyring') return 'avatar avatar--keyring';
    return 'avatar avatar--muse';
  }

  function avatarLabel(source) {
    if (source === 'pickle') return '피';
    if (source === 'keyring') return '🐰';
    return '뮤';
  }

  function msgClass(source) {
    if (source === 'pickle') return 'msg--pickle';
    if (source === 'keyring') return 'msg--keyring';
    return 'msg--muse';
  }

  function chipClass(source) {
    if (source === 'pickle') return 'pickle';
    if (source === 'keyring') return 'keyring';
    return 'muse';
  }

  function participantsFor(party) {
    return (PARTICIPANTS[party] || PARTICIPANTS.two).slice();
  }

  // 1회 질문의 `web`은 뮤즈 쪽으로 묶어 필터한다.
  function filterSource(source) {
    return source === 'web' ? 'agent-room' : source;
  }

  function currentTurns() {
    return state.party === 'three' ? state.turnsThree : state.turnsTwo;
  }

  function formatTime(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  }

  function stripMeetingHeader(text) {
    return String(text || '').replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*(주제\s*[:：])?\s*/, '');
  }

  function toast(message) {
    if (!dom.toast) return;
    dom.toast.textContent = message;
    dom.toast.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { dom.toast.hidden = true; }, 2600);
  }

  function isValidConfig() {
    var relayOk = Boolean(RELAY_URL) && !/your-relay|example\.com/i.test(RELAY_URL);
    var clientOk = Boolean(GOOGLE_CLIENT_ID) && !/YOUR_GOOGLE_CLIENT_ID/i.test(GOOGLE_CLIENT_ID);
    return relayOk && clientOk;
  }

  /* -------------------------------------------------------------------- API */
  function normalizeError(payload, status) {
    if (!payload) return '요청에 실패했어요. (' + status + ')';
    var detail = payload.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) {
      return detail.map(function (entry) { return entry.msg || '입력값을 확인해 주세요.'; }).join(' / ');
    }
    return '요청에 실패했어요. (' + status + ')';
  }

  function api(path, options) {
    options = options || {};
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, options.timeout || 45000);
    var headers = { Accept: 'application/json' };
    if (options.body) headers['Content-Type'] = 'application/json';
    if (state.token) headers.Authorization = 'Bearer ' + state.token;

    return fetch(RELAY_URL + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
      mode: 'cors',
      cache: 'no-store'
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (payload) {
        if (response.status === 401) {
          logout('세션이 만료되었어요. 다시 로그인해 주세요.');
          var error = new Error('unauthorized');
          error.code = 'unauthorized';
          throw error;
        }
        if (!response.ok) {
          var failure = new Error(normalizeError(payload, response.status));
          failure.status = response.status;
          throw failure;
        }
        return payload;
      });
    }).finally(function () {
      clearTimeout(timeout);
    });
  }

  /* ----------------------------------------------------------------- 로그인 */
  function showLogin(message) {
    if (dom.boot) dom.boot.hidden = true;
    if (dom.app) dom.app.hidden = true;
    if (dom.login) dom.login.hidden = false;
    if (dom.loginError) {
      dom.loginError.textContent = message || '';
      dom.loginError.hidden = !message;
    }
  }

  function handleCredentialResponse(response) {
    if (!response || !response.credential) {
      showLogin('Google 로그인 응답을 받지 못했어요. 다시 시도해 주세요.');
      return;
    }
    if (dom.loginError) dom.loginError.hidden = true;
    api('/api/auth/google', {
      method: 'POST',
      body: { credential: response.credential }
    }).then(function (data) {
      sessionStorage.setItem(TOKEN_KEY, data.token);
      sessionStorage.setItem(EMAIL_KEY, data.email || '');
      enterApp(data.email || '');
    }).catch(function (error) {
      if (error.code === 'unauthorized') return;
      showLogin(error.message || '로그인에 실패했어요.');
    });
  }

  function initGoogle() {
    if (googleReady) return true;
    if (!window.google || !window.google.accounts || !window.google.accounts.id) return false;
    googleReady = true;
    clearTimeout(timers.google);
    if (dom.configWarning) dom.configWarning.hidden = true;
    try {
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: handleCredentialResponse,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: 'popup'
      });
      if (dom.googleButton) {
        dom.googleButton.innerHTML = '';
        window.google.accounts.id.renderButton(dom.googleButton, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          logo_alignment: 'left',
          width: 300
        });
      }
    } catch (err) {
      showLogin('Google 로그인을 초기화하지 못했어요. 새로고침해 주세요.');
    }
    return true;
  }

  window.onGoogleLibraryLoad = function () { initGoogle(); };

  function startGoogle() {
    if (!isValidConfig()) {
      if (dom.configWarning) dom.configWarning.hidden = false;
      if (dom.googleButton) dom.googleButton.hidden = true;
      return;
    }
    if (initGoogle()) return;
    timers.google = setTimeout(function () {
      if (!initGoogle() && dom.googleButton && !dom.googleButton.childElementCount) {
        var fallback = el('button', 'google-fallback', 'Google 로그인 다시 불러오기');
        fallback.type = 'button';
        fallback.addEventListener('click', function () { window.location.reload(); });
        dom.googleButton.appendChild(fallback);
      }
    }, GOOGLE_SCRIPT_TIMEOUT_MS);
  }

  function enterApp(email) {
    state.token = sessionStorage.getItem(TOKEN_KEY) || '';
    state.email = email || sessionStorage.getItem(EMAIL_KEY) || '';
    if (!state.token) { showLogin(''); return; }

    var savedTurns = parseInt(sessionStorage.getItem(TURNS_KEY) || '', 10);
    if (PARTY_TURNS.two.indexOf(savedTurns) >= 0) state.turnsTwo = savedTurns;
    var savedTurnsThree = parseInt(sessionStorage.getItem(TURNS3_KEY) || '', 10);
    if (PARTY_TURNS.three.indexOf(savedTurnsThree) >= 0) state.turnsThree = savedTurnsThree;

    if (dom.boot) dom.boot.hidden = true;
    if (dom.login) dom.login.hidden = true;
    if (dom.app) dom.app.hidden = false;
    if (dom.who) dom.who.textContent = state.email;

    applyMode();
    applyTurns();
    applyFilter();
    switchTab('office');
    syncFeed();
    startTimers();
  }

  function logout(message) {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
    state.token = null;
    state.feed = [];
    stopTimers();
    if (dom.app) dom.app.hidden = true;
    if (dom.roomFeed) dom.roomFeed.innerHTML = '';
    if (dom.officeList) dom.officeList.innerHTML = '';
    googleReady = false;
    showLogin(message || '');
    startGoogle();
  }

  function startTimers() {
    stopTimers();
    timers.office = setInterval(syncFeed, OFFICE_POLL_MS);
    timers.room = setInterval(syncFeed, ROOM_POLL_MS);
  }

  function stopTimers() {
    clearInterval(timers.office);
    clearInterval(timers.room);
    timers.office = null;
    timers.room = null;
  }

  /* ------------------------------------------------------------------- 동기화 */
  function syncFeed() {
    if (!state.token || state.syncing) return Promise.resolve();
    state.syncing = true;
    return api('/api/agent-chat/feed?limit=200').then(function (data) {
      state.feed = Array.isArray(data.items) ? data.items : [];
      if (state.offline) {
        state.offline = false;
        toast('다시 연결됐어요.');
      }
      renderAll();
    }).catch(function (error) {
      if (error.code === 'unauthorized') return;
      if (!state.offline) {
        state.offline = true;
        toast('서버에 연결하지 못했어요. 잠시 후 다시 시도합니다.');
      }
    }).finally(function () {
      state.syncing = false;
    });
  }

  function renderAll() {
    renderOffice();
    renderRoom();
  }

  /* --------------------------------------------------------------- 비서실 지시 */
  function renderOffice() {
    var list = dom.officeList;
    if (!list) return;

    // 1회 질문(회의가 아닌 지시)은 세션이 바뀌어도 남도록 피드에서 그립니다.
    var items = state.feed.filter(function (item) {
      return !item.meeting_id;
    }).sort(function (a, b) {
      return (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0);
    }).slice(0, 20);

    if (!items.length) {
      list.innerHTML = '';
      list.appendChild(el('p', 'empty', '아직 보낸 지시가 없어요. 위에서 첫 지시를 보내 보세요.'));
      return;
    }

    list.innerHTML = '';
    items.forEach(function (item) {
      list.appendChild(officeCard(item));
      if (item.status === 'done' && !item.acked && !state.acking[item.id]) {
        ackItem(item);
      }
    });
  }

  function officeCard(item) {
    var card = el('article', 'office-card');
    var header = el('header');

    var target = el('span', 'target-chip ' + chipClass(item.source),
      displaySource(item.source));
    header.appendChild(target);
    header.appendChild(el('time', '', formatTime(item.created_at)));

    var status;
    if (item.status === 'pending') {
      status = el('span', 'status status--pending');
      status.appendChild(el('span', 'status-dot'));
      status.appendChild(document.createTextNode('답변 대기 중'));
    } else if (item.acked) {
      status = el('span', 'status status--acked', '확인함');
    } else {
      status = el('span', 'status status--done', '답변 도착');
    }
    header.appendChild(status);
    card.appendChild(header);

    card.appendChild(el('p', 'q', stripMeetingHeader(item.message)));

    if (item.status === 'pending') {
      card.appendChild(el('div', 'a pending', '아직 답변이 없어요. 25초마다 새 답변을 확인하고 있어요.'));
    } else {
      card.appendChild(el('div', 'a', item.reply || ''));
    }
    return card;
  }

  function ackItem(item) {
    state.acking[item.id] = true;
    api('/api/muse-chat/ack', { method: 'POST', body: { id: item.id } }).then(function () {
      item.acked = true;
      renderOffice();
    }).catch(function (error) {
      if (error.code !== 'unauthorized') {
        // 다음 폴링에서 다시 시도합니다.
      }
    }).finally(function () {
      delete state.acking[item.id];
    });
  }

  function sendOffice(event) {
    event.preventDefault();
    var text = (dom.officeInput.value || '').trim();
    if (!text) { dom.officeInput.focus(); return; }
    if (state.sendingOffice) return;

    state.sendingOffice = true;
    var button = dom.officeForm.querySelector('.send-button');
    if (button) button.disabled = true;

    api('/api/muse-chat/send', {
      method: 'POST',
      body: { message: text, target: state.target, meeting_turns: 1 }
    }).then(function () {
      dom.officeInput.value = '';
      toast(displaySource(state.target === 'muse' ? 'agent-room' : state.target) + '에게 보냈어요.');
      return syncFeed();
    }).catch(function (error) {
      if (error.code !== 'unauthorized') toast(error.message || '보내지 못했어요.');
    }).finally(function () {
      state.sendingOffice = false;
      if (button) button.disabled = false;
    });
  }

  /* ----------------------------------------------------------- 에이전트 채팅방 */
  function userMessage(text, iso, badgeText) {
    var msg = el('div', 'msg msg--me');
    msg.appendChild(el('div', 'avatar avatar--me', '나'));
    var wrap = el('div', 'bubble-wrap');
    var meta = el('div', 'meta');
    meta.appendChild(el('span', 'name', '나'));
    if (badgeText) meta.appendChild(el('span', 'badge', badgeText));
    meta.appendChild(el('span', '', formatTime(iso)));
    wrap.appendChild(meta);
    wrap.appendChild(el('div', 'bubble', text));
    msg.appendChild(wrap);
    return msg;
  }

  function replyMessage(text, iso, source, badgeText) {
    var msg = el('div', 'msg ' + msgClass(source));
    msg.appendChild(el('div', avatarClass(source), avatarLabel(source)));
    var wrap = el('div', 'bubble-wrap');
    var meta = el('div', 'meta');
    meta.appendChild(el('span', 'name', displaySource(source)));
    if (badgeText) meta.appendChild(el('span', 'badge', badgeText));
    meta.appendChild(el('span', '', formatTime(iso)));
    wrap.appendChild(meta);
    wrap.appendChild(el('div', 'bubble', text));
    msg.appendChild(wrap);
    return msg;
  }

  function centerBadge(text, extraClass) {
    var wrap = el('div', 'center-badge' + (extraClass ? ' ' + extraClass : ''));
    wrap.appendChild(el('span', '', text));
    return wrap;
  }

  function rosterBadge(item) {
    var roster = Array.isArray(item.participants) && item.participants.length
      ? item.participants
      : PARTICIPANTS.two;
    var names = roster.map(displaySource).join(' → ');
    var label = roster.length > 2 ? '🐰 3인 합동 회의' : '🤝 2인 회의';
    return centerBadge(label + ' · ' + names + ' · ' + item.max_turns + '턴', 'start');
  }

  function feedItemNodes(item) {
    var nodes = [];
    var isMeeting = Boolean(item.meeting_id);
    var turn = item.turn_index || null;
    var badgeText = isMeeting && turn ? '회의 ' + turn + '/' + item.max_turns : null;

    if (isMeeting && turn === 1) {
      nodes.push(rosterBadge(item));
      nodes.push(userMessage(item.topic || stripMeetingHeader(item.message), item.created_at, badgeText));
    } else if (isMeeting && turn >= 2) {
      var waiting = item.status === 'pending';
      nodes.push(centerBadge('회의 ' + turn + '/' + item.max_turns + ' · ' +
        displaySource(item.source) + (waiting ? '에게 전달 중' : ' 발언')));
    } else {
      nodes.push(userMessage(item.message, item.created_at, null));
    }

    if (item.reply) {
      nodes.push(replyMessage(item.reply, item.replied_at || item.created_at, item.source, badgeText));
    }

    if (isMeeting && item.status === 'done' && item.turns_left === 0) {
      nodes.push(centerBadge('🏁 회의 ' + turn + '/' + item.max_turns + ' 종료', 'finish'));
    }
    return nodes;
  }

  function renderRoom() {
    if (!dom.roomFeed) return;
    var feedEl = dom.roomFeed;
    var nearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 90;
    var cut = state.tidyCut;
    var items = state.feed.filter(function (item) {
      if (state.filter !== 'all' && filterSource(item.source) !== state.filter) return false;
      if (!cut) return true;
      var created = Date.parse(item.created_at || '');
      return isNaN(created) ? true : created >= cut;
    });

    feedEl.innerHTML = '';
    if (!items.length) {
      var empty = el('p', 'empty');
      empty.innerHTML = state.filter === 'all'
        ? '아직 대화가 없어요.<br>아래에서 1회 질문을 보내거나 자동 회의를 시작해 보세요.'
        : displaySource(state.filter) + '의 말풍선이 아직 없어요.<br>위에서 “전체”를 누르면 모두 보여요.';
      feedEl.appendChild(empty);
    } else {
      items.forEach(function (item) {
        feedItemNodes(item).forEach(function (node) { feedEl.appendChild(node); });
      });
    }
    updateRoomStatus();
    if (nearBottom) feedEl.scrollTop = feedEl.scrollHeight;
  }

  function updateRoomStatus() {
    var pending = state.feed.filter(function (item) { return item.status === 'pending'; });
    if (pending.length) {
      var next = pending[pending.length - 1];
      dom.roomStatus.textContent = '다음 답변을 기다려요 · ' + displaySource(next.source);
      dom.roomDot.classList.add('is-waiting');
      return;
    }
    dom.roomDot.classList.remove('is-waiting');
    var last = state.feed.length ? state.feed[state.feed.length - 1] : null;
    if (last && last.meeting_id && last.turns_left === 0 && last.status === 'done') {
      dom.roomStatus.textContent = '회의 ' + last.max_turns + '/' + last.max_turns + ' 종료';
    } else if (state.offline) {
      dom.roomStatus.textContent = '서버 연결을 기다리는 중';
    } else {
      dom.roomStatus.textContent = '대기 중';
    }
  }

  function sendRoom(event) {
    event.preventDefault();
    var text = (dom.roomInput.value || '').trim();
    if (!text) { dom.roomInput.focus(); return; }
    if (state.sendingRoom) return;

    var isMeeting = state.mode === 'meeting';
    var turns = currentTurns();
    var payload = isMeeting
      ? {
        message: text,
        target: 'muse',
        meeting_turns: turns,
        participants: participantsFor(state.party)
      }
      : { message: text, target: state.audience, meeting_turns: 1 };

    state.sendingRoom = true;
    var button = dom.roomForm.querySelector('.send-button');
    if (button) button.disabled = true;

    api('/api/muse-chat/send', { method: 'POST', body: payload }).then(function () {
      dom.roomInput.value = '';
      toast(isMeeting
        ? (state.party === 'three' ? '3인 합동 ' : '2인 ') + turns + '턴 회의를 시작했어요.'
        : displaySource(state.audience === 'muse' ? 'agent-room' : state.audience) + '에게 보냈어요.');
      state.tidyCut = null;
      syncTidyButton();
      return syncFeed();
    }).catch(function (error) {
      if (error.code !== 'unauthorized') toast(error.message || '보내지 못했어요.');
    }).finally(function () {
      state.sendingRoom = false;
      if (button) button.disabled = false;
    });
  }

  /* ------------------------------------------------------------- 화면 전환/설정 */
  function switchTab(tab) {
    state.tab = tab;
    dom.tabs.forEach(function (button) {
      var active = button.dataset.tab === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    Object.keys(dom.panels).forEach(function (key) {
      dom.panels[key].hidden = key !== tab;
    });
    if (tab === 'room') {
      dom.roomFeed.scrollTop = dom.roomFeed.scrollHeight;
      syncFeed();
    }
  }

  function applyMode() {
    dom.modes.forEach(function (button) {
      var active = button.dataset.mode === state.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    var isMeeting = state.mode === 'meeting';
    if (dom.audienceRow) dom.audienceRow.hidden = isMeeting;
    if (dom.partyRow) dom.partyRow.hidden = !isMeeting;
    if (dom.turnPillsTwo) dom.turnPillsTwo.hidden = !isMeeting || state.party !== 'two';
    if (dom.turnPillsThree) dom.turnPillsThree.hidden = !isMeeting || state.party !== 'three';
    applyTurns();
  }

  function hintText() {
    if (state.mode !== 'meeting') {
      return '1회 질문은 ' + displaySource(state.audience === 'muse' ? 'agent-room' : state.audience) +
        '에게 바로 전달돼요.';
    }
    var turns = currentTurns();
    if (state.party === 'three') {
      return '메타 뮤즈 → 피클AI → 키링AI 순서로 ' + turns + '턴 동안 돌아가며 답해요. 마지막 답변이 오면 끝나요.';
    }
    return '메타 뮤즈 → 피클AI 순서로 ' + turns + '턴 동안 번갈아 답해요. 마지막 답변이 오면 끝나요.';
  }

  function applyTurns() {
    var turns = currentTurns();
    dom.pills.forEach(function (button) {
      var active = Number(button.dataset.turns) === turns;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    dom.partyButtons.forEach(function (button) {
      var active = button.dataset.party === state.party;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    dom.audienceButtons.forEach(function (button) {
      var active = button.dataset.audience === state.audience;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    dom.roomInput.placeholder = state.mode === 'meeting'
      ? turns + '턴 회의 주제를 입력하세요'
      : displaySource(state.audience === 'muse' ? 'agent-room' : state.audience) + '에게 물어보기';
    dom.roomHint.textContent = hintText();
  }

  function applyFilter() {
    dom.filterChips.forEach(function (button) {
      var active = button.dataset.filter === state.filter;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }

  function syncTidyButton() {
    if (!dom.restore) return;
    dom.restore.hidden = !state.tidyCut;
  }

  function tidyRoom() {
    state.tidyCut = Date.now();
    syncTidyButton();
    renderRoom();
    toast('지금까지의 대화를 접었어요. 되돌리기로 복원할 수 있어요.');
  }

  function restoreRoom() {
    state.tidyCut = null;
    syncTidyButton();
    renderRoom();
    dom.roomFeed.scrollTop = dom.roomFeed.scrollHeight;
  }

  /* ---------------------------------------------------------------- 이벤트 */
  function bindEvents() {
    dom.logout.addEventListener('click', function () { logout(''); });

    dom.tabs.forEach(function (button) {
      button.addEventListener('click', function () { switchTab(button.dataset.tab); });
    });

    dom.segments.forEach(function (button) {
      button.addEventListener('click', function () {
        state.target = button.dataset.target;
        dom.segments.forEach(function (other) {
          var active = other === button;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-checked', active ? 'true' : 'false');
        });
      });
    });

    dom.modes.forEach(function (button) {
      button.addEventListener('click', function () {
        state.mode = button.dataset.mode;
        applyMode();
      });
    });

    dom.audienceButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        state.audience = button.dataset.audience;
        applyTurns();
      });
    });

    dom.partyButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        state.party = button.dataset.party === 'three' ? 'three' : 'two';
        applyMode();
      });
    });

    dom.filterChips.forEach(function (button) {
      button.addEventListener('click', function () {
        state.filter = button.dataset.filter || 'all';
        applyFilter();
        renderRoom();
      });
    });

    dom.pills.forEach(function (button) {
      button.addEventListener('click', function () {
        var turns = Number(button.dataset.turns) || 4;
        var isThree = button.parentNode && button.parentNode.id === 'turn-pills-three';
        if (isThree) {
          state.turnsThree = turns;
          sessionStorage.setItem(TURNS3_KEY, String(turns));
        } else {
          state.turnsTwo = turns;
          sessionStorage.setItem(TURNS_KEY, String(turns));
        }
        applyTurns();
      });
    });

    dom.officeForm.addEventListener('submit', sendOffice);
    dom.roomForm.addEventListener('submit', sendRoom);
    dom.tidy.addEventListener('click', tidyRoom);
    dom.restore.addEventListener('click', restoreRoom);

    [dom.officeInput, dom.roomInput].forEach(function (input) {
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          if (input === dom.officeInput) {
            if (typeof dom.officeForm.requestSubmit === 'function') dom.officeForm.requestSubmit();
            else dom.officeForm.dispatchEvent(new Event('submit', { cancelable: true }));
          } else {
            if (typeof dom.roomForm.requestSubmit === 'function') dom.roomForm.requestSubmit();
            else dom.roomForm.dispatchEvent(new Event('submit', { cancelable: true }));
          }
        }
      });
    });
  }

  /* ------------------------------------------------------------------ 부팅 */
  function boot() {
    cacheDom();
    if (!dom.app) return;
    bindEvents();

    // config.js가 아직 기본값이면 로그인 화면에서 안내만 합니다.
    if (!isValidConfig()) {
      showLogin('');
      if (dom.configWarning) dom.configWarning.hidden = false;
      if (dom.googleButton) dom.googleButton.hidden = true;
      return;
    }

    var token = sessionStorage.getItem(TOKEN_KEY);
    if (token) {
      enterApp(sessionStorage.getItem(EMAIL_KEY) || '');
      return;
    }
    showLogin('');
    startGoogle();
  }

  // 로그인 성공/테스트에서 쓸 수 있는 최소한의 바깥 인터페이스
  window.AIOffice = {
    enterApp: enterApp,
    logout: logout,
    handleCredentialResponse: handleCredentialResponse,
    syncFeed: syncFeed,
    switchTab: switchTab,
    state: state
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
