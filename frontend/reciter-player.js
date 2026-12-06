/**
 * reciter-player.js — Reciter Page UI Adapter over Unified NoorAudioManager
 * Noor Al-Quran — Delegates audio playback, mirrors, speed, volume, and loops cleanly.
 */

/* globals RECITER_ID, SURAHS, showToast */

'use strict';

const PlayerState = {
  surahNum: 0,
  ayahNum: 0,
  totalAyahs: 0,
  ayahData: [],
  ayahTimings: null,
};

let _playerSurahName,
  _playerSurahAr,
  _playerAyahInfo,
  _prevBtn,
  _nextBtn,
  _seekSliderP,
  _seekSliderB,
  _timeNow,
  _timeDur,
  _timeNowB,
  _timeDurB,
  _volSlider,
  _ayahList,
  _abar;

let _isInit = false;

function _mgr() {
  return typeof window !== 'undefined' ? window.NoorAudioManager : null;
}

function _getReciterId() {
  if (typeof window !== 'undefined' && window.RECITER_ID) return window.RECITER_ID;
  if (typeof RECITER_ID !== 'undefined' && RECITER_ID) return RECITER_ID;
  if (typeof window !== 'undefined' && window.location) {
    const p = new URLSearchParams(window.location.search);
    const idFromUrl = p.get('id');
    if (idFromUrl) return idFromUrl;
    const match = (window.location.pathname || '').match(/reciter-([a-z0-9_-]+)\.html/);
    if (match) {
      const slug = match[1];
      if (slug === 'alafasy') return 'mishary_alafasy';
      if (slug === 'yasser') return 'yasser_dosari';
      return slug.replace(/-/g, '_');
    }
  }
  return 'mishary_alafasy';
}

function _getAvailableSurahsSync() {
  if (typeof window !== 'undefined' && typeof window.getReciterAvailableSurahs === 'function') {
    return window.getReciterAvailableSurahs(_getReciterId());
  }
  return typeof SURAHS !== 'undefined' ? SURAHS : [];
}

function _initRefs() {
  _playerSurahName = document.getElementById('playerSurahName');
  _playerSurahAr = document.getElementById('playerSurahAr');
  _playerAyahInfo = document.getElementById('playerAyahInfo');
  _prevBtn = document.getElementById('prevBtn');
  _nextBtn = document.getElementById('nextBtn');
  _seekSliderP = document.getElementById('playerSeekSlider');
  _seekSliderB = document.getElementById('seekSlider');
  _timeNow = document.getElementById('playerTimeNow');
  _timeDur = document.getElementById('playerTimeDur');
  _timeNowB = document.getElementById('timeNow');
  _timeDurB = document.getElementById('timeDur');
  _volSlider = document.getElementById('volSlider');
  _ayahList = document.getElementById('ayahList');
  _abar = document.getElementById('abar');

  const mgr = _mgr();
  if (mgr) {
    mgr.init();
    if (_volSlider) _volSlider.value = String(Math.round(mgr.state.volume * 100));
  }
}

async function buildSurahGrid() {
  const grid = document.getElementById('surahGrid');
  if (!grid || typeof SURAHS === 'undefined') return;

  const availableSet = new Set(_getAvailableSurahsSync().map((s) => s.n));
  grid.innerHTML = '';
  const frag = document.createDocumentFragment();

  SURAHS.forEach((s) => {
    const isAvail = availableSet.has(s.n);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'surah-btn' + (isAvail ? '' : ' unavailable');
    btn.id = 'sb-' + s.n;
    btn.setAttribute('aria-label', `Surah ${s.n}: ${s.en}${isAvail ? '' : ' (Coming soon)'}`);

    const numEl = document.createElement('div');
    numEl.className = 'surah-num';
    numEl.textContent = String(s.n);
    const nameEl = document.createElement('div');
    nameEl.className = 'surah-name';
    nameEl.textContent = s.en;
    btn.append(numEl, nameEl);

    if (isAvail) {
      const badge = document.createElement('div');
      badge.className = 'playing-badge';
      badge.textContent = '▶ PLAYING';
      btn.appendChild(badge);
    } else {
      const soon = document.createElement('div');
      soon.className = 'surah-soon';
      soon.textContent = 'Soon · Скоро';
      btn.appendChild(soon);
    }

    btn.addEventListener('click', () => {
      if (!isAvail) {
        if (typeof showToast === 'function') {
          showToast('This surah has not been recorded by this reciter yet.', 'info');
        }
        return;
      }
      loadSurahAyahs(s.n, true);
    });
    frag.appendChild(btn);
  });
  grid.appendChild(frag);
}

function filterSurahs(q) {
  const lq = (q || '').toLowerCase().trim();
  document.querySelectorAll('.surah-btn').forEach((btn) => {
    btn.classList.toggle('hidden', !!lq && !btn.textContent.toLowerCase().includes(lq));
  });
}

function _setPlayerCollapsed(collapsed) {
  const playerBox = document.getElementById('playerBox');
  const reopenWrap = document.getElementById('reopenPlayerWrap');
  if (playerBox) playerBox.classList.toggle('is-collapsed', !!collapsed);
  if (reopenWrap) reopenWrap.classList.toggle('hidden', !collapsed);
}

async function loadSurahAyahs(n, autoPlay = true) {
  _setPlayerCollapsed(false);
  PlayerState.surahNum = n;
  PlayerState.ayahNum = 1;
  PlayerState.ayahData = [];
  PlayerState.ayahTimings = null;

  const s = (typeof SURAHS !== 'undefined' ? SURAHS : []).find((x) => x.n === n);
  if (_playerSurahName) _playerSurahName.textContent = s ? s.en : `Surah ${n}`;
  if (_playerSurahAr) _playerSurahAr.textContent = s ? s.ar : '';
  if (_playerAyahInfo) _playerAyahInfo.textContent = 'Loading verses…';
  const titleEl = document.getElementById('ayahPanelTitle');
  if (titleEl) titleEl.textContent = s ? `Surah ${n} — ${s.en}` : `Surah ${n}`;

  document.querySelectorAll('.surah-btn').forEach((b) => b.classList.remove('active'));
  const activeBtn = document.getElementById('sb-' + n);
  if (activeBtn) {
    activeBtn.classList.add('active');
    activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  _resetSliders();

  if (_ayahList) {
    _ayahList.innerHTML =
      '<div class="ayah-loading"><div class="ayah-spinner"></div><span>Loading Surah…</span></div>';
  }

  // Start staging/playing audio immediately via NoorAudioManager without waiting for text API!
  const mgr = _mgr();
  const recId = _getReciterId();
  if (mgr) {
    if (autoPlay) mgr.playSurah(n, recId);
    else mgr.stageSurah(n, recId);
  }

  let data = null;
  if (typeof window !== 'undefined' && typeof window.fetchSurahData === 'function') {
    try {
      data = await window.fetchSurahData(n, 'en');
    } catch (e) {
      console.warn('fetchSurahData error in reciter-player:', e);
    }
  }

  if (!data || !data.data) {
    try {
      const res = await fetch(`https://api.alquran.cloud/v1/surah/${n}/editions/quran-uthmani,en.asad`);
      if (res.ok) data = await res.json();
    } catch (e) {
      console.warn('Direct alquran.cloud fetch error in reciter-player:', e);
    }
  }

  if (!data || !data.data) {
    const vCount = s ? s.v || 7 : 7;
    const fakeAyahs = Array.from({ length: vCount }, (_, i) => ({
      numberInSurah: i + 1,
      text: s ? `${s.ar} [${n}:${i + 1}]` : `آية ${i + 1}`,
    }));
    data = {
      code: 200,
      data: [
        { ayahs: fakeAyahs },
        {
          ayahs: fakeAyahs.map((a) => ({
            numberInSurah: a.numberInSurah,
            text: `${s ? s.en : 'Surah ' + n} Verse ${a.numberInSurah}`,
          })),
        },
      ],
    };
  }

  const arabAyahs = (data.data[0] && data.data[0].ayahs) || [];
  const transAyahs = (data.data[1] && data.data[1].ayahs) || [];
  PlayerState.totalAyahs = arabAyahs.length;

  PlayerState.ayahData = arabAyahs.map((a, i) => ({
    num: a.numberInSurah,
    arab: window.stripLeadingBasmala
      ? window.stripLeadingBasmala(a.text || '', n, a.numberInSurah)
      : a.text || '',
    trans: window.cleanQuranText
      ? window.cleanQuranText(transAyahs[i] ? transAyahs[i].text : '')
      : transAyahs[i]
        ? transAyahs[i].text
        : '',
  }));

  PlayerState.ayahTimings = null;
  _renderAyahList();
  _updateBotBarLabel();
  _updateNavButtons();
  _highlightAyah(PlayerState.ayahNum);
}

function _renderAyahList() {
  if (!_ayahList) return;
  _ayahList.innerHTML = '';
  if (PlayerState.surahNum !== 1 && PlayerState.surahNum !== 9) {
    const basmala = document.createElement('div');
    basmala.className = 'ayah-basmala';
    basmala.dir = 'rtl';
    basmala.lang = 'ar';
    basmala.textContent = 'بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ';
    _ayahList.appendChild(basmala);
  }
  PlayerState.ayahData.forEach((a) => {
    const el = document.createElement('div');
    el.className = 'ayah-item';
    el.id = `ayah-row-${a.num}`;
    el.setAttribute('data-ayah', a.num);

    const num = document.createElement('div');
    num.className = 'ayah-num';
    num.textContent = String(a.num);

    const content = document.createElement('div');
    content.className = 'ayah-content';
    const arab = document.createElement('div');
    arab.className = 'ayah-arab';
    arab.lang = 'ar';
    arab.dir = 'rtl';
    arab.textContent = a.arab || '';
    const trans = document.createElement('div');
    trans.className = 'ayah-trans';
    trans.textContent = a.trans || '';
    content.append(arab, trans);

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'ayah-play-btn';
    playBtn.title = 'Play from this ayah';
    playBtn.setAttribute('aria-label', `Play ayah ${a.num}`);
    playBtn.textContent = '▶';
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      playAyahAt(Number(a.num), true);
    });

    el.append(num, content, playBtn);
    el.addEventListener('click', () => playAyahAt(a.num, true));
    _ayahList.appendChild(el);
  });
}

function _ensureTimings(duration) {
  if (PlayerState.ayahTimings || !duration || isNaN(duration) || !PlayerState.ayahData.length) return;
  const totalChars = PlayerState.ayahData.reduce((acc, a) => acc + (a.arab ? a.arab.length : 10), 0);
  if (!totalChars) return;
  let timeAcc = 0;
  PlayerState.ayahTimings = PlayerState.ayahData.map((a) => {
    const chars = a.arab ? a.arab.length : 10;
    const dur = (chars / totalChars) * duration;
    const start = timeAcc;
    timeAcc += dur;
    return { num: a.num, start, end: timeAcc };
  });
}

function _getCharFraction(ayahNum) {
  if (!PlayerState.ayahData.length || ayahNum <= 1) return 0;
  const totalChars = PlayerState.ayahData.reduce((acc, a) => acc + (a.arab ? a.arab.length : 10), 0);
  if (!totalChars) return Math.min(0.95, (ayahNum - 1) / Math.max(1, PlayerState.totalAyahs));
  let beforeChars = 0;
  for (const a of PlayerState.ayahData) {
    if (a.num >= ayahNum) break;
    beforeChars += a.arab ? a.arab.length : 10;
  }
  return Math.min(0.98, beforeChars / totalChars);
}

function playAyahAt(ayahNum, autoPlay = true) {
  if (!PlayerState.ayahData.length) return;
  const ayah = PlayerState.ayahData.find((a) => a.num === ayahNum) || PlayerState.ayahData[0];
  if (!ayah) return;

  PlayerState.ayahNum = ayah.num;
  const mgr = _mgr();
  const aud = document.getElementById('aud');
  const recId = _getReciterId();
  const dur =
    (aud && aud.duration && !isNaN(aud.duration) ? aud.duration : 0) || (mgr && mgr.state.duration) || 0;

  let frac = 0;
  if (dur > 0) {
    _ensureTimings(dur);
    const timing = PlayerState.ayahTimings && PlayerState.ayahTimings.find((t) => t.num === ayah.num);
    if (timing) frac = timing.start / dur;
  } else {
    frac = _getCharFraction(ayah.num);
  }

  const sameSurahLoaded = !!(
    mgr &&
    mgr.state.mode === 'surah' &&
    mgr.state.surahNum === PlayerState.surahNum &&
    mgr.state.reciterId === recId &&
    aud &&
    aud.src &&
    aud.src !== window.location.href
  );

  if (mgr) {
    if (sameSurahLoaded && dur > 0) {
      mgr.seekFraction(frac);
      if (autoPlay && aud.paused) mgr.togglePlay();
    } else if (autoPlay) {
      mgr.playSurah(PlayerState.surahNum, recId, frac);
    } else {
      mgr.stageSurah(PlayerState.surahNum, recId, frac);
    }
  }

  _highlightAyah(ayah.num);
  _updateBotBarLabel();
  _updateNavButtons();
}

function _highlightAyah(num) {
  document.querySelectorAll('.ayah-item').forEach((el) => el.classList.remove('active'));
  const el = document.getElementById(`ayah-row-${num}`);
  if (el) {
    el.classList.add('active');
    const container = document.getElementById('ayahList');
    if (container) {
      const elRect = el.getBoundingClientRect();
      const contRect = container.getBoundingClientRect();
      const isVisible = elRect.top >= contRect.top && elRect.bottom <= contRect.bottom;
      if (!isVisible) {
        const offsetToTop = elRect.top - contRect.top;
        const targetScrollTop =
          container.scrollTop + offsetToTop - container.clientHeight / 2 + elRect.height / 2;
        container.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
      }
    } else {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function _updateBotBarLabel() {
  const s = (typeof SURAHS !== 'undefined' ? SURAHS : []).find((x) => x.n === PlayerState.surahNum);
  const label = s ? `Surah ${PlayerState.surahNum} — ${s.en}` : `Surah ${PlayerState.surahNum}`;
  const info = PlayerState.totalAyahs ? `Ayah ${PlayerState.ayahNum} / ${PlayerState.totalAyahs}` : '';
  const asnEl = document.getElementById('asn');
  if (asnEl) asnEl.textContent = label;
  if (_playerAyahInfo && info) _playerAyahInfo.textContent = info;
}

function _updateNavButtons() {
  const avail = _getAvailableSurahsSync();
  const idx = avail.findIndex((s) => s.n === PlayerState.surahNum);
  if (_prevBtn) _prevBtn.disabled = idx <= 0;
  if (_nextBtn) _nextBtn.disabled = idx === -1 || idx >= avail.length - 1;
}

function playPrev() {
  const avail = _getAvailableSurahsSync();
  const idx = avail.findIndex((s) => s.n === PlayerState.surahNum);
  if (idx > 0) loadSurahAyahs(avail[idx - 1].n, true);
}

function playNext() {
  const avail = _getAvailableSurahsSync();
  const idx = avail.findIndex((s) => s.n === PlayerState.surahNum);
  if (idx !== -1 && idx + 1 < avail.length) {
    loadSurahAyahs(avail[idx + 1].n, true);
  }
}

function togPlayReciter() {
  const mgr = _mgr();
  const aud = document.getElementById('aud');
  if (!aud || !aud.src || aud.src === window.location.href) {
    const avail = _getAvailableSurahsSync();
    if (avail && avail.length > 0) loadSurahAyahs(avail[0].n, true);
    return;
  }
  _setPlayerCollapsed(false);
  if (mgr) mgr.togglePlay();
}

function stopReciter() {
  const mgr = _mgr();
  if (mgr) mgr.stop();
  _resetSliders();
}

function closePlayerBar() {
  stopReciter();
  if (_abar) _abar.classList.remove('show');
  _setPlayerCollapsed(true);
}

function setVolume() {
  const mgr = _mgr();
  if (mgr && _volSlider) mgr.setVolume(parseFloat(_volSlider.value) / 100);
}

function toggleMute() {
  const mgr = _mgr();
  if (mgr) mgr.toggleMute();
}

function cycleSpeed() {
  if (typeof window.cycleAudioSpeed === 'function') window.cycleAudioSpeed();
}

function toggleRepeat() {
  const mgr = _mgr();
  if (!mgr) return;
  const nextMode = mgr.state.loopMode === 'inf' ? 'off' : 'inf';
  mgr.setLoop(nextMode);
}

function seekFromPlayer() {
  const mgr = _mgr();
  if (mgr && _seekSliderP) mgr.seekFraction(parseFloat(_seekSliderP.value) / 100);
}

function seekFromBar() {
  const mgr = _mgr();
  if (mgr && _seekSliderB) mgr.seekFraction(parseFloat(_seekSliderB.value) / 100);
}

function _resetSliders() {
  if (_seekSliderP) {
    _seekSliderP.value = 0;
    _seekSliderP.style.setProperty('--val', '0%');
  }
  if (_seekSliderB) _seekSliderB.value = 0;
  if (_timeNow) _timeNow.textContent = '0:00';
  if (_timeDur) _timeDur.textContent = '0:00';
  if (_timeNowB) _timeNowB.textContent = '0:00';
  if (_timeDurB) _timeDurB.textContent = '0:00';
}

function _bindPlayerControls() {
  const bindClick = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  };
  bindClick('prevBtn', playPrev);
  bindClick('playerPlayBtn', togPlayReciter);
  bindClick('nextBtn', playNext);
  bindClick('volIcon', toggleMute);
  bindClick('speedBtn', cycleSpeed);
  bindClick('repeatBtn', toggleRepeat);
  bindClick('stopPlayerBtn', stopReciter);
  bindClick('closePlayerBtn', closePlayerBar);
  bindClick('reopenPlayerBtn', () => _setPlayerCollapsed(false));
  bindClick('plbtn', togPlayReciter);
  bindClick('barStopBtn', stopReciter);
  bindClick('barCloseBtn', closePlayerBar);

  if (_volSlider) _volSlider.addEventListener('input', setVolume);
  if (_seekSliderB) _seekSliderB.addEventListener('input', seekFromBar);
  if (_seekSliderP) _seekSliderP.addEventListener('input', seekFromPlayer);
  const searchEl = document.getElementById('surahSearch');
  if (searchEl) searchEl.addEventListener('input', (e) => filterSurahs(e.target.value));

  document.addEventListener('noor-audio-timeupdate', (e) => {
    const detail = e.detail || {};
    const cur = detail.currentTime || 0;
    const dur = detail.duration || 0;
    if (dur > 0 && PlayerState.ayahData.length && !detail.isSeeking && !detail.seekingToFrac) {
      _ensureTimings(dur);
      if (PlayerState.ayahTimings) {
        const lastIdx = PlayerState.ayahTimings.length - 1;
        const currentAyah = PlayerState.ayahTimings.find((t, idx) =>
          idx === lastIdx ? cur >= t.start : cur >= t.start && cur < t.end
        );
        if (currentAyah && currentAyah.num !== PlayerState.ayahNum) {
          PlayerState.ayahNum = currentAyah.num;
          _highlightAyah(currentAyah.num);
          _updateBotBarLabel();
        }
      }
    }
  });

  document.addEventListener('noor-audio-unavailable', () => {
    if (_playerSurahName) _playerSurahName.textContent = '⚠ Audio unavailable';
  });

  document.addEventListener('noor-audio-ended', (e) => {
    e.preventDefault();
    const avail = _getAvailableSurahsSync();
    const idx = avail.findIndex((s) => s.n === PlayerState.surahNum);
    if (idx !== -1 && idx + 1 < avail.length) {
      setTimeout(() => loadSurahAyahs(avail[idx + 1].n, true), 800);
    }
  });
}

if (typeof window !== 'undefined') {
  window.playAyahAt = playAyahAt;
  window.loadSurahAyahs = loadSurahAyahs;
  window.togPlayReciter = togPlayReciter;
  window.stopReciter = stopReciter;
  window.closePlayerBar = closePlayerBar;
  window.setVolume = setVolume;
  window.toggleMute = toggleMute;
  window.cycleSpeed = cycleSpeed;
  window.toggleRepeat = toggleRepeat;
  window.seekFromPlayer = seekFromPlayer;
  window.seekFromBar = seekFromBar;
  window.filterSurahs = filterSurahs;
  window.playPrev = playPrev;
  window.playNext = playNext;
}

document.addEventListener('DOMContentLoaded', () => {
  if (_isInit) return;
  _isInit = true;

  _initRefs();
  _bindPlayerControls();
  buildSurahGrid();

  const avail = _getAvailableSurahsSync();
  if (avail && avail.length > 0) {
    loadSurahAyahs(avail[0].n, false);
  }
});
