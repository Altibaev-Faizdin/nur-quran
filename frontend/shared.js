/* ═══════════════════════════════════════════════
   shared.js — Noor Al-Quran Global Logic & Data
   ═══════════════════════════════════════════════ */

'use strict';

// ── XSS PROTECTION HELPER ──
function safeHTML(str) {
  if (typeof document === 'undefined') {
    return String(str === undefined || str === null ? '' : str)
      .replace(/[&<>"']/g, function(c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
  }
  var d = document.createElement('div');
  d.textContent = (str === undefined || str === null) ? '' : str;
  return d.innerHTML;
}
if (typeof window !== 'undefined') window.safeHTML = safeHTML;

// ── PRAYER TIMER TRACKER ──
var _prayerTimers = [];

// ── UNIFIED ROBUST STORAGE MANAGER (NO SECRETS / NO TOKENS) ──
const NoorStorage = {
  _prefix: 'nq_',
  get: function(key, defaultVal) {
    try {
      var v = localStorage.getItem(this._prefix + key);
      if (v === null) v = localStorage.getItem(key);
      if (v === null) return defaultVal;
      try {
        return JSON.parse(v);
      } catch (e) {
        return v;
      }
    } catch (e) {
      return defaultVal;
    }
  },
  set: function(key, val) {
    try {
      // Never persist bearer or refresh tokens in Web Storage
      if (key === 'access_token' || key === 'refresh_token') return false;
      var serialized = typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val);
      localStorage.setItem(this._prefix + key, serialized);
      if (key === 'username' || key === 'lang') {
        try {
          localStorage.setItem(key, serialized);
        } catch (e) {
          console.warn('Legacy mirror set failed:', e);
        }
      }
      return true;
    } catch (e) {
      console.warn('NoorStorage.set quota exceeded or disabled', e);
      return false;
    }
  },
  remove: function(key) {
    try {
      localStorage.removeItem(this._prefix + key);
      localStorage.removeItem(key);
    } catch (e) {
      console.warn('NoorStorage.remove error:', e);
    }
  }
};
if (typeof window !== 'undefined') {
  window.NoorStorage = NoorStorage;
  window.StorageManager = NoorStorage;
  window.storageGet = function(k, d) { return NoorStorage.get(k, d); };
  window.storageSet = function(k, v) { return NoorStorage.set(k, v); };
  window.storageRemove = function(k) { return NoorStorage.remove(k); };
  window.onReady = function(fn) {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn);
    } else {
      fn();
    }
  };
}

// ── API BASE & ZERO-FAILURE DUAL FALLBACK ──
const API_BASE = (typeof window !== 'undefined' && window.NQ_API_BASE) ? window.NQ_API_BASE : '/api';
const PUBLIC_QURAN_API = 'https://api.alquran.cloud/v1';
if (typeof window !== 'undefined') {
  window.API_BASE = API_BASE;
  window.PUBLIC_QURAN_API = PUBLIC_QURAN_API;
  try {
    ['access_token', 'refresh_token', 'nq_access_token', 'nq_refresh_token'].forEach(function(k) {
      localStorage.removeItem(k);
    });
  } catch (e) { /* storage disabled */ }
}

// ── RESILIENT SURAH FETCHER (Offline IndexedDB -> Backend -> alquran.cloud) ──
async function fetchSurahData(surahNum, lang) {
  lang = lang || 'en';
  const editionMap = { en: 'en.asad', ru: 'ru.kuliev', uz: 'uz.sodik' };
  const edition = editionMap[lang] || 'en.asad';
  let staleCached = null;

  // 1. Check native IndexedDB cache first
  if (window.NoorDB && typeof window.NoorDB.getSurah === 'function') {
    try {
      const cached = await window.NoorDB.getSurah(surahNum, lang);
      if (cached && (cached.code === 200 || cached.data)) {
        const hasTranslit = Array.isArray(cached.data) && cached.data.length >= 3 && cached.data[2] && Array.isArray(cached.data[2].ayahs);
        if (!navigator.onLine) {
          return cached;
        }
        if (hasTranslit) {
          _backgroundSyncSurah(surahNum, lang, edition);
          return cached;
        }
        staleCached = cached;
      }
    } catch (e) {
      console.warn('IndexedDB cache lookup failed for surah ' + surahNum, e);
    }
  }

  // 2. Try configured backend API first
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${API_BASE}/surahs/${surahNum}/?lang=${lang}`, {
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (res.ok) {
      const d = await res.json();
      if (d && (d.code === 200 || d.data)) {
        if (window.NoorDB && window.NoorDB.saveSurah) {
          await window.NoorDB.saveSurah(surahNum, lang, d);
        }
        return d;
      }
    }
  } catch (e) {
    // Backend offline / timeout -> proceed directly to alquran.cloud
  }

  // 3. Fallback to public API alquran.cloud
  try {
    const pubUrl = `https://api.alquran.cloud/v1/surah/${surahNum}/editions/quran-uthmani,${edition},en.transliteration`;
    const res = await fetch(pubUrl);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    if (window.NoorDB && window.NoorDB.saveSurah) {
      await window.NoorDB.saveSurah(surahNum, lang, d);
    }
    return d;
  } catch (e) {
    if (staleCached) return staleCached;
    if (window.NoorDB && window.NoorDB.getSurah) {
      try {
        const lastResort = await window.NoorDB.getSurah(surahNum, lang);
        if (lastResort) return lastResort;
      } catch (err) {
        console.warn('IndexedDB last resort lookup failed for surah ' + surahNum, err);
      }
    }
    console.warn('Fallback to basic uthmani text for surah ' + surahNum, e);
    const singleUrl = `https://api.alquran.cloud/v1/surah/${surahNum}`;
    const res = await fetch(singleUrl);
    if (!res.ok) throw new Error('HTTP ' + res.status, { cause: e });
    const d = await res.json();
    if (!d || !d.data || !Array.isArray(d.data.ayahs)) {
      throw new Error('Invalid fallback surah response', { cause: e });
    }
    const shaped = {
      code: 200,
      data: [
        { edition: { identifier: 'quran-uthmani' }, ayahs: d.data.ayahs },
        { edition: { identifier: edition }, ayahs: d.data.ayahs.map(a => ({ numberInSurah: a.numberInSurah, text: '' })) },
        { edition: { identifier: 'en.transliteration' }, ayahs: d.data.ayahs.map(a => ({ numberInSurah: a.numberInSurah, text: '' })) }
      ]
    };
    if (window.NoorDB && window.NoorDB.saveSurah) {
      await window.NoorDB.saveSurah(surahNum, lang, shaped);
    }
    return shaped;
  }
}

async function _backgroundSyncSurah(surahNum, lang, edition) {
  try {
    const res = await fetch(`${API_BASE}/surahs/${surahNum}/?lang=${lang}`);
    if (res.ok) {
      const d = await res.json();
      if (d && (d.code === 200 || d.data) && window.NoorDB) {
        window.NoorDB.saveSurah(surahNum, lang, d);
      }
    }
  } catch (e) {
    console.warn('Background surah sync failed for surah ' + surahNum, e);
  }
}
if (typeof window !== 'undefined') window.fetchSurahData = fetchSurahData;

// ── RECITERS DATA (10 Verified Reciters) ──
const RECITERS = [
  {
    id: 'abdulbasit',
    server: 'https://cdn.mp3quran.net/audio/abdulbasit-abdulsamad/r1/',
    photo: '../assets/images/reciters/abdulbasit.webp?v=2',
    ar: 'عبد الباسط عبد الصمد',
    en: 'Abdul Basit Abd us-Samad',
    style: 'Mujawwad',
    country: 'Egypt',
    init: 'ع',
    bio: 'Sheikh Abdul Basit was an Egyptian reciter widely regarded as one of the greatest Quran reciters of all time. His iconic recitations are broadcast worldwide.',
    page: 'reciter.html?id=abdulbasit',
  },
  {
    id: 'ghamdi',
    server: 'https://cdn.mp3quran.net/audio/saad-ghamdi/r1/',
    photo: '../assets/images/reciters/ghamdi.webp?v=2',
    ar: 'سعد الغامدي',
    en: 'Saad Al-Ghamdi',
    style: 'Murattal',
    country: 'Saudi Arabia',
    init: 'س',
    bio: "Sheikh Saad Al-Ghamdi is a Saudi reciter beloved for his clear, calm and melodious recitation style, widely listened to for daily Quran reading.",
    page: 'reciter.html?id=ghamdi',
  },
  {
    id: 'minshawi',
    server: 'https://cdn.mp3quran.net/audio/muhammad-minshawi/r2/',
    photo: '../assets/images/reciters/minshawi.webp?v=2',
    ar: 'محمد صديق المنشاوي',
    en: 'Mohamed Siddiq El-Minshawi',
    style: 'Mujawwad',
    country: 'Egypt',
    init: 'م',
    bio: 'Sheikh El-Minshawi was an Egyptian reciter known for his deep emotional connection to the Quran, carrying profound spiritual depth.',
    page: 'reciter.html?id=minshawi',
  },
  {
    id: 'maher',
    server: 'https://cdn.mp3quran.net/audio/maher-muaiqly/r1/',
    photo: '../assets/images/reciters/maher.webp?v=2',
    ar: 'ماهر المعيقلي',
    en: 'Maher Al Muaiqly',
    style: 'Murattal',
    country: 'Saudi Arabia',
    init: 'م',
    bio: 'Sheikh Maher Al Muaiqly is the Imam of the Grand Mosque in Makkah, celebrated for his resonant and moving recitation during Taraweeh prayers.',
    page: 'reciter.html?id=maher',
  },
  {
    id: 'mishary_alafasy',
    server: 'https://cdn.mp3quran.net/audio/mishary-alafasy/r1/',
    photo: '../assets/images/reciters/mishary_alafasy.webp?v=2',
    ar: 'مشاري العفاسي',
    en: 'Mishary Alafasy',
    style: 'Murattal',
    country: 'Kuwait',
    init: 'م',
    bio: 'Sheikh Mishary Alafasy is a world-renowned Quran reciter, Imam, and Munshid from Kuwait, famous for his distinct and beautiful recitation style.',
    page: 'reciter.html?id=mishary_alafasy',
  },
  {
    id: 'islam_sobhi',
    server: 'https://cdn.mp3quran.net/audio/islam-sobhi/r1/',
    photo: '../assets/images/reciters/islam_sobhi.webp?v=2',
    ar: 'إسلام صبحي',
    en: 'Islam Sobhi',
    style: 'Murattal',
    country: 'Egypt',
    init: 'إ',
    bio: 'Sheikh Islam Sobhi is a young Egyptian Quran reciter whose exceptionally moving voice has made him one of the most widely loved reciters of his generation, with millions of followers worldwide.',
    page: 'reciter.html?id=islam_sobhi',
  },
  {
    id: 'yasser_dosari',
    server: 'https://cdn.mp3quran.net/audio/yasser-dosari/r1/',
    photo: '../assets/images/reciters/yasser_dosari.webp?v=2',
    ar: 'ياسر الدوسري',
    en: 'Yasser Al-Dosari',
    style: 'Murattal',
    country: 'Saudi Arabia',
    init: 'ي',
    bio: 'Sheikh Yasser Al-Dosari is the Imam of Masjid Al-Haram in Makkah, celebrated for his deeply emotional and powerful recitation that moves the hearts of listeners during Taraweeh prayers and beyond.',
    page: 'reciter.html?id=yasser_dosari',
  },
  {
    id: 'sherif_mostafa',
    server: 'https://download.quranplayermp3.com/quran/mix/Sherif-Mostafa/',
    photo: '../assets/images/reciters/sherif_mostafa.webp?v=2',
    ar: 'شريف مصطفى',
    en: 'Sherif Mostafa',
    style: 'Murattal',
    country: 'Egypt',
    init: 'ش',
    bio: 'Sheikh Sherif Mostafa is an Egyptian Quran reciter known for his deeply moving and spiritual recitation style, bringing comfort and tranquility to listeners worldwide.',
    page: 'reciter.html?id=sherif_mostafa',
  },
  {
    id: 'abdurrahman_mossad',
    server: 'https://media.way2quran.com/abdul-rahman-musaad/hafs-an-asim/',
    photo: '../assets/images/reciters/abdurrahman_mossad.webp?v=2',
    ar: 'عبدالرحمن مسعد',
    en: 'Abdurrahman Mossad',
    style: 'Murattal',
    country: 'Egypt',
    init: 'ع',
    bio: 'Sheikh Abdurrahman Mossad is a young Egyptian Quran reciter whose heartfelt and powerful voice has gained him millions of followers, known for his deeply emotional recitations that touch the soul.',
    page: 'reciter.html?id=abdurrahman_mossad',
  },
  {
    id: 'raad_kurdi',
    server: 'https://cdn.mp3quran.net/audio/raad-kurdi/r1/',
    photo: '../assets/images/reciters/raad_kurdi.webp?v=2',
    ar: 'رعد محمد الكردي',
    en: 'Raad Mohammad Al Kurdi',
    style: 'Murattal',
    country: 'Iraq',
    init: 'ر',
    bio: 'Sheikh Raad Mohammad Al Kurdi is an Iraqi Quran reciter and Imam known for his beautiful, distinct, and emotional recitation style.',
    page: 'reciter.html?id=raad_kurdi',
  }
];
if (typeof window !== 'undefined') {
  window.RECITERS = RECITERS;
}

// ── SURAH DATA (114 surahs) ──
var SURAHS = [
  { n: 1, ar: 'الفاتحة', en: 'Al-Fatihah', v: 7 }, { n: 2, ar: 'البقرة', en: 'Al-Baqarah', v: 286 }, { n: 3, ar: 'آل عمران', en: "Ali 'Imran", v: 200 },
  { n: 4, ar: 'النساء', en: "An-Nisa'", v: 176 }, { n: 5, ar: 'المائدة', en: "Al-Ma'idah", v: 120 }, { n: 6, ar: 'الأنعام', en: "Al-An'am", v: 165 },
  { n: 7, ar: 'الأعراف', en: "Al-A'raf", v: 206 }, { n: 8, ar: 'الأنفال', en: 'Al-Anfal', v: 75 }, { n: 9, ar: 'التوبة', en: 'At-Tawbah', v: 129 },
  { n: 10, ar: 'يونس', en: 'Yunus', v: 109 }, { n: 11, ar: 'هود', en: 'Hud', v: 123 }, { n: 12, ar: 'يوسف', en: 'Yusuf', v: 111 },
  { n: 13, ar: 'الرعد', en: "Ar-Ra'd", v: 43 }, { n: 14, ar: 'إبراهيم', en: 'Ibrahim', v: 52 }, { n: 15, ar: 'الحجر', en: 'Al-Hijr', v: 99 },
  { n: 16, ar: 'النحل', en: 'An-Nahl', v: 128 }, { n: 17, ar: 'الإسراء', en: "Al-Isra'", v: 111 }, { n: 18, ar: 'الكهف', en: 'Al-Kahf', v: 110 },
  { n: 19, ar: 'مريم', en: 'Maryam', v: 98 }, { n: 20, ar: 'طه', en: 'Ta-Ha', v: 135 }, { n: 21, ar: 'الأنبياء', en: "Al-Anbiya'", v: 112 },
  { n: 22, ar: 'الحج', en: 'Al-Hajj', v: 78 }, { n: 23, ar: 'المؤمنون', en: "Al-Mu'minun", v: 118 }, { n: 24, ar: 'النور', en: 'An-Nur', v: 64 },
  { n: 25, ar: 'الفرقان', en: 'Al-Furqan', v: 77 }, { n: 26, ar: 'الشعراء', en: "Ash-Shu'ara'", v: 227 }, { n: 27, ar: 'النمل', en: 'An-Naml', v: 93 },
  { n: 28, ar: 'القصص', en: 'Al-Qasas', v: 88 }, { n: 29, ar: 'العنكبوت', en: 'Al-Ankabut', v: 69 }, { n: 30, ar: 'الروم', en: 'Ar-Rum', v: 60 },
  { n: 31, ar: 'لقمان', en: 'Luqman', v: 34 }, { n: 32, ar: 'السجدة', en: 'As-Sajdah', v: 30 }, { n: 33, ar: 'الأحزاب', en: 'Al-Ahzab', v: 73 },
  { n: 34, ar: 'سبأ', en: "Saba'", v: 54 }, { n: 35, ar: 'فاطر', en: 'Fatir', v: 45 }, { n: 36, ar: 'يس', en: 'Ya-Sin', v: 83 },
  { n: 37, ar: 'الصافات', en: 'As-Saffat', v: 182 }, { n: 38, ar: 'ص', en: 'Sad', v: 88 }, { n: 39, ar: 'الزمر', en: 'Az-Zumar', v: 75 },
  { n: 40, ar: 'غافر', en: 'Ghafir', v: 85 }, { n: 41, ar: 'فصلت', en: 'Fussilat', v: 54 }, { n: 42, ar: 'الشورى', en: 'Ash-Shura', v: 53 },
  { n: 43, ar: 'الزخرف', en: 'Az-Zukhruf', v: 89 }, { n: 44, ar: 'الدخان', en: 'Ad-Dukhan', v: 59 }, { n: 45, ar: 'الجاثية', en: 'Al-Jathiyah', v: 37 },
  { n: 46, ar: 'الأحقاف', en: 'Al-Ahqaf', v: 35 }, { n: 47, ar: 'محمد', en: 'Muhammad', v: 38 }, { n: 48, ar: 'الفتح', en: 'Al-Fath', v: 29 },
  { n: 49, ar: 'الحجرات', en: 'Al-Hujurat', v: 18 }, { n: 50, ar: 'ق', en: 'Qaf', v: 45 }, { n: 51, ar: 'الذاريات', en: 'Adh-Dhariyat', v: 60 },
  { n: 52, ar: 'الطور', en: 'At-Tur', v: 49 }, { n: 53, ar: 'النجم', en: 'An-Najm', v: 62 }, { n: 54, ar: 'القمر', en: 'Al-Qamar', v: 55 },
  { n: 55, ar: 'الرحمن', en: 'Ar-Rahman', v: 78 }, { n: 56, ar: 'الواقعة', en: "Al-Waqi'ah", v: 96 }, { n: 57, ar: 'الحديد', en: 'Al-Hadid', v: 29 },
  { n: 58, ar: 'المجادلة', en: 'Al-Mujadila', v: 22 }, { n: 59, ar: 'الحشر', en: 'Al-Hashr', v: 24 }, { n: 60, ar: 'الممتحنة', en: 'Al-Mumtahanah', v: 13 },
  { n: 61, ar: 'الصف', en: 'As-Saf', v: 14 }, { n: 62, ar: 'الجمعة', en: "Al-Jumu'ah", v: 11 }, { n: 63, ar: 'المنافقون', en: 'Al-Munafiqun', v: 11 },
  { n: 64, ar: 'التغابن', en: 'At-Taghabun', v: 18 }, { n: 65, ar: 'الطلاق', en: 'At-Talaq', v: 12 }, { n: 66, ar: 'التحريم', en: 'At-Tahrim', v: 12 },
  { n: 67, ar: 'الملك', en: 'Al-Mulk', v: 30 }, { n: 68, ar: 'القلم', en: 'Al-Qalam', v: 52 }, { n: 69, ar: 'الحاقة', en: 'Al-Haqqah', v: 52 },
  { n: 70, ar: 'المعارج', en: "Al-Ma'arij", v: 44 }, { n: 71, ar: 'نوح', en: 'Nuh', v: 28 }, { n: 72, ar: 'الجن', en: 'Al-Jinn', v: 28 },
  { n: 73, ar: 'المزمل', en: 'Al-Muzzammil', v: 20 }, { n: 74, ar: 'المدثر', en: 'Al-Muddaththir', v: 56 }, { n: 75, ar: 'القيامة', en: 'Al-Qiyamah', v: 40 },
  { n: 76, ar: 'الإنسان', en: 'Al-Insan', v: 31 }, { n: 77, ar: 'المرسلات', en: 'Al-Mursalat', v: 50 }, { n: 78, ar: 'النبأ', en: "An-Naba'", v: 40 },
  { n: 79, ar: 'النازعات', en: "An-Nazi'at", v: 46 }, { n: 80, ar: 'عبس', en: 'Abasa', v: 42 }, { n: 81, ar: 'التكوير', en: 'At-Takwir', v: 29 },
  { n: 82, ar: 'الانفطار', en: 'Al-Infitar', v: 19 }, { n: 83, ar: 'المطففين', en: 'Al-Mutaffifin', v: 36 }, { n: 84, ar: 'الانشقاق', en: 'Al-Inshiqaq', v: 25 },
  { n: 85, ar: 'البروج', en: 'Al-Buruj', v: 22 }, { n: 86, ar: 'الطارق', en: 'At-Tariq', v: 17 }, { n: 87, ar: 'الأعلى', en: "Al-A'la", v: 19 },
  { n: 88, ar: 'الغاشية', en: 'Al-Ghashiyah', v: 26 }, { n: 89, ar: 'الفجر', en: 'Al-Fajr', v: 30 }, { n: 90, ar: 'البلد', en: 'Al-Balad', v: 20 },
  { n: 91, ar: 'الشمس', en: 'Ash-Shams', v: 15 }, { n: 92, ar: 'الليل', en: 'Al-Layl', v: 21 }, { n: 93, ar: 'الضحى', en: 'Ad-Duha', v: 11 },
  { n: 94, ar: 'الشرح', en: 'Ash-Sharh', v: 8 }, { n: 95, ar: 'التين', en: 'At-Tin', v: 8 }, { n: 96, ar: 'العلق', en: "Al-'Alaq", v: 19 },
  { n: 97, ar: 'القدر', en: 'Al-Qadr', v: 5 }, { n: 98, ar: 'البينة', en: 'Al-Bayyinah', v: 8 }, { n: 99, ar: 'الزلزلة', en: 'Az-Zalzalah', v: 8 },
  { n: 100, ar: 'العاديات', en: "Al-'Adiyat", v: 11 }, { n: 101, ar: 'القارعة', en: "Al-Qari'ah", v: 11 }, { n: 102, ar: 'التكاثر', en: 'At-Takathur', v: 8 },
  { n: 103, ar: 'العصر', en: "Al-'Asr", v: 3 }, { n: 104, ar: 'الهمزة', en: 'Al-Humazah', v: 9 }, { n: 105, ar: 'الفيل', en: 'Al-Fil', v: 5 },
  { n: 106, ar: 'قريش', en: 'Quraysh', v: 4 }, { n: 107, ar: 'الماعون', en: "Al-Ma'un", v: 7 }, { n: 108, ar: 'الكوثر', en: 'Al-Kawthar', v: 3 },
  { n: 109, ar: 'الكافرون', en: 'Al-Kafirun', v: 6 }, { n: 110, ar: 'النصر', en: 'An-Nasr', v: 3 }, { n: 111, ar: 'المسد', en: 'Al-Masad', v: 5 },
  { n: 112, ar: 'الإخلاص', en: 'Al-Ikhlas', v: 4 }, { n: 113, ar: 'الفلق', en: 'Al-Falaq', v: 5 }, { n: 114, ar: 'الناس', en: 'An-Nas', v: 6 },
];
if (typeof window !== 'undefined') {
  window.SURAHS = SURAHS;
}

function cleanQuranText(text) {
  return String(text || '')
    .replace(/[\uFEFF\u200B\u200E\u200F]/g, '')
    .trim();
}

var _LEADING_BASMALA_RE = (function () {
  var t = '[\\u064B-\\u065F\\u0670\\u06D6-\\u06ED\\u0640]*';
  var pattern =
    '^' +
    '\\u0628' + t + '\\u0633' + t + '\\u0645' + t + '\\s+' +
    '[\\u0671\\u0627]' + t + '\\u0644' + t + '\\u0644' + t + '\\u0647' + t + '\\s+' +
    '[\\u0671\\u0627]' + t + '\\u0644' + t + '\\u0631' + t + '\\u062D' + t + '\\u0645' + t + '\\u0646' + t + '\\s+' +
    '[\\u0671\\u0627]' + t + '\\u0644' + t + '\\u0631' + t + '\\u062D' + t + '\\u064A' + t + '\\u0645' + t + '\\s*';
  return new RegExp(pattern, 'u');
})();

function stripLeadingBasmala(text, surahNum, ayahNum) {
  var cleaned = cleanQuranText(text);
  if (surahNum === 1 || surahNum === 9 || ayahNum !== 1) return cleaned;
  return cleaned.replace(_LEADING_BASMALA_RE, '').trim();
}

function getSurahAyahCount(surahNum) {
  var n = parseInt(surahNum, 10);
  if (!n || n < 1 || n > 114) return 0;
  var s = SURAHS[n - 1];
  return s ? s.v : 0;
}

function isValidAyahRef(surahNum, ayahNum) {
  var s = parseInt(surahNum, 10);
  var a = parseInt(ayahNum, 10);
  var maxAyahs = getSurahAyahCount(s);
  return Number.isInteger(s) && Number.isInteger(a) && maxAyahs > 0 && a >= 1 && a <= maxAyahs;
}

if (typeof window !== 'undefined') {
  window.cleanQuranText = cleanQuranText;
  window.stripLeadingBasmala = stripLeadingBasmala;
  window.getSurahAyahCount = getSurahAyahCount;
  window.isValidAyahRef = isValidAyahRef;
}

const RECITER_SURAH_AVAILABILITY = {
  abdurrahman_mossad: [1, 11, 15, 17, 25, 29, 32, 49, 67, 73, 78, 87, 88, 93, 94, 95, 100, 101, 107, 112, 113, 114],
  sherif_mostafa: [1, 13, 15, 18, 19, 20, 28, 29, 31, 32, 36, 53, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 79, 85, 89, 90, 92, 99, 109],
};

const _IA_2023 = 'https://archive.org/download/20230818_20230818_1430/';
const _SHERIF_OFFICIAL_23 = new Set([13, 15, 19, 20, 31, 32, 53, 55, 56, 57, 60, 61, 62, 63, 64, 65, 66, 67, 71, 75, 76, 77, 89]);
const _SHERIF_EXTRA_URLS = {
  1: _IA_2023 + encodeURIComponent('001s  1  سورة الفاتحه بصوت القارئ شريف مصطفى  Surat AlFatiha.mp3'),
  18: _IA_2023 + encodeURIComponent('018s  18   سوره ألكهف كامله ألقارئ شريف مصطفى.mp3'),
  28: _IA_2023 + encodeURIComponent('028s  28  سورة القصص شريف مصطفى Alkasas.mp3'),
  29: _IA_2023 + encodeURIComponent('029s  29  سورة العنكبوت (كاملة)🧡حصرياً لأول مرة!!  إملئ قلبك هدوءاً وسكينه😴❤️ شريف مصطفى 🖤.mp3'),
  36: _IA_2023 + encodeURIComponent('036s   36   سورة يس كاملة قلب القران  القارئ شريف مصطفى  Surat Yaseen  Sherif Mostafa.mp3'),
  58: 'https://archive.org/download/20230810_20230810_1120/' + encodeURIComponent('سورة المجادلة(كاملة) القارئ شريف مصطفى.mp3'),
  59: 'https://archive.org/download/surah-al-hashr-sherif-mostafa-new/' + encodeURIComponent('سورة الحشر(كامله)🎧❤️ __ القارئ شريف مصطفى🌹 Surah Al-Hashr __ sherif mostafa NEW.mp3'),
  68: _IA_2023 + encodeURIComponent('068s  68  سورة القلم (كاملة)❤️ شريف مصطفي Surat Al-Qalam.mp3'),
  69: _IA_2023 + encodeURIComponent('069s  69  سورة الحاقة كاملة بصوت جميل جدا القارئ شريف مصطفى سورة الحاقة بصوت يريح القلب هدوء وسكينة قران.mp3'),
  70: _IA_2023 + encodeURIComponent('70s  70  Quran By Sherif Mostafa  💔😭  شريف مصطفى سورة المعارج  تلاوة خاشعة تبكي القلب.mp3'),
  72: _IA_2023 + encodeURIComponent('072s  72  أخيراً وبعد طول إنتظار 😍 سورة الجن كاملة للقارئ شريف مصطفى❤️ إسمعها حالاً 👌.mp3'),
  73: _IA_2023 + encodeURIComponent('073s  73  سورة المزمل كاملة•😍❤️  تلاوة تحلق بك إلى عنان السماء•🌸  القارئ شريف مصطفي🌹.mp3'),
  74: _IA_2023 + encodeURIComponent('074s  74  Sherif Mostaf Surah Al-Muddathir heart melting voice💛 سورة المدثر كاملة شريف مصطفى.mp3'),
  79: _IA_2023 + encodeURIComponent('079s  79  تلاوه حزينة لسورة النازعات كاملة القارئ شريف مصطفى Naziat surah Quran 720 HD.mp3'),
  85: _IA_2023 + encodeURIComponent('085s  85  سورة البروج كامله  القارئ شريف مصطفى.mp3'),
  90: _IA_2023 + encodeURIComponent('090s  90  سورة البلد للقارئ شريف مصطفى.mp3'),
  92: _IA_2023 + encodeURIComponent('092s  92   شريف مصطفى بدون مؤثرات صوتية - سورة الليل.mp3'),
  99: _IA_2023 + encodeURIComponent('099s  99  سورة الزلزلة شريف مصطفى   Suart Az  Zalzalah360P.mp3'),
  109: _IA_2023 + encodeURIComponent('109s  109   سورة الكافرون شريف مصطفى  Suart AlKafirun.mp3'),
};
const _MOSSAD_W2Q = new Set([11, 15, 17, 25, 32, 49, 67, 73, 78, 87, 88, 93, 94, 95, 100, 101, 107, 112, 113, 114]);
const _MOSSAD_IA = new Set([15, 25, 29, 32, 49, 67, 73, 78, 87, 88, 100, 107, 112, 113, 114]);
const _MOSSAD_QPM = new Set([29, 32, 49, 73, 78, 87, 88, 100, 107]);

const RECITER_AUDIO_MANIFEST = {
  abdulbasit: {
    surahServers: [
      'https://cdn.mp3quran.net/audio/abdulbasit-abdulsamad/r1/',
      'https://server7.mp3quran.net/basit/Almusshaf-Al-Mojawwad/',
      'https://cdn.mp3quran.net/audio/abdulbasit-abdulsamad/r3/',
      'https://server7.mp3quran.net/basit/',
      'https://download.quranplayermp3.com/quran/mix/Abdul-Basit/',
    ],
    ayahServers: [
      'https://everyayah.com/data/Abdul_Basit_Mujawwad_128kbps/',
      'https://everyayah.com/data/Abdul_Basit_Murattal_192kbps/',
      'https://everyayah.com/data/Abdul_Basit_Murattal_64kbps/',
    ],
  },
  ghamdi: {
    surahServers: [
      'https://cdn.mp3quran.net/audio/saad-ghamdi/r1/',
      'https://server7.mp3quran.net/s_gmd/',
      'https://download.quranplayermp3.com/quran/mix/Saad-Al-Ghamdi/',
    ],
    ayahServers: [
      'https://everyayah.com/data/Ghamadi_40kbps/',
    ],
  },
  minshawi: {
    surahServers: [
      'https://cdn.mp3quran.net/audio/muhammad-minshawi/r2/',
      'https://server10.mp3quran.net/minsh/Almusshaf-Al-Mojawwad/',
      'https://cdn.mp3quran.net/audio/muhammad-minshawi/r1/',
      'https://server10.mp3quran.net/minsh/',
      'https://download.quranplayermp3.com/quran/mix/Mohamed-Siddiq-El-Minshawi/',
    ],
    ayahServers: [
      'https://everyayah.com/data/Minshawy_Mujawwad_192kbps/',
      'https://everyayah.com/data/Minshawy_Mujawwad_64kbps/',
      'https://everyayah.com/data/Minshawy_Murattal_128kbps/',
    ],
  },
  maher: {
    surahServers: [
      'https://cdn.mp3quran.net/audio/maher-muaiqly/r1/',
      'https://server12.mp3quran.net/maher/',
      'https://download.quranplayermp3.com/quran/mix/Maher-Al-Muaiqly/',
    ],
    ayahServers: [
      'https://everyayah.com/data/Maher_AlMuaiqly_64kbps/',
    ],
  },
  mishary_alafasy: {
    surahServers: [
      'https://cdn.mp3quran.net/audio/mishary-alafasy/r1/',
      'https://server8.mp3quran.net/afs/',
      'https://download.quranplayermp3.com/quran/mix/Mishary-Rashid-Alafasy/',
    ],
    ayahServers: [
      'https://everyayah.com/data/Alafasy_128kbps/',
      'https://everyayah.com/data/Alafasy_64kbps/',
    ],
  },
  islam_sobhi: {
    surahServers: [
      'https://cdn.mp3quran.net/audio/islam-sobhi/r1/',
      'https://server14.mp3quran.net/islam/Rewayat-Hafs-A-n-Assem/',
      'https://download.quranplayermp3.com/quran/mix/Islam-Sobhi/',
    ],
    ayahServers: [],
  },
  yasser_dosari: {
    surahServers: [
      'https://cdn.mp3quran.net/audio/yasser-dosari/r1/',
      'https://server11.mp3quran.net/yasser/',
      'https://download.quranplayermp3.com/quran/mix/Yasser-Al-Dosari/',
    ],
    ayahServers: [
      'https://everyayah.com/data/Yasser_Ad-Dussary_128kbps/',
    ],
  },
  raad_kurdi: {
    surahServers: [
      'https://cdn.mp3quran.net/audio/raad-kurdi/r1/',
      'https://server6.mp3quran.net/kurdi/',
    ],
    ayahServers: [],
  },
  sherif_mostafa: {
    surahServers: [],
    ayahServers: [],
  },
  abdurrahman_mossad: {
    surahServers: [],
    ayahServers: [],
  },
};

function getReciterAvailableSurahs(reciterId) {
  if (Object.prototype.hasOwnProperty.call(RECITER_SURAH_AVAILABILITY, reciterId)) {
    var allowed = RECITER_SURAH_AVAILABILITY[reciterId];
    return SURAHS.filter(function(s) { return allowed.indexOf(s.n) !== -1; });
  }
  return SURAHS;
}

function isSurahAvailableForReciter(reciterId, surahNum) {
  var n = parseInt(surahNum, 10);
  if (!n || n < 1 || n > 114) return false;
  if (Object.prototype.hasOwnProperty.call(RECITER_SURAH_AVAILABILITY, reciterId)) {
    return RECITER_SURAH_AVAILABILITY[reciterId].indexOf(n) !== -1;
  }
  return true;
}

function reciterSupportsAyahAudio(reciterId) {
  var m = RECITER_AUDIO_MANIFEST[reciterId];
  return !!(m && Array.isArray(m.ayahServers) && m.ayahServers.length > 0);
}

function getReciterSurahCandidates(reciterId, surahNum) {
  var n = parseInt(surahNum, 10);
  if (!n || n < 1 || n > 114) return [];
  var sPadded = String(n).padStart(3, '0');
  var urls = [];
  var pushUnique = function(u) {
    if (u && urls.indexOf(u) === -1) urls.push(u);
  };

  if (typeof window !== 'undefined' && window.NQ_AUDIO_CDN_BASE) {
    pushUnique(String(window.NQ_AUDIO_CDN_BASE).replace(/\/+$/, '') + '/' + reciterId + '/' + sPadded + '.mp3');
  }

  if (reciterId === 'sherif_mostafa') {
    if (!isSurahAvailableForReciter(reciterId, n)) return [];
    if (_SHERIF_OFFICIAL_23.has(n)) {
      pushUnique('https://download.quranplayermp3.com/quran/mix/Sherif-Mostafa/' + sPadded + '.mp3');
      pushUnique('https://archive.org/download/SherifMustafa/' + sPadded + '.mp3');
    } else if (_SHERIF_EXTRA_URLS[n]) {
      pushUnique(_SHERIF_EXTRA_URLS[n]);
    }
    return urls;
  }

  if (reciterId === 'abdurrahman_mossad') {
    if (!isSurahAvailableForReciter(reciterId, n)) return [];
    if (n === 1) {
      pushUnique('https://archive.org/download/abdulrahman-mosad/001%20Al-Fatiha%20%D8%A7%D9%84%D9%81%D8%A7%D8%AA%D8%AD%D8%A9.mp3');
      return urls;
    }
    if (_MOSSAD_W2Q.has(n)) {
      pushUnique('https://media.way2quran.com/abdul-rahman-musaad/hafs-an-asim/' + sPadded + '.mp3');
    }
    if (_MOSSAD_IA.has(n)) {
      pushUnique('https://archive.org/download/AbdulrahmanMassaad/' + sPadded + '.mp3');
    }
    if (_MOSSAD_QPM.has(n)) {
      pushUnique('https://download.quranplayermp3.com/quran/mix/Abdul-Rahman-Mosad/' + sPadded + '.mp3');
    }
    if (n === 29) {
      pushUnique('https://archive.org/download/abdulrahman-mosad/029%20Al-Ankabut%20%D8%A7%D9%84%D8%B9%D9%86%D9%83%D8%A8%D9%88%D8%AA.mp3');
    }
    return urls;
  }

  var m = RECITER_AUDIO_MANIFEST[reciterId] || RECITER_AUDIO_MANIFEST.mishary_alafasy;
  if (m && Array.isArray(m.surahServers)) {
    m.surahServers.forEach(function(srv) { pushUnique(srv + sPadded + '.mp3'); });
  }
  var recObj = RECITERS.find(function(r) { return r.id === reciterId; });
  if (recObj && recObj.server) pushUnique(recObj.server + sPadded + '.mp3');
  return urls;
}

function getReciterAyahCandidates(reciterId, surahNum, ayahNum) {
  var sPadded = String(surahNum).padStart(3, '0');
  var aPadded = String(ayahNum).padStart(3, '0');
  var m = RECITER_AUDIO_MANIFEST[reciterId];
  var urls = [];
  if (m && Array.isArray(m.ayahServers) && m.ayahServers.length) {
    m.ayahServers.forEach(function(srv) {
      urls.push(srv + sPadded + aPadded + '.mp3');
    });
  }
  return urls;
}

if (typeof window !== 'undefined') {
  window.RECITER_SURAH_AVAILABILITY = RECITER_SURAH_AVAILABILITY;
  window.RECITER_AUDIO_MANIFEST = RECITER_AUDIO_MANIFEST;
  window.getReciterAvailableSurahs = getReciterAvailableSurahs;
  window.isSurahAvailableForReciter = isSurahAvailableForReciter;
  window.reciterSupportsAyahAudio = reciterSupportsAyahAudio;
  window.getReciterSurahCandidates = getReciterSurahCandidates;
  window.getReciterAyahCandidates = getReciterAyahCandidates;
}

// ── STARS (respects prefers-reduced-motion, batched lightweight canvas rendering) ──
if (typeof window !== 'undefined' && typeof document !== 'undefined') (function () {
  const c = document.getElementById('sc'); if (!c) return;
  const x = c.getContext('2d'); if (!x) return;
  const COLORS = ['#ffffff', '#fffde0', '#d0e8ff', '#f0d060'];
  let buckets = [[], [], [], []];
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let timerId = null;
  function rs() {
    c.width = innerWidth; c.height = innerHeight;
    buckets = [[], [], [], []];
    const maxStars = c.width < 900 ? 45 : 95;
    const n = Math.min(maxStars, Math.floor(c.width * c.height / 14000));
    for (let i = 0; i < n; i++) {
      const sz = Math.random() > 0.7 ? 2 : 1.5;
      buckets[i % 4].push({
        x: Math.floor(Math.random() * c.width),
        y: Math.floor(Math.random() * c.height),
        s: sz,
        a: 0.35 + Math.random() * 0.55,
      });
    }
  }
  function drawOnce() {
    x.clearRect(0, 0, c.width, c.height);
    for (let b = 0; b < 4; b++) {
      x.fillStyle = COLORS[b];
      const list = buckets[b];
      for (let i = 0; i < list.length; i++) {
        const v = list[i];
        x.globalAlpha = v.a;
        x.fillRect(v.x, v.y, v.s, v.s);
      }
    }
    x.globalAlpha = 1;
  }
  function startStars() {
    if (timerId) clearInterval(timerId);
    rs();
    drawOnce();
    if (!reducedMotion) {
      timerId = setInterval(function () {
        if (document.hidden) return;
        for (let b = 0; b < 4; b++) {
          const list = buckets[b];
          if (list.length) {
            const idx = Math.floor(Math.random() * list.length);
            list[idx].a = 0.3 + Math.random() * 0.65;
          }
        }
        drawOnce();
      }, 220);
    }
  }
  window.addEventListener('resize', function () {
    if (buckets[0].length) { rs(); drawOnce(); }
  });
  window.addEventListener('load', function () {
    setTimeout(startStars, 800);
  }, { once: true });
})();

// ── CURSOR ──
if (typeof window !== 'undefined' && typeof document !== 'undefined') (function () {
  if (!window.matchMedia('(pointer: fine)').matches) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const d = document.getElementById('cur'), t = document.getElementById('cur-t');
  if (!d || !t) return;
  let mx = 0, my = 0, tx = 0, ty = 0;
  let rafId = null;
  document.addEventListener('mousemove', e => {
    mx = e.clientX; my = e.clientY;
    d.style.left = mx - 5 + 'px'; d.style.top = my - 5 + 'px';
    if (!rafId) {
      rafId = requestAnimationFrame(updateTrailingCursor);
    }
  }, { passive: true });

  function updateTrailingCursor() {
    tx += (mx - tx) * 0.12;
    ty += (my - ty) * 0.12;
    t.style.left = tx - 14 + 'px';
    t.style.top = ty - 14 + 'px';
    if (Math.abs(mx - tx) > 0.1 || Math.abs(my - ty) > 0.1) {
      rafId = requestAnimationFrame(updateTrailingCursor);
    } else {
      rafId = null;
    }
  }
})();

// ── HIJRI DATE (cached Intl formatter) ──
var _hijriFmt = null;
function toHijri(date, adjustment) {
  date = date || new Date();
  if (typeof adjustment !== 'number') {
    try {
      adjustment = parseInt(localStorage.getItem('nq_hijri_adj') || '0', 10);
      if (isNaN(adjustment)) adjustment = 0;
    } catch (e) {
      adjustment = 0;
    }
  }
  const d = new Date(date.getTime() + adjustment * 86400000);
  try {
    if (!_hijriFmt) {
      _hijriFmt = new Intl.DateTimeFormat('en-US-u-ca-islamic-umalqura', {
        day: 'numeric',
        month: 'numeric',
        year: 'numeric'
      });
    }
    const parts = _hijriFmt.formatToParts(d);
    let y = 1445, m = 1, day = 1;
    parts.forEach(p => {
      if (p.type === 'year') y = parseInt(p.value, 10);
      if (p.type === 'month') m = parseInt(p.value, 10);
      if (p.type === 'day') day = parseInt(p.value, 10);
    });
    return { day: day, month: m - 1, year: y };
  } catch (err) {
    const jd = Math.floor(d.getTime() / 86400000) + 2440587.5;
    let l = Math.floor(jd) - 1948440 + 10632, n = Math.floor((l - 1) / 10631);
    l = l - 10631 * n + 354;
    const j = Math.floor((10985 - l) / 5316) * Math.floor((50 * l) / 17719) + Math.floor(l / 5670) * Math.floor((43 * l) / 15238);
    l = l - Math.floor((30 - j) / 15) * Math.floor((17719 * j) / 50) - Math.floor(j / 16) * Math.floor((15238 * j) / 43) + 29;
    return { day: l - Math.floor((709 * Math.floor((24 * l) / 709)) / 24), month: Math.floor((24 * l) / 709) - 1, year: 30 * n + j - 30 };
  }
}
if (typeof window !== 'undefined') {
  window.toHijri = toHijri;
}
const HM = ['Muharram', 'Safar', 'Rabi I', 'Rabi II', 'Jumada I', 'Jumada II', 'Rajab', "Sha'ban", 'Ramadan', 'Shawwal', "Dhul Qa'dah", 'Dhul Hijjah'];
const HMA = ['مُحَرَّم', 'صَفَر', 'رَبِيع الأَوَّل', 'رَبِيع الآخِر', 'جُمَادَى الأُولَى', 'جُمَادَى الآخِرَة', 'رَجَب', 'شَعْبَان', 'رَمَضَان', 'شَوَّال', 'ذُو القَعْدَة', 'ذُو الحِجَّة'];
if (typeof window !== 'undefined') {
  window.HM = HM;
  window.HMA = HMA;
}

// ── CLOCK ──
if (typeof window !== 'undefined' && typeof document !== 'undefined') (function () {
  const D = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let lastDayKey = '';
  let _timerStarted = false;
  function upd() {
    if (!document.getElementById('ct') && !document.getElementById('hd')) return;
    const n = new Date();
    const h = String(n.getHours()).padStart(2, '0'), m = String(n.getMinutes()).padStart(2, '0'), s = String(n.getSeconds()).padStart(2, '0');
    set('ct', `${h}:${m}:${s}`);
    const dayKey = `${n.getFullYear()}-${n.getMonth()}-${n.getDate()}`;
    if (dayKey !== lastDayKey) {
      lastDayKey = dayKey;
      set('cd', `${D[n.getDay()]}, ${M[n.getMonth()]} ${n.getDate()}, ${n.getFullYear()}`);
      const hj = toHijri(n);
      set('ch', `${hj.day} ${HM[hj.month]} ${hj.year} AH`);
      set('hd', hj.day); set('hm', `${HM[hj.month]} ${hj.year} AH`); set('ha', HMA[hj.month]);
    }
  }
  function startClock() {
    if (_timerStarted) return;
    _timerStarted = true;
    upd();
    setInterval(upd, 1000);
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(function () { setTimeout(startClock, 80); });
  } else {
    setTimeout(startClock, 80);
  }
})();

// ── DOM HELPER ──
function set(id, v) { const e = document.getElementById(id); if (e) e.textContent = v; }

// ── ASTRONOMICAL OFFLINE PRAYER TIMES CALCULATION ──
function getTimeZoneOffsetHours(timeZone, date) {
  if (!timeZone || typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') return null;
  try {
    var fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone,
      timeZoneName: 'longOffset'
    });
    var parts = fmt.formatToParts(date || new Date());
    var tzPart = '';
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].type === 'timeZoneName') {
        tzPart = parts[i].value;
        break;
      }
    }
    if (tzPart === 'GMT' || tzPart === 'UTC') return 0;
    var m = tzPart.match(/(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?/);
    if (m) {
      var sign = m[1] === '-' ? -1 : 1;
      var hrs = parseInt(m[2], 10);
      var mins = parseInt(m[3] || '0', 10);
      return sign * (hrs + mins / 60);
    }
  } catch (e) { /* unsupported IANA timezone */ }
  return null;
}

function inferTimeZoneFromCoords(lat, lng) {
  // Central Asia (Kazakhstan unified to UTC+5 since March 2024; Kyrgyzstan stays UTC+6)
  if (lat >= 39.1 && lat <= 43.05 && lng >= 70.8 && lng <= 80.4) return 'Asia/Bishkek';
  if (lat >= 35.5 && lat <= 43.1 && lng >= 52.5 && lng <= 71.5) return 'Asia/Tashkent';
  if (lat >= 43.05 && lat <= 54.5 && lng >= 46.5 && lng <= 87.3 && !(lat >= 53.5 && lng >= 72.5)) {
    return 'Asia/Almaty';
  }
  // Middle East & North Africa
  if (lat >= 12.5 && lat <= 32.2 && lng >= 34.5 && lng <= 51.5) return 'Asia/Riyadh';
  if (lat >= 16.5 && lat <= 26.5 && lng > 51.5 && lng <= 60.0) return 'Asia/Dubai';
  if (lat >= 25.0 && lat <= 38.8 && lng >= 44.5 && lng <= 61.5) return 'Asia/Tehran';
  if (lat >= 22.0 && lat <= 31.7 && lng >= 24.7 && lng < 34.5) return 'Africa/Cairo';
  if (lat >= 27.6 && lat <= 36.0 && lng >= -13.2 && lng <= -1.0) return 'Africa/Casablanca';
  // Turkey & Europe (DST-aware via Intl)
  if (lat >= 35.8 && lat <= 42.2 && lng >= 25.6 && lng <= 44.9) return 'Europe/Istanbul';
  if (lat >= 49.5 && lat <= 61.0 && lng >= -10.8 && lng <= 2.0) return 'Europe/London';
  if (lat >= 74.0 && lat <= 81.5 && lng >= 10.0 && lng <= 34.0) return 'Arctic/Longyearbyen';
  if (lat >= 55.0 && lat <= 71.5 && lng >= 4.5 && lng <= 24.5) return 'Europe/Oslo';
  if (lat >= 59.5 && lat <= 70.5 && lng > 24.5 && lng <= 31.5) return 'Europe/Helsinki';
  if (lat >= 36.0 && lat <= 55.5 && lng >= -9.5 && lng <= 15.0) return 'Europe/Paris';
  if (lat >= 34.5 && lat < 44.0 && lng > 15.0 && lng < 25.6) return 'Europe/Athens';
  if (lat >= 44.0 && lat <= 55.5 && lng > 15.0 && lng <= 24.5) return 'Europe/Warsaw';
  // Russia
  if (lat >= 54.3 && lat <= 55.3 && lng >= 19.6 && lng <= 22.9) return 'Europe/Kaliningrad';
  if (lat >= 43.0 && lat <= 71.0 && lng >= 28.0 && lng <= 48.5) return 'Europe/Moscow';
  if (lat >= 51.0 && lat <= 69.0 && lng > 48.5 && lng <= 54.5) return 'Europe/Samara';
  if (lat >= 54.0 && lat <= 71.0 && lng > 54.5 && lng <= 68.0) return 'Asia/Yekaterinburg';
  if (lat >= 54.5 && lat <= 72.0 && lng > 68.0 && lng <= 89.0) return 'Asia/Novosibirsk';
  // South, East & Southeast Asia
  if (lat >= 23.5 && lat <= 37.1 && lng >= 60.8 && lng <= 75.5) return 'Asia/Karachi';
  if (lat >= 20.7 && lat <= 26.7 && lng >= 88.0 && lng <= 92.7) return 'Asia/Dhaka';
  if (lat >= 6.5 && lat <= 35.5 && lng >= 68.1 && lng <= 97.4) return 'Asia/Kolkata';
  if (lat >= 1.1 && lat <= 7.4 && lng >= 99.6 && lng <= 119.3) return 'Asia/Kuala_Lumpur';
  if (lat >= -9.5 && lat <= 5.5 && lng >= 95.0 && lng <= 115.0) return 'Asia/Jakarta';
  if (lat >= 18.0 && lat <= 53.5 && lng >= 73.5 && lng <= 135.0) return 'Asia/Shanghai';
  if (lat >= 24.0 && lat <= 45.6 && lng >= 122.9 && lng <= 146.0) return 'Asia/Tokyo';
  // North America
  if (lat >= 15.0 && lat <= 72.0 && lng >= -67.0 && lng <= -52.0) return 'America/Halifax';
  if (lat >= 24.0 && lat <= 72.0 && lng >= -85.0 && lng < -67.0) return 'America/New_York';
  if (lat >= 24.0 && lat <= 72.0 && lng >= -102.0 && lng < -85.0) return 'America/Chicago';
  if (lat >= 24.0 && lat <= 72.0 && lng >= -115.0 && lng < -102.0) return 'America/Denver';
  if (lat >= 24.0 && lat <= 72.0 && lng >= -125.0 && lng < -115.0) return 'America/Los_Angeles';
  return null;
}

function resolveCoordsTimeZoneOffset(latitude, longitude, date, explicitTimeZone) {
  if (explicitTimeZone) {
    var explicitOff = getTimeZoneOffsetHours(explicitTimeZone, date);
    if (explicitOff !== null && !isNaN(explicitOff)) return explicitOff;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      var raw = localStorage.getItem('last_coords');
      if (raw) {
        var saved = JSON.parse(raw);
        if (saved && saved.tz && Math.abs(saved.lat - latitude) < 0.15 && Math.abs(saved.lng - longitude) < 0.15) {
          var savedOff = getTimeZoneOffsetHours(saved.tz, date);
          if (savedOff !== null && !isNaN(savedOff)) return savedOff;
        }
      }
    } catch (e) { /* ignore storage errors */ }
  }
  var guessedTz = inferTimeZoneFromCoords(latitude, longitude);
  if (guessedTz) {
    var guessedOff = getTimeZoneOffsetHours(guessedTz, date);
    if (guessedOff !== null && !isNaN(guessedOff)) return guessedOff;
  }
  return Math.max(-12, Math.min(14, Math.round(longitude / 15)));
}

function _formatAladhanDate(d) {
  d = d || new Date();
  var dd = String(d.getDate()).padStart(2, '0');
  var mm = String(d.getMonth() + 1).padStart(2, '0');
  var yyyy = d.getFullYear();
  return dd + '-' + mm + '-' + yyyy;
}

function _saveLastCoords(lat, lng, tz) {
  if (typeof localStorage === 'undefined') return;
  try {
    var prevTz = null;
    var raw = localStorage.getItem('last_coords');
    if (raw) {
      var prev = JSON.parse(raw);
      if (prev && prev.tz && Math.abs(prev.lat - lat) < 0.15 && Math.abs(prev.lng - lng) < 0.15) {
        prevTz = prev.tz;
      }
    }
    localStorage.setItem('last_coords', JSON.stringify({ lat: lat, lng: lng, tz: tz || prevTz || null }));
  } catch (e) {
    console.warn('Error saving last_coords:', e);
  }
}

function calculateOfflinePrayerTimes(latitude, longitude, date, options) {
  date = date || new Date();
  options = options || {};
  var rad = function(d) { return d * Math.PI / 180; };
  var deg = function(r) { return r * 180 / Math.PI; };
  var fixHour = function(h) { h = h - 24 * Math.floor(h / 24); return h < 0 ? h + 24 : h; };
  var fixAngle = function(a) { a = a - 360 * Math.floor(a / 360); return a < 0 ? a + 360 : a; };

  var methods = {
    1: { fajr: 18, isha: 18 },           // Karachi
    2: { fajr: 15, isha: 15 },           // ISNA
    3: { fajr: 18, isha: 17 },           // MWL (default)
    4: { fajr: 18.5, ishaInterval: 90 }, // Makkah Umm al-Qura
    5: { fajr: 19.5, isha: 17.5 },       // Egyptian Authority
    13: { fajr: 18, isha: 17, tune: { sunrise: -7, dhuhr: 5, asr: 4, maghrib: 7 } }, // Diyanet
    14: { fajr: 16, isha: 15 }           // SAMRF Russia
  };

  var methodId = options.method || 3;
  var method = methods[methodId] || methods[3];
  var asrHanafi = options.hanafi !== undefined
    ? !!options.hanafi
    : (options.school === 1 || options.school === 'Hanafi');
  var highLatMethod = options.highLatitude || 'AngleBased';

  var year = date.getFullYear();
  var month = date.getMonth() + 1;
  var day = date.getDate();
  var timezone = typeof options.timezone === 'number'
    ? options.timezone
    : resolveCoordsTimeZoneOffset(latitude, longitude, date, options.timeZone);
  // Julian Day at local noon (~12h - timezone/24) improves accuracy across longitude/timezone boundaries
  var D = (367 * year) - Math.floor((7 * (year + Math.floor((month + 9) / 12))) / 4)
    + Math.floor((275 * month) / 9) + day - 730531.5 + (0.5 - timezone / 24);

  var L = fixAngle(280.461 + 0.9856474 * D);
  var M = fixAngle(357.528 + 0.9856003 * D);
  var Lambda = fixAngle(L + 1.915 * Math.sin(rad(M)) + 0.020 * Math.sin(rad(2 * M)));
  var obliq = 23.439 - 0.0000004 * D;
  var alpha = deg(Math.atan2(Math.cos(rad(obliq)) * Math.sin(rad(Lambda)), Math.cos(rad(Lambda)))) / 15;
  var delta = deg(Math.asin(Math.sin(rad(obliq)) * Math.sin(rad(Lambda))));
  var equationOfTime = (L / 15) - fixHour(alpha);
  if (equationOfTime > 12) equationOfTime -= 24;
  if (equationOfTime < -12) equationOfTime += 24;

  var noon = fixHour(12 + timezone - (longitude / 15) - equationOfTime);
  var safeLat = Math.max(-89.9, Math.min(89.9, latitude));

  var sunAngleRes = function(angle, direction, useLat) {
    var effLat = Math.max(-89.9, Math.min(89.9, useLat !== undefined ? useLat : safeLat));
    var val = (-Math.sin(rad(angle)) - Math.sin(rad(effLat)) * Math.sin(rad(delta))) /
              (Math.cos(rad(effLat)) * Math.cos(rad(delta)));
    if (val > 1) return { time: null, extreme: 1 };   // Polar night (below threshold)
    if (val < -1) return { time: null, extreme: -1 }; // Polar day (above threshold)
    var hourAngle = deg(Math.acos(val)) / 15;
    return { time: fixHour(noon + (direction * hourAngle)), extreme: 0 };
  };

  var asrTime = function() {
    var diff = Math.abs(safeLat - delta);
    var shadowFactor = asrHanafi ? 2 : 1;
    var x = shadowFactor + Math.tan(rad(diff));
    var alt = x === 0 ? 90 : deg(Math.atan(1 / x));
    var val = (Math.sin(rad(alt)) - Math.sin(rad(safeLat)) * Math.sin(rad(delta))) /
              (Math.cos(rad(safeLat)) * Math.cos(rad(delta)));
    if (val > 1 || val < -1) return fixHour(noon + (asrHanafi ? 0.65 : 0.4));
    var hourAngle = deg(Math.acos(val)) / 15;
    return fixHour(noon + hourAngle);
  };

  var sunriseRes = sunAngleRes(0.833, -1);
  var maghribRes = sunAngleRes(0.833, 1);
  var fajrRes = sunAngleRes(method.fajr, -1);
  var ishaRes = method.ishaInterval ? { time: null, extreme: 0 } : sunAngleRes(method.isha, 1);

  var sunriseFloat = sunriseRes.time;
  var maghribFloat = maghribRes.time;
  var fajrFloat = fajrRes.time;
  var ishaFloat = method.ishaInterval
    ? (maghribFloat !== null ? fixHour(maghribFloat + method.ishaInterval / 60) : null)
    : ishaRes.time;

  if (sunriseFloat !== null && maghribFloat !== null && highLatMethod !== 'None') {
    var nightPortion = fixHour(24 - maghribFloat + sunriseFloat);
    if (fajrFloat === null) {
      var fajrDiff = highLatMethod === 'NightMiddle'
        ? nightPortion / 2
        : highLatMethod === 'OneSeventh'
          ? nightPortion / 7
          : (method.fajr / 60) * nightPortion;
      fajrFloat = fixHour(sunriseFloat - fajrDiff);
    }
    if (ishaFloat === null && !method.ishaInterval) {
      var ishaDiff = highLatMethod === 'NightMiddle'
        ? nightPortion / 2
        : highLatMethod === 'OneSeventh'
          ? nightPortion / 7
          : (method.isha / 60) * nightPortion;
      ishaFloat = fixHour(maghribFloat + ishaDiff);
    }
  } else if (sunriseRes.extreme === -1 || maghribRes.extreme === -1) {
    // Polar day (Midnight sun): virtual sunrise & sunset meet at solar midnight
    sunriseFloat = fixHour(noon - 12);
    maghribFloat = fixHour(noon + 12);
    if (fajrFloat === null) fajrFloat = sunriseFloat;
    if (ishaFloat === null) {
      ishaFloat = method.ishaInterval ? fixHour(maghribFloat + method.ishaInterval / 60) : maghribFloat;
    }
  } else if (sunriseFloat === null || maghribFloat === null) {
    // Polar night: virtual sunrise & sunset meet at solar noon; preserve twilight Fajr/Isha when present
    sunriseFloat = noon;
    maghribFloat = noon;
    var refLat = safeLat >= 0 ? 48.5 : -48.5;
    if (fajrFloat === null) {
      fajrFloat = sunAngleRes(method.fajr, -1, refLat).time;
      if (fajrFloat === null) fajrFloat = fixHour(noon - 3);
    }
    if (ishaFloat === null) {
      ishaFloat = method.ishaInterval
        ? fixHour(maghribFloat + method.ishaInterval / 60)
        : sunAngleRes(method.isha, 1, refLat).time;
      if (ishaFloat === null) ishaFloat = fixHour(noon + 3);
    }
  }

  var dhuhrFloat = noon;
  var asrFloat = asrTime();
  if (method.tune) {
    if (method.tune.fajr) fajrFloat = fixHour(fajrFloat + method.tune.fajr / 60);
    if (method.tune.sunrise) sunriseFloat = fixHour(sunriseFloat + method.tune.sunrise / 60);
    if (method.tune.dhuhr) dhuhrFloat = fixHour(dhuhrFloat + method.tune.dhuhr / 60);
    if (method.tune.asr) asrFloat = fixHour(asrFloat + method.tune.asr / 60);
    if (method.tune.maghrib) maghribFloat = fixHour(maghribFloat + method.tune.maghrib / 60);
    if (method.tune.isha) ishaFloat = fixHour(ishaFloat + method.tune.isha / 60);
  }

  var toHHMM = function(floatHour) {
    if (floatHour === null || isNaN(floatHour)) return '00:00';
    floatHour = fixHour(floatHour + 0.5 / 60);
    var h = Math.floor(floatHour);
    var m = Math.floor((floatHour - h) * 60);
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  };

  return {
    Fajr: toHHMM(fajrFloat),
    Sunrise: toHHMM(sunriseFloat),
    Dhuhr: toHHMM(dhuhrFloat),
    Asr: toHHMM(asrFloat),
    Maghrib: toHHMM(maghribFloat),
    Isha: toHHMM(ishaFloat)
  };
}

function calculateQiblaBearing(latitude, longitude) {
  var mLat = 21.4225 * Math.PI / 180;
  var mLon = 39.8262 * Math.PI / 180;
  var lat = latitude * Math.PI / 180;
  var lon = longitude * Math.PI / 180;
  var dLon = mLon - lon;
  var y = Math.sin(dLon) * Math.cos(mLat);
  var x = Math.cos(lat) * Math.sin(mLat) - Math.sin(lat) * Math.cos(mLat) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function calculateQiblaDistanceKm(latitude, longitude) {
  var R = 6371;
  var mLat = 21.4225 * Math.PI / 180;
  var mLon = 39.8262 * Math.PI / 180;
  var lat = latitude * Math.PI / 180;
  var lon = longitude * Math.PI / 180;
  var dLat = mLat - lat;
  var dLon = mLon - lon;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos(lat) * Math.cos(mLat) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return Math.round(R * 2 * Math.asin(Math.sqrt(a)));
}

if (typeof window !== 'undefined') {
  window.calculateOfflinePrayerTimes = calculateOfflinePrayerTimes;
  window.calculateQiblaBearing = calculateQiblaBearing;
  window.calculateQiblaDistanceKm = calculateQiblaDistanceKm;
}

// ── PRAYER SETTINGS & OFFLINE ENGINE ──
function getPrayerSettings() {
  var method = 3; // Default MWL
  var school = 0; // Default Shafi / Standard
  try {
    var m = localStorage.getItem('nq_prayer_method');
    if (m !== null && !isNaN(parseInt(m, 10))) {
      method = parseInt(m, 10);
    }
    var s = localStorage.getItem('nq_prayer_school');
    if (s !== null && !isNaN(parseInt(s, 10))) {
      school = parseInt(s, 10);
    }
  } catch (e) {
    console.warn('Error reading prayer settings from localStorage:', e);
  }
  return { method: method, school: school, hanafi: school === 1 };
}
if (typeof window !== 'undefined') window.getPrayerSettings = getPrayerSettings;

// ── PRAYER TIMES ──
function loadPrayer(userInitiated) {
  var settings = getPrayerSettings();
  var now = new Date();
  var dateStr = _formatAladhanDate(now);
  var cacheKey = 'prayer_cache_' + dateStr + '_' + settings.method + '_' + settings.school;
  var PRAYER_CACHE_TTL = 30 * 60 * 1000;
  var cached = null;
  try {
    var raw = localStorage.getItem(cacheKey);
    if (raw) {
      var parsed = JSON.parse(raw);
      if (Date.now() - parsed.ts < PRAYER_CACHE_TTL) cached = parsed.data;
    }
  } catch(e) {
    console.warn('Error reading prayer cache:', e);
  }
  if (cached && !userInitiated) {
    var t = cached;
    set('ft', t.Fajr); set('srt', t.Sunrise); set('dt', t.Dhuhr);
    set('at', t.Asr); set('mt', t.Maghrib); set('it', t.Isha);
    hlPrayer(t); schedulePrayer(t);
    return;
  }

  var err = function() {
    var lastCoords = null;
    try {
      var raw = localStorage.getItem('last_coords');
      if (raw) lastCoords = JSON.parse(raw);
    } catch(e) {
      console.warn('Error reading last_coords:', e);
    }
    var la = lastCoords ? lastCoords.lat : 21.3891;
    var lo = lastCoords ? lastCoords.lng : 39.8579;
    var t = calculateOfflinePrayerTimes(la, lo, new Date(), {
      method: settings.method,
      hanafi: settings.hanafi,
      timeZone: lastCoords && lastCoords.tz ? lastCoords.tz : undefined
    });
    set('ft', t.Fajr); set('srt', t.Sunrise); set('dt', t.Dhuhr);
    set('at', t.Asr); set('mt', t.Maghrib); set('it', t.Isha);
    hlPrayer(t); schedulePrayer(t);
    const b = document.querySelector('.pbar .bsm');
    if (b) b.textContent = "📍 Offline Calc";
  };
  var fetchPrayer = function (la, lo) {
    _saveLastCoords(la, lo);
    fetch(`${API_BASE}/prayer-times/?lat=${la}&lng=${lo}&method=${settings.method}&school=${settings.school}&date=${dateStr}`)
      .then(r => r.json()).then(d => {
        if (!d || !d.data || !d.data.timings) throw new Error('Invalid prayer data response');
        const t = d.data.timings;
        _saveLastCoords(la, lo, d.data.meta && d.data.meta.timezone);
        try { localStorage.setItem(cacheKey, JSON.stringify({ts: Date.now(), data: t})); } catch(e) {
          console.warn('Error saving prayer cache:', e);
        }
        set('ft', t.Fajr); set('srt', t.Sunrise); set('dt', t.Dhuhr);
        set('at', t.Asr); set('mt', t.Maghrib); set('it', t.Isha);
        hlPrayer(t); schedulePrayer(t);
        const b = document.querySelector('.pbar .bsm');
        if (b) b.textContent = "📍 My Location";
      }).catch(err);
  };
  var fb = async function () {
    try {
      var lastRaw = localStorage.getItem('last_coords');
      if (lastRaw && !userInitiated) {
        var c = JSON.parse(lastRaw);
        if (c && typeof c.lat === 'number' && typeof c.lng === 'number') {
          return fetchPrayer(c.lat, c.lng);
        }
      }
    } catch (e) { /* ignore */ }
    err();
  };
  if (!userInitiated || typeof navigator === 'undefined' || !navigator.geolocation) {
    return fb();
  }
  navigator.geolocation.getCurrentPosition(
    function (pos) { fetchPrayer(pos.coords.latitude, pos.coords.longitude); },
    async function () {
      try {
        let r = await fetch('https://ipapi.co/json/');
        let d = await r.json();
        if (d && d.latitude && d.longitude) return fetchPrayer(d.latitude, d.longitude);
      } catch(e) { console.warn('ipapi lookup failed:', e); }
      fb();
    },
    { timeout: 7000 }
  );
}
if (typeof window !== 'undefined') window.loadPrayer = loadPrayer;

function _parseHHMMMinutes(s) {
  if (!s || typeof s !== 'string') return NaN;
  var m = s.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return NaN;
  var h = parseInt(m[1], 10), min = parseInt(m[2], 10);
  return isNaN(h) || isNaN(min) ? NaN : h * 60 + min;
}

function hlPrayer(t) {
  if (!t) return;
  const cur = new Date().getHours() * 60 + new Date().getMinutes();
  const ps = [
    { id: 'fi', m: _parseHHMMMinutes(t.Fajr) },
    { id: 'si', m: _parseHHMMMinutes(t.Sunrise) },
    { id: 'di', m: _parseHHMMMinutes(t.Dhuhr) },
    { id: 'ai', m: _parseHHMMMinutes(t.Asr) },
    { id: 'mi', m: _parseHHMMMinutes(t.Maghrib) },
    { id: 'ii', m: _parseHHMMMinutes(t.Isha) }
  ];
  ps.forEach(p => { const e = document.getElementById(p.id); if (e) e.classList.remove('on'); });
  for (let i = ps.length - 1; i >= 0; i--) {
    if (!isNaN(ps[i].m) && cur >= ps[i].m) {
      const e = document.getElementById(ps[i].id);
      if (e) { e.classList.add('on'); break; }
    }
  }
}

function schedulePrayer(t) {
  _prayerTimers.forEach(function(id) { clearTimeout(id); });
  _prayerTimers = [];
  if (!t) return;
  ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'].forEach(function(nm) {
    const mins = _parseHHMMMinutes(t[nm]);
    if (isNaN(mins)) return;
    const h = Math.floor(mins / 60), m = mins % 60;
    const now = new Date(), tgt = new Date(); tgt.setHours(h, m, 0, 0);
    const diff = tgt - now;
    if (diff > 0 && diff < 86400000) _prayerTimers.push(setTimeout(function() { showAdhan(nm, t[nm]); }, diff));
  });
}

function populateAdhanReciterSelect() {
  var sel = document.getElementById('adhanReciterSel');
  if (!sel || typeof document === 'undefined') return;
  sel.innerHTML = '';
  RECITERS.forEach(function(r) {
    var opt = document.createElement('option');
    opt.value = r.id;
    opt.textContent = r.en;
    sel.appendChild(opt);
  });
  var savedReciter = NoorStorage.get('adhan_reciter', 'mishary_alafasy') || 'mishary_alafasy';
  if (savedReciter === 'mishary') savedReciter = 'mishary_alafasy';
  sel.value = savedReciter;
}

function showAdhan(nm, time) {
  const b = document.getElementById('adhan'); if (!b) return;
  set('adn', `Time for ${nm} Prayer`); set('ads', `${time} — ${nm} prayer time`);
  var savedReciter = NoorStorage.get('adhan_reciter', 'mishary_alafasy') || 'mishary_alafasy';
  var sel = document.getElementById('adhanReciterSel');
  if (sel) sel.value = savedReciter;
  b.classList.add('show');
  // Play adhan audio for selected reciter
  var reciter = savedReciter;
  var reciterObj = RECITERS.find(function(r) { return r.id === reciter || (reciter === 'mishary' && r.id === 'mishary_alafasy'); });
  if (reciterObj) {
    var adhanAud = document.getElementById('adhan-audio');
    if (!adhanAud) {
      adhanAud = document.createElement('audio');
      adhanAud.id = 'adhan-audio';
      document.body.appendChild(adhanAud);
    }
    var adhanUrls = getReciterSurahCandidates(reciterObj.id, 1);
    if (!adhanUrls.length) adhanUrls = getReciterSurahCandidates('mishary_alafasy', 1);
    var adhanIdx = 0;
    var tryAdhan = function() {
      if (adhanIdx >= adhanUrls.length) return;
      adhanAud.src = adhanUrls[adhanIdx++];
      adhanAud.play().catch(function(err) {
        if (err && err.name === 'NotAllowedError') {
          console.info('Adhan audio autoplay blocked by browser policy; user interaction needed.');
        } else if (err && err.name !== 'AbortError') {
          tryAdhan();
        }
      });
    };
    adhanAud.onerror = tryAdhan;
    tryAdhan();
  }
}
function closeAdhan() {
  const b = document.getElementById('adhan');
  if (b) b.classList.remove('show');
  var adhanAud = document.getElementById('adhan-audio');
  if (adhanAud) { adhanAud.pause(); adhanAud.currentTime = 0; }
}

function changeAdhanReciter(val) {
  NoorStorage.set('adhan_reciter', val);
  var sel = document.getElementById('adhanReciterSel');
  if (sel && sel.value !== val) sel.value = val;
  if (typeof NoorAuth !== 'undefined' && NoorAuth.isAuthenticated() && typeof window !== 'undefined' && typeof window.authFetch === 'function') {
    window.authFetch(`${API_BASE}/notifications/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prayer_name: 'fajr', adhan_reciter: val, is_enabled: true }),
    }).catch(function () { /* ignore offline notification sync error */ });
  }
}

// ── SCROLL ANIMATION ──
if (typeof window !== 'undefined' && typeof document !== 'undefined' && typeof IntersectionObserver !== 'undefined') (function () {
  var obs = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) e.target.classList.add('vis'); });
  }, { threshold: 0.08 });
  document.querySelectorAll('.fi').forEach(function (el) { obs.observe(el); });
})();

function _getActiveLang() {
  try {
    return (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) ||
      (typeof localStorage !== 'undefined' && localStorage.getItem('lang')) ||
      'en';
  } catch (e) {
    return 'en';
  }
}

// ── ONLINE / OFFLINE STATUS TRACKER ──
function initNetworkTracker() {
  if (typeof document === 'undefined' || !document.body) return;
  function getBanner() {
    var existing = document.getElementById('noor-offline-banner');
    if (existing) return existing;
    var banner = document.createElement('div');
    banner.id = 'noor-offline-banner';
    banner.className = 'noor-offline-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    var lang = _getActiveLang();
    var text = (lang === 'ru' ? 'Нет подключения к сети' : (lang === 'uz' ? "Internetga ulanish yo'q" : 'No internet connection'));
    var icSpan = document.createElement('span');
    icSpan.textContent = '⚡';
    var txtSpan = document.createElement('span');
    txtSpan.textContent = text;
    banner.appendChild(icSpan);
    banner.appendChild(document.createTextNode(' '));
    banner.appendChild(txtSpan);
    document.body.prepend(banner);
    return banner;
  }

  function updateStatus() {
    if (!navigator.onLine) {
      getBanner().classList.add('show');
    } else {
      var banner = document.getElementById('noor-offline-banner');
      if (banner && banner.classList.contains('show')) {
        banner.classList.remove('show');
        var lang = _getActiveLang();
        var backText = (lang === 'ru' ? 'Подключение к сети восстановлено' : (lang === 'uz' ? 'Internetga ulanish tiklandi' : 'Back online'));
        showToast(backText, 'success', 3000);
      }
    }
  }

  window.addEventListener('online', updateStatus);
  window.addEventListener('offline', updateStatus);
  if (!navigator.onLine) getBanner().classList.add('show');
}
if (typeof window !== 'undefined') window.initNetworkTracker = initNetworkTracker;

// ── RUNTIME CONFIG (AUDIO CDN) ──
async function _loadRuntimeConfig() {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  if (window.NQ_AUDIO_CDN_BASE !== undefined) return;
  try {
    var res = await fetch(`${API_BASE}/config/`);
    if (res.ok) {
      var cfg = await res.json();
      if (cfg && cfg.audioCdnBase) {
        window.NQ_AUDIO_CDN_BASE = String(cfg.audioCdnBase).replace(/\/+$/, '') + '/';
      }
    }
  } catch (e) { /* Static/offline deployments operate without backend config */ }
}

// ── IN-MEMORY ACCESS TOKEN + HTTPONLY COOKIE AUTH MANAGER ──
const NoorAuth = (function () {
  var _accessToken = null;
  var _username = null;
  var _refreshPromise = null;

  function _syncUIState() {
    if (typeof document === 'undefined' || !document.body) return;
    var hasSession = !!(_accessToken && isTokenValid(_accessToken, 5)) || isHintActive();
    if (hasSession) {
      document.body.classList.add('is-logged-in');
      var uname = _username || getUsername();
      if (uname) {
        document.querySelectorAll('[data-username]').forEach(function (el) { el.textContent = uname; });
      }
    } else {
      document.body.classList.remove('is-logged-in');
    }
  }

  function isHintActive() {
    try { return localStorage.getItem('nq_session_hint') === '1'; } catch (e) { return false; }
  }

  function setSession(data) {
    if (data && data.access) _accessToken = data.access;
    if (data && data.username) {
      _username = data.username;
      try { localStorage.setItem('nq_username_hint', data.username); } catch (e) { /* ignore */ }
    }
    try { localStorage.setItem('nq_session_hint', '1'); } catch (e) { /* ignore */ }
    _syncUIState();
  }

  function clearSession() {
    _accessToken = null;
    _username = null;
    try {
      ['nq_session_hint', 'nq_username_hint', 'username', 'access_token', 'refresh_token', 'nq_access_token', 'nq_refresh_token', 'prayer_cache'].forEach(function (k) {
        localStorage.removeItem(k);
      });
      Object.keys(localStorage).forEach(function (k) {
        if (k.indexOf('prayer_cache_') === 0) localStorage.removeItem(k);
      });
    } catch (e) { /* ignore */ }
    _syncUIState();
  }

  function getAccessToken() { return _accessToken; }

  function getUsername() {
    if (_username) return _username;
    try { return localStorage.getItem('nq_username_hint') || ''; } catch (e) { return ''; }
  }

  function isAuthenticated() {
    return !!(_accessToken && isTokenValid(_accessToken, 5)) || isHintActive();
  }

  async function refreshAccessToken() {
    if (_refreshPromise) return _refreshPromise;
    _refreshPromise = (async function () {
      var res = await fetch(`${API_BASE}/auth/refresh/`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        clearSession();
        throw new Error('Refresh rejected');
      }
      var data = await res.json();
      if (!data || !data.access) {
        clearSession();
        throw new Error('Invalid refresh response');
      }
      setSession({ access: data.access, username: data.username || getUsername() });
      return data.access;
    })().finally(function () {
      _refreshPromise = null;
    });
    return _refreshPromise;
  }

  async function restoreSession() {
    if (_accessToken && isTokenValid(_accessToken, 30)) {
      _syncUIState();
      return _accessToken;
    }
    if (!isHintActive()) {
      _syncUIState();
      return null;
    }
    try {
      return await refreshAccessToken();
    } catch (e) {
      return null;
    }
  }

  return {
    setSession: setSession,
    clearSession: clearSession,
    getAccessToken: getAccessToken,
    getUsername: getUsername,
    isAuthenticated: isAuthenticated,
    refreshAccessToken: refreshAccessToken,
    restoreSession: restoreSession,
    syncUIState: _syncUIState,
  };
})();
if (typeof window !== 'undefined') window.NoorAuth = NoorAuth;

// ── SERVICE WORKER REGISTRATION & GLOBAL DELEGATION ──
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  var _isLocalHost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || _isLocalHost)) {
    window.addEventListener('load', function () {
      var swPath = window.location.pathname.includes('/pages/') ? '../sw.js' : 'sw.js';
      navigator.serviceWorker.register(swPath).catch(function (err) {
        console.warn('Service worker registration error:', err);
      });
    });
  }

  function _activateAsyncFonts() {
    var gf = document.getElementById('noorFonts');
    if (gf && gf.media === 'print') gf.media = 'all';
  }

  document.addEventListener('DOMContentLoaded', function () {
    _activateAsyncFonts();
    initNetworkTracker();
    applyReadingSettings();

    setTimeout(function () {
      _loadRuntimeConfig();
      NoorAuth.restoreSession();
      NoorAudioManager.init();
    }, 60);

    document.querySelectorAll('.mob-nav a, .mob-nav button').forEach(function (el) {
      el.addEventListener('click', function () {
        if (navigator.vibrate) navigator.vibrate(12);
      });
    });

    populateAdhanReciterSelect();
    var adhanSel = document.getElementById('adhanReciterSel');
    if (adhanSel) {
      adhanSel.addEventListener('change', function () { changeAdhanReciter(this.value); });
    }

    document.addEventListener('click', function (e) {
      var trigger = e.target.closest('.dropdown > a, .dropdown > .nav-trigger');
      if (trigger) {
        e.preventDefault();
        e.stopPropagation();
        var parent = trigger.parentElement;
        var wasActive = parent.classList.contains('active');
        document.querySelectorAll('.dropdown.active').forEach(function (d) {
          d.classList.remove('active');
          var t = d.querySelector('.nav-trigger');
          if (t) t.setAttribute('aria-expanded', 'false');
        });
        if (!wasActive) {
          parent.classList.add('active');
          trigger.setAttribute('aria-expanded', 'true');
        }
        return;
      }
      if (!e.target.closest('.dropdown')) {
        document.querySelectorAll('.dropdown.active').forEach(function (d) {
          d.classList.remove('active');
          var t = d.querySelector('.nav-trigger');
          if (t) t.setAttribute('aria-expanded', 'false');
        });
      }

      var actEl = e.target.closest('[data-action]');
      if (!actEl) return;
      var action = actEl.getAttribute('data-action');
      if (action === 'toggle-mobile-account') {
        window.toggleMobileAccount();
      } else if (action === 'toggle-lang') {
        window.toggleLanguageMenu();
      } else if (action === 'logout') {
        window.doLogout();
      } else if (action === 'load-prayer') {
        loadPrayer(true);
      } else if (action === 'close-adhan') {
        closeAdhan();
      } else if (action === 'reload') {
        window.location.reload();
      } else if (action === 'go-quran') {
        window.location.href = '/pages/quran.html';
      } else if (action === 'filter-reset' && typeof window.filterS === 'function') {
        window.filterS('');
      } else if (action === 'open-surah' && typeof window.openS === 'function') {
        var sn = parseInt(actEl.getAttribute('data-surah'), 10);
        if (sn) window.openS(sn);
      } else if (action === 'set-lang' && typeof window.setLanguage === 'function') {
        var lang = actEl.getAttribute('data-lang');
        if (lang) window.setLanguage(lang);
        var panel = document.getElementById('lang-panel');
        if (panel) panel.remove();
      }
    });

    setTimeout(function () {
      if (document.getElementById('ft')) loadPrayer(false);
      if (document.getElementById('pbgrid')) loadPrayerBig(false);
    }, 0);
    setTimeout(function () {
      if (document.getElementById('rg')) loadReciters();
      if (document.getElementById('ng')) loadNames();
    }, 24);
  });
}

if (typeof window !== 'undefined') {
  window.doLogout = async function () {
    try {
      await fetch(`${API_BASE}/auth/logout/`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (err) {
      console.warn('Backend logout failed or was offline:', err);
    } finally {
      NoorAuth.clearSession();
      var isInPages = window.location.pathname.includes('/pages/');
      window.location.href = isInPages ? 'login.html' : 'pages/login.html';
    }
  };

  // ── LANGUAGE MENU (CSP-safe class styling) ──
  window.toggleLanguageMenu = function () {
    var existing = document.getElementById('lang-panel');
    if (existing) { existing.remove(); return; }
    var panel = document.createElement('div');
    panel.id = 'lang-panel';
    panel.className = 'lang-panel';
    var title = document.createElement('div');
    title.className = 'lang-panel-title';
    title.textContent = 'Language';
    panel.appendChild(title);

    var langs = [
      { code: 'en', label: 'English 🇬🇧' },
      { code: 'ru', label: 'Русский 🇷🇺' },
      { code: 'uz', label: "O'zbek 🇺🇿" }
    ];
    var saved = 'en';
    try { saved = localStorage.getItem('lang') || 'en'; } catch (e) { /* ignore */ }
    langs.forEach(function (l) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lang-option' + (saved === l.code ? ' is-active' : '');
      btn.setAttribute('data-action', 'set-lang');
      btn.setAttribute('data-lang', l.code);
      btn.textContent = l.label;
      panel.appendChild(btn);
    });
    document.body.appendChild(panel);
    setTimeout(function () {
      document.addEventListener('click', function handler(e) {
        if (!panel.contains(e.target) && !e.target.closest('[data-action="toggle-lang"]')) {
          panel.remove();
          document.removeEventListener('click', handler);
        }
      });
    }, 10);
  };
}

// ── JWT HELPERS & AUTHENTICATED FETCH (RAM TOKEN + HTTPONLY COOKIE) ──
function parseJwt(token) {
  if (!token || typeof token !== 'string') return null;
  try {
    var base64Url = token.split('.')[1];
    if (!base64Url) return null;
    var base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    var jsonPayload = decodeURIComponent(atob(base64).split('').map(function (c) {
      return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
    }).join(''));
    return JSON.parse(jsonPayload);
  } catch (e) {
    return null;
  }
}

function isTokenValid(token, bufferSeconds) {
  if (!token) return false;
  bufferSeconds = bufferSeconds !== undefined ? bufferSeconds : 30;
  var payload = parseJwt(token);
  if (!payload || !payload.exp) return false;
  var now = Math.floor(Date.now() / 1000);
  return payload.exp > (now + bufferSeconds);
}

async function refreshAccessToken() {
  return NoorAuth.refreshAccessToken();
}

if (typeof window !== 'undefined') {
  window.parseJwt = parseJwt;
  window.isTokenValid = isTokenValid;
  window.refreshAccessToken = refreshAccessToken;

  window.authFetch = async function (url, options) {
    options = options || {};
    var token = NoorAuth.getAccessToken();

    if ((!token || !isTokenValid(token, 30)) && NoorAuth.isAuthenticated()) {
      try {
        token = await NoorAuth.refreshAccessToken();
      } catch (e) {
        token = null;
      }
    }

    var headers = Object.assign({}, options.headers || {});
    if (token) headers['Authorization'] = `Bearer ${token}`;

    var fetchOpts = Object.assign({}, options, {
      headers: headers,
      credentials: options.credentials || 'include',
    });

    var res = await fetch(url, fetchOpts);

    if (res.status === 401 && NoorAuth.isAuthenticated()) {
      try {
        var newToken = await NoorAuth.refreshAccessToken();
        if (newToken) {
          headers['Authorization'] = `Bearer ${newToken}`;
          res = await fetch(url, Object.assign({}, fetchOpts, { headers: headers }));
        }
      } catch (e) {
        NoorAuth.clearSession();
      }
    }
    return res;
  };
}

// ── SKELETON / SHIMMER LOADERS ──
function getAyahSkeletons(count) {
  count = count || 6;
  var html = '';
  for (var i = 0; i < count; i++) {
    html += '<div class="ac card skeleton-card ac-skel">' +
              '<div class="at at-skel">' +
                '<div class="skeleton skel-num"></div>' +
                '<div class="skeleton skel-act"></div>' +
              '</div>' +
              '<div class="skeleton skeleton-line long skel-line-lg"></div>' +
              '<div class="skeleton skeleton-line mid skel-line-md"></div>' +
              '<div class="skeleton skeleton-line long skel-line-sm"></div>' +
              '<div class="skeleton skeleton-line short skel-line-sm"></div>' +
            '</div>';
  }
  return html;
}

function getNamesSkeletons(count) {
  count = count || 16;
  var html = '<div class="skeleton-names-grid">';
  for (var i = 0; i < count; i++) {
    html += '<div class="nc card skeleton-card nc-skel">' +
              '<div class="skeleton skel-nidx"></div>' +
              '<div class="skeleton skel-nar"></div>' +
              '<div class="skeleton skeleton-line short skel-ntrn"></div>' +
              '<div class="skeleton skeleton-line mid skel-nmn"></div>' +
            '</div>';
  }
  html += '</div>';
  return html;
}

// ── EMPTY & ERROR STATE GENERATORS (CSP safe: uses data-action, no onclick/style) ──
function getEmptyStateHTML(opts) {
  opts = opts || {};
  var icon = opts.icon || '📖';
  var title = opts.title || 'No Items Found';
  var desc = opts.description || '';
  var actText = opts.actionText || '';
  var actData = opts.actionName || '';
  return '<div class="state-card">' +
           '<div class="state-icon">' + safeHTML(icon) + '</div>' +
           '<h3 class="state-title">' + safeHTML(title) + '</h3>' +
           (desc ? '<p class="state-desc">' + safeHTML(desc) + '</p>' : '') +
           (actText && actData ? '<button type="button" class="state-btn" data-action="' + safeHTML(actData) + '">' + safeHTML(actText) + '</button>' : '') +
         '</div>';
}

function getErrorStateHTML(opts) {
  opts = opts || {};
  var title = opts.title || 'Something went wrong';
  var desc = opts.description || 'Unable to load content. Please check your network connection.';
  var actData = opts.actionName || 'reload';
  var surahAttr = opts.surahNum ? ' data-surah="' + Number(opts.surahNum) + '"' : '';
  return '<div class="state-card state-card--error">' +
           '<div class="state-icon">⚠️</div>' +
           '<h3 class="state-title">' + safeHTML(title) + '</h3>' +
           '<p class="state-desc">' + safeHTML(desc) + '</p>' +
           '<button type="button" class="state-btn" data-action="' + safeHTML(actData) + '"' + surahAttr + '>↻ Retry</button>' +
         '</div>';
}

if (typeof window !== 'undefined') {
  window.getAyahSkeletons = getAyahSkeletons;
  window.getNamesSkeletons = getNamesSkeletons;
  window.getEmptyStateHTML = getEmptyStateHTML;
  window.getErrorStateHTML = getErrorStateHTML;
}

// ── AYAH SHARING HELPER ──
if (typeof window !== 'undefined') {
window.shareAyah = async function(surahNum, ayahNum, arText, trText) {
  if (!arText) {
    var ayahEl = document.getElementById('ay' + ayahNum) || document.getElementById('ayah-' + surahNum + '-' + ayahNum);
    if (ayahEl) {
      arText = ayahEl.querySelector('.aarb')?.textContent || '';
      trText = trText || ayahEl.querySelector('.aen')?.textContent || ayahEl.querySelector('.atrn')?.textContent || '';
    }
  }
  arText = arText || '';
  trText = trText || '';

  var surah = (window.SURAHS || []).find(function(s) { return s.n === surahNum; });
  var surahName = surah ? surah.en + ' (' + surah.ar + ')' : 'Surah ' + surahNum;
  var shareUrl = window.location.origin + '/pages/quran.html?surah=' + surahNum + '#ay' + ayahNum;
  var shareText = '📖 ' + surahName + ' [' + surahNum + ':' + ayahNum + ']\n\n' +
                  arText + '\n\n' +
                  (trText ? '«' + trText + '»\n\n' : '') +
                  '🌙 Read on Noor Al-Quran:\n' + shareUrl;

  if (navigator.share) {
    try {
      await navigator.share({
        title: surahName + ' — Ayah ' + ayahNum,
        text: shareText,
        url: shareUrl
      });
      return;
    } catch (e) {
      // User dismissed or share error
    }
  }

  try {
    await navigator.clipboard.writeText(shareText);
    showToast('Ayah copied to clipboard! 📋', 'success');
  } catch (e) {
    var ta = document.createElement('textarea');
    ta.value = shareText;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast('Ayah copied to clipboard! 📋', 'success');
  }
};
}

// ── READING CONTROLS ──
var _currentFontSize = parseFloat(NoorStorage.get('quran_font_size', 1.8)) || 1.8;
var _currentViewMode = NoorStorage.get('quran_view_mode', 'both') || 'both';

function applyReadingSettings() {
  if (typeof document === 'undefined') return;
  var alist = document.getElementById('alist');
  var hasReader = !!alist || !!document.querySelector('.player-wrap');
  if (hasReader && _currentFontSize !== 1.8) {
    document.documentElement.style.setProperty('--ayah-font-size', _currentFontSize + 'rem');
  } else if (hasReader) {
    document.documentElement.style.removeProperty('--ayah-font-size');
  }
  if (alist) {
    alist.classList.remove('view-both', 'view-arabic-only', 'view-translit');
    alist.classList.add('view-' + _currentViewMode);
  }
  var modeBtns = document.querySelectorAll('[data-view-mode]');
  if (modeBtns.length) {
    modeBtns.forEach(function(btn) {
      btn.classList.toggle('active', btn.getAttribute('data-view-mode') === _currentViewMode);
    });
  }
}
if (typeof window !== 'undefined') {
  window.applyReadingSettings = applyReadingSettings;

  window.changeAyahFontSize = function(delta) {
    _currentFontSize = Math.min(2.8, Math.max(1.2, _currentFontSize + delta));
    NoorStorage.set('quran_font_size', _currentFontSize.toFixed(2));
    applyReadingSettings();
  };

  window.setQuranViewMode = function(mode) {
    _currentViewMode = mode;
    NoorStorage.set('quran_view_mode', mode);
    applyReadingSettings();
  };
}

// ── UNIFIED AUDIO PLAYER ENGINE (Single Source of Truth) ──
var AUDIO_SPEEDS = [0.75, 1, 1.25, 1.5];

var NoorAudioManager = (function() {
  var _savedVol = parseFloat(NoorStorage.get('quran_volume', 0.85));
  var _savedSpeed = parseFloat(NoorStorage.get('quran_speed', 1));

  var state = {
    isPlaying: false,
    isLoading: false,
    isSeeking: false,
    isMuted: false,
    mode: 'ayah', // 'ayah' | 'surah'
    surahNum: 1,
    ayahNum: 1,
    reciterId: 'mishary_alafasy',
    speed: AUDIO_SPEEDS.indexOf(_savedSpeed) !== -1 ? _savedSpeed : 1,
    loopMode: 'off', // 'off' | '1x' | '3x' | 'inf'
    loopCounter: 0,
    volume: isNaN(_savedVol) ? 0.85 : Math.max(0, Math.min(1, _savedVol)),
    currentTime: 0,
    duration: 0,
  };

  var _audio = null;
  var _preloadAudio = null;
  var _candidateUrls = [];
  var _urlIndex = 0;
  var _requestId = 0;
  var _initialized = false;
  var _barDismissed = false;
  var _pendingSeekFrac = false;
  var _attemptCleanup = null;

  function _emit(name, detail) {
    if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
      document.dispatchEvent(new CustomEvent(name, { detail: detail || Object.assign({}, state) }));
    }
  }

  function _clearAttemptHandlers() {
    if (_attemptCleanup) {
      _attemptCleanup();
      _attemptCleanup = null;
    }
  }

  function _getAudio() {
    if (typeof document === 'undefined') return null;
    if (!_audio) {
      _audio = document.getElementById('aud');
      if (!_audio) {
        _audio = document.createElement('audio');
        _audio.id = 'aud';
        document.body.appendChild(_audio);
      }
      _audio.preload = 'metadata';
      _audio.volume = state.volume;
      _audio.muted = state.isMuted;
      _bindCoreEvents();
    }
    return _audio;
  }

  function _bindCoreEvents() {
    if (!_audio) return;
    _audio.ontimeupdate = function() {
      _updateProgress();
    };
    _audio.onloadedmetadata = function() {
      state.duration = _audio.duration && !isNaN(_audio.duration) ? _audio.duration : 0;
      _updateProgress();
      _emit('noor-audio-meta', Object.assign({}, state));
    };
    _audio.onwaiting = function() {
      if (state.isPlaying) {
        state.isLoading = true;
        _syncButtons();
      }
    };
    _audio.onplaying = function() {
      state.isLoading = false;
      state.isPlaying = true;
      _syncPlaybackState();
      _syncButtons();
    };
    _audio.onpause = function() {
      if (!state.isLoading && !_audio.ended && state.isPlaying) {
        state.isPlaying = false;
        _syncPlaybackState();
        _syncUI();
      }
    };
    _audio.onended = function() {
      _pendingSeekFrac = false;
      _handleEnded();
    };
  }

  function _syncPlaybackState() {
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
      } catch (_e) {
        /* ignore browsers with partial MediaSession support */
      }
    }
  }

  function _formatTime(sec) {
    if (isNaN(sec) || sec < 0) return '0:00';
    var total = Math.floor(sec);
    var hrs = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    if (hrs > 0) {
      return hrs + ':' + (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
    }
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function _updateSliderTrack(slider, pct) {
    if (slider) {
      slider.value = pct;
      slider.style.setProperty('--val', pct + '%');
    }
  }

  function _updateProgress() {
    var a = _audio;
    if (!a) return;
    var cur = a.currentTime || 0;
    var dur = a.duration && !isNaN(a.duration) ? a.duration : 0;
    state.currentTime = cur;
    state.duration = dur;
    var pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;

    if (typeof document !== 'undefined') {
      var pf = document.getElementById('pf');
      if (pf) pf.style.width = pct + '%';

      var nowStr = _formatTime(cur);
      var durStr = dur > 0 ? _formatTime(dur) : null;
      ['timeNow', 'playerTimeNow'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.textContent = nowStr;
      });
      if (durStr) {
        ['timeDur', 'playerTimeDur'].forEach(function(id) {
          var el = document.getElementById(id);
          if (el) el.textContent = durStr;
        });
      }

      if (!state.isSeeking) {
        ['seekSlider', 'playerSeekSlider'].forEach(function(id) {
          var sl = document.getElementById(id);
          if (sl && !sl.dataset.dragging) _updateSliderTrack(sl, pct);
        });
      }
    }

    _emit('noor-audio-timeupdate', {
      currentTime: cur,
      duration: dur,
      progressPct: pct,
      isSeeking: state.isSeeking,
      seekingToFrac: _pendingSeekFrac,
      surahNum: state.surahNum,
      ayahNum: state.ayahNum,
      mode: state.mode,
    });
  }

  function _syncButtons() {
    if (typeof document === 'undefined') return;
    var icon = state.isLoading ? '⏳' : (state.isPlaying ? '⏸' : '▶');
    ['plbtn', 'playerPlayBtn'].forEach(function(id) {
      var btn = document.getElementById(id);
      if (btn) {
        btn.textContent = icon;
        btn.classList.toggle('is-loading', !!state.isLoading);
        btn.setAttribute('aria-pressed', state.isPlaying ? 'true' : 'false');
      }
    });
    var volIcon = document.getElementById('volIcon');
    if (volIcon) {
      var muted = state.isMuted || state.volume === 0;
      volIcon.textContent = muted ? '🔇' : (state.volume < 0.4 ? '🔉' : '🔊');
      volIcon.setAttribute('aria-pressed', muted ? 'true' : 'false');
    }
    var speedBtn = document.getElementById('speedBtn');
    if (speedBtn) {
      speedBtn.textContent = state.speed + (document.getElementById('playerBox') ? '×' : 'x');
    }
    var loopBtn = document.getElementById('loopBtn');
    if (loopBtn) {
      loopBtn.textContent = state.loopMode === 'off' ? '🔁 Off' : state.loopMode === 'inf' ? '🔁 ∞' : '🔁 ' + state.loopMode;
      loopBtn.classList.toggle('active', state.loopMode !== 'off');
      loopBtn.setAttribute('aria-pressed', state.loopMode !== 'off' ? 'true' : 'false');
    }
    var repeatBtn = document.getElementById('repeatBtn');
    if (repeatBtn) {
      var repOn = state.loopMode === 'inf';
      repeatBtn.classList.toggle('active', repOn);
      repeatBtn.title = repOn ? 'Repeat: ON' : 'Repeat: OFF';
      repeatBtn.setAttribute('aria-pressed', repOn ? 'true' : 'false');
    }
  }

  function _preloadNextAyah() {
    if (typeof document === 'undefined' || state.mode !== 'ayah') return;
    var maxAyahs = getSurahAyahCount(state.surahNum);
    if (!maxAyahs || state.ayahNum >= maxAyahs || !reciterSupportsAyahAudio(state.reciterId)) return;
    var nextUrls = getReciterAyahCandidates(state.reciterId, state.surahNum, state.ayahNum + 1);
    if (!nextUrls.length) return;
    if (!_preloadAudio) {
      _preloadAudio = document.createElement('audio');
      _preloadAudio.preload = 'auto';
      _preloadAudio.muted = true;
    }
    if (_preloadAudio.src !== nextUrls[0]) {
      _preloadAudio.src = nextUrls[0];
    }
  }

  function _handleEnded() {
    if (state.loopMode === 'inf') {
      _replayCurrent();
      return;
    }
    if (state.loopMode === '3x') {
      state.loopCounter++;
      if (state.loopCounter < 3) {
        _replayCurrent();
        return;
      }
      state.loopCounter = 0;
    }
    if (state.loopMode === '1x') {
      state.isPlaying = false;
      state.isLoading = false;
      _syncUI();
      return;
    }

    var notCanceled = true;
    if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
      var endedEvt = new CustomEvent('noor-audio-ended', {
        cancelable: true,
        detail: Object.assign({}, state),
      });
      notCanceled = document.dispatchEvent(endedEvt);
    }
    if (notCanceled) {
      next();
    }
  }

  function _replayCurrent() {
    var a = _getAudio();
    if (!a) return;
    a.currentTime = 0;
    a.play().then(function() {
      state.isPlaying = true;
      state.isLoading = false;
      _syncUI();
    }).catch(function(err) {
      if (err && err.name !== 'AbortError') {
        state.isPlaying = false;
        state.isLoading = false;
        _syncUI();
      }
    });
  }

  function _buildCandidates(surahNum, ayahNum, reciterId, mode) {
    if (mode === 'ayah') {
      var ayahUrls = getReciterAyahCandidates(reciterId, surahNum, ayahNum);
      if (ayahUrls.length) return ayahUrls;
      return getReciterSurahCandidates(reciterId, surahNum);
    }
    return getReciterSurahCandidates(reciterId, surahNum);
  }

  function _attemptAt(idx, reqId, autoPlay, seekFractionVal) {
    var a = _getAudio();
    if (!a || reqId !== _requestId) return;

    _clearAttemptHandlers();
    _urlIndex = idx;

    if (idx >= _candidateUrls.length) {
      state.isLoading = false;
      state.isPlaying = false;
      _syncUI();
      if (typeof showToast === 'function') {
        showToast('Audio stream unavailable. Please check your network or try another reciter.', 'warning');
      }
      _emit('noor-audio-unavailable', Object.assign({}, state));
      return;
    }

    var targetUrl = _candidateUrls[idx];
    var settled = false;
    _pendingSeekFrac = !!(seekFractionVal > 0 && seekFractionVal < 1);

    var onMetaSeek = function() {
      if (reqId !== _requestId) return;
      if (seekFractionVal > 0 && seekFractionVal < 1 && a.duration && !isNaN(a.duration)) {
        a.currentTime = seekFractionVal * a.duration;
      }
      _pendingSeekFrac = false;
    };

    var advanceMirror = function() {
      if (settled || reqId !== _requestId) return;
      settled = true;
      _clearAttemptHandlers();
      _attemptAt(idx + 1, reqId, autoPlay, seekFractionVal);
    };

    var onError = function() {
      if (settled || reqId !== _requestId) return;
      advanceMirror();
    };

    a.addEventListener('error', onError);
    if (seekFractionVal > 0 && seekFractionVal < 1) {
      a.addEventListener('loadedmetadata', onMetaSeek, { once: true });
    }

    _attemptCleanup = function() {
      a.removeEventListener('error', onError);
      a.removeEventListener('loadedmetadata', onMetaSeek);
    };

    state.isLoading = !!autoPlay;
    _syncUI();

    a.src = targetUrl;
    a.playbackRate = state.speed;
    a.volume = state.volume;
    a.muted = state.isMuted;

    if (!autoPlay) {
      state.isLoading = false;
      state.isPlaying = false;
      _syncUI();
      return;
    }

    var p = a.play();
    if (p !== undefined) {
      p.then(function() {
        if (settled || reqId !== _requestId) return;
        settled = true;
        state.isLoading = false;
        state.isPlaying = true;
        _syncUI();
        _updateMediaSession();
        _preloadNextAyah();
      }).catch(function(err) {
        if (settled || reqId !== _requestId) return;
        if (err && err.name === 'AbortError') return;
        if (err && err.name === 'NotAllowedError') {
          settled = true;
          _clearAttemptHandlers();
          state.isLoading = false;
          state.isPlaying = false;
          _syncUI();
          if (typeof showToast === 'function') {
            showToast('Audio autoplay blocked by browser. Tap play to listen.', 'info');
          }
          return;
        }
        advanceMirror();
      });
    } else {
      settled = true;
      state.isLoading = false;
      state.isPlaying = true;
      _syncUI();
    }
  }

  function _syncUI() {
    _syncButtons();
    if (typeof document === 'undefined') return;

    var abar = document.getElementById('abar');
    if (abar && !_barDismissed && ((_audio && _audio.src && _audio.src !== window.location.href) || state.isPlaying || state.isLoading)) {
      abar.classList.add('show');
    }

    var sObj = (window.SURAHS || []).find(function(x) { return x.n === state.surahNum; });
    var rObj = (window.RECITERS || []).find(function(x) { return x.id === state.reciterId; });

    if (state.mode === 'ayah') {
      var sName = sObj ? (sObj.ar + ' — ' + sObj.en) : ('Surah ' + state.surahNum);
      if (typeof set === 'function') {
        set('asn', sName + ' : Ayah ' + state.ayahNum);
        set('arcn', rObj ? rObj.en : 'Mishary Alafasy');
        set('nowPlaying', '▶ ' + (rObj ? rObj.en : 'Reciter') + ' — ' + sName);
      }
      if (typeof highlightPlayingAyah === 'function') {
        highlightPlayingAyah(state.ayahNum);
      }
    } else {
      var surahTitle = sObj ? (sObj.n + '. ' + sObj.en + ' — ' + sObj.ar) : ('Surah ' + state.surahNum);
      if (typeof set === 'function') {
        set('asn', surahTitle);
        set('arcn', rObj ? rObj.en : '');
        set('nowPlaying', '▶ ' + (rObj ? rObj.en : '') + ' — ' + (sObj ? sObj.en : 'Surah ' + state.surahNum));
      }
      if (typeof highlightPlayingAyah === 'function') {
        highlightPlayingAyah(state.ayahNum);
      }
    }

    _emit('noor-audio-statechange', Object.assign({}, state));
  }

  function _updateMediaSession() {
    var sObj = (window.SURAHS || []).find(function(x) { return x.n === state.surahNum; });
    var rObj = (window.RECITERS || []).find(function(x) { return x.id === state.reciterId; });
    var title = sObj ? sObj.en : ('Surah ' + state.surahNum);
    var recName = rObj ? rObj.en : 'Noor Al-Quran';
    if (typeof updateMediaSession === 'function') {
      updateMediaSession(title, state.mode === 'ayah' ? state.ayahNum : null, recName);
    }
  }

  function stageSurah(s, reciterId, seekFrac) {
    _requestId++;
    _clearAttemptHandlers();
    _barDismissed = false;
    state.mode = 'surah';
    state.surahNum = s;
    state.ayahNum = 1;
    state.currentTime = 0;
    state.duration = 0;
    if (reciterId) state.reciterId = reciterId;
    _candidateUrls = _buildCandidates(s, 1, state.reciterId, 'surah');
    _urlIndex = 0;
    _attemptAt(0, _requestId, false, seekFrac || 0);
  }

  function syncContext(surahNum, ayahNum, reciterId) {
    if (state.isPlaying || state.isLoading) return false;
    var a = _getAudio();
    var targetSurah = parseInt(surahNum, 10) || state.surahNum;
    var targetAyah = parseInt(ayahNum, 10) || 1;
    var targetReciter = reciterId || state.reciterId;
    var changed = targetSurah !== state.surahNum || targetReciter !== state.reciterId;

    state.surahNum = targetSurah;
    state.ayahNum = targetAyah;
    state.reciterId = targetReciter;
    state.mode = reciterSupportsAyahAudio(targetReciter) ? 'ayah' : 'surah';

    if (changed && a && a.src && a.paused) {
      _requestId++;
      _clearAttemptHandlers();
      a.removeAttribute('src');
      a.load();
      state.currentTime = 0;
      state.duration = 0;
      _updateProgress();
    }
    _barDismissed = false;
    _syncUI();
    var abar = typeof document !== 'undefined' ? document.getElementById('abar') : null;
    if (abar) abar.classList.add('show');
    return true;
  }

  function playAyah(s, a, reciterId) {
    var maxA = getSurahAyahCount(s) || 1;
    var targetAyah = Math.max(1, Math.min(maxA, parseInt(a, 10) || 1));
    var prevReciter = state.reciterId;
    if (reciterId) state.reciterId = reciterId;
    _barDismissed = false;

    var hasPerAyah = reciterSupportsAyahAudio(state.reciterId);
    if (!hasPerAyah) {
      if (!isSurahAvailableForReciter(state.reciterId, s)) {
        state.isPlaying = false;
        state.isLoading = false;
        _syncUI();
        if (typeof showToast === 'function') {
          showToast('This surah is not yet available for this reciter. Choose another surah or a 114-surah reciter.', 'info');
        }
        return;
      }
      var seekFrac = maxA > 1 && targetAyah > 1 ? Math.min(0.95, (targetAyah - 1) / maxA) : 0;
      var aud = _getAudio();
      var sameStream = state.mode === 'surah' && state.surahNum === s && prevReciter === state.reciterId && aud && aud.src && aud.src !== window.location.href && aud.duration;
      if (sameStream) {
        state.ayahNum = targetAyah;
        aud.currentTime = seekFrac * aud.duration;
        if (aud.paused) {
          aud.play().catch(function(err) {
            if (err && err.name !== 'AbortError') {
              state.isPlaying = false;
              _syncUI();
              if (err.name === 'NotAllowedError' && typeof showToast === 'function') {
                showToast('Tap play to start audio recitation.', 'info');
              } else {
                console.warn('Audio resume failed:', err);
              }
            }
          });
        }
        state.isPlaying = true;
        _syncUI();
        return;
      }
      _requestId++;
      state.mode = 'surah';
      state.surahNum = s;
      state.ayahNum = targetAyah;
      _candidateUrls = _buildCandidates(s, 1, state.reciterId, 'surah');
      _attemptAt(0, _requestId, true, seekFrac);
      return;
    }

    _requestId++;
    state.mode = 'ayah';
    state.surahNum = s;
    state.ayahNum = targetAyah;
    _candidateUrls = _buildCandidates(s, targetAyah, state.reciterId, 'ayah');
    _attemptAt(0, _requestId, true, 0);
  }

  function playSurah(s, reciterId, seekFrac) {
    if (reciterId) state.reciterId = reciterId;
    _barDismissed = false;
    if (!isSurahAvailableForReciter(state.reciterId, s)) {
      state.isPlaying = false;
      state.isLoading = false;
      _syncUI();
      if (typeof showToast === 'function') {
        showToast('This surah is not yet available for this reciter. Choose another surah or a 114-surah reciter.', 'info');
      }
      return;
    }
    _requestId++;
    state.mode = 'surah';
    state.surahNum = s;
    state.ayahNum = 1;
    _candidateUrls = _buildCandidates(s, 1, state.reciterId, 'surah');
    _attemptAt(0, _requestId, true, seekFrac || 0);
  }

  function togglePlay() {
    var a = _getAudio();
    if (!a) return;
    _barDismissed = false;
    if (state.isLoading) {
      _requestId++;
      _clearAttemptHandlers();
      a.pause();
      state.isPlaying = false;
      state.isLoading = false;
      _syncPlaybackState();
      _syncUI();
      return;
    }
    if (state.isPlaying || !a.paused) {
      a.pause();
      state.isPlaying = false;
      state.isLoading = false;
      _syncPlaybackState();
      _syncUI();
      return;
    }
    if (!a.src || a.src === (typeof window !== 'undefined' ? window.location.href : '')) {
      if (state.mode === 'ayah') playAyah(state.surahNum, state.ayahNum, state.reciterId);
      else playSurah(state.surahNum, state.reciterId);
      return;
    }
    state.isLoading = true;
    _syncUI();
    var p = a.play();
    if (p !== undefined) {
      p.then(function() {
        state.isLoading = false;
        state.isPlaying = true;
        _syncPlaybackState();
        _syncUI();
      }).catch(function(err) {
        state.isLoading = false;
        state.isPlaying = false;
        _syncPlaybackState();
        _syncUI();
        if (err && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
          if (_urlIndex + 1 < _candidateUrls.length) {
            _attemptAt(_urlIndex + 1, _requestId, true, 0);
          } else if (typeof showToast === 'function') {
            showToast('Playback could not be started.', 'warning');
          }
        }
      });
    }
  }

  function pause() {
    var a = _getAudio();
    if (a) a.pause();
    state.isPlaying = false;
    state.isLoading = false;
    _syncPlaybackState();
    _syncUI();
  }

  function dismissBar() {
    _barDismissed = true;
    pause();
    if (typeof document !== 'undefined') {
      var abar = document.getElementById('abar');
      if (abar) abar.classList.remove('show');
    }
  }

  function stop() {
    _requestId++;
    _clearAttemptHandlers();
    var a = _getAudio();
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
    state.isPlaying = false;
    state.isLoading = false;
    state.currentTime = 0;
    _syncPlaybackState();
    _updateProgress();
    _syncUI();
  }

  function next() {
    var maxV = getSurahAyahCount(state.surahNum) || 999;
    var hasReaderList = typeof document !== 'undefined' && !!document.getElementById('alist');
    if (state.mode === 'ayah' || (hasReaderList && state.ayahNum < maxV)) {
      if (state.ayahNum < maxV) {
        playAyah(state.surahNum, state.ayahNum + 1, state.reciterId);
      } else if (state.surahNum < 114) {
        if (typeof window !== 'undefined' && typeof window.openS === 'function') {
          window.openS(state.surahNum + 1).then(function() {
            playAyah(state.surahNum + 1, 1, state.reciterId);
          }).catch(function() {
            playAyah(state.surahNum + 1, 1, state.reciterId);
          });
        } else {
          playAyah(state.surahNum + 1, 1, state.reciterId);
        }
      } else {
        state.isPlaying = false;
        _syncUI();
      }
    } else {
      var surahSel = typeof document !== 'undefined' ? document.getElementById('surahSel') : null;
      if (surahSel && surahSel.options && surahSel.selectedIndex < surahSel.options.length - 1) {
        surahSel.selectedIndex++;
        playSurah(parseInt(surahSel.value, 10), state.reciterId);
      } else {
        var avail = getReciterAvailableSurahs(state.reciterId);
        var idx = avail.findIndex(function(x) { return x.n === state.surahNum; });
        if (idx !== -1 && idx + 1 < avail.length) {
          var nextSurah = avail[idx + 1].n;
          if (hasReaderList && typeof window !== 'undefined' && typeof window.openS === 'function') {
            window.openS(nextSurah).then(function() {
              playSurah(nextSurah, state.reciterId);
            }).catch(function() {
              playSurah(nextSurah, state.reciterId);
            });
          } else {
            playSurah(nextSurah, state.reciterId);
          }
        } else {
          state.isPlaying = false;
          _syncUI();
        }
      }
    }
  }

  function prev() {
    var hasReaderList = typeof document !== 'undefined' && !!document.getElementById('alist');
    if (state.mode === 'ayah' || (hasReaderList && state.ayahNum > 1)) {
      if (state.ayahNum > 1) {
        playAyah(state.surahNum, state.ayahNum - 1, state.reciterId);
      }
    } else {
      var surahSel = typeof document !== 'undefined' ? document.getElementById('surahSel') : null;
      if (surahSel && surahSel.options && surahSel.selectedIndex > 0) {
        surahSel.selectedIndex--;
        playSurah(parseInt(surahSel.value, 10), state.reciterId);
      } else {
        var avail = getReciterAvailableSurahs(state.reciterId);
        var idx = avail.findIndex(function(x) { return x.n === state.surahNum; });
        if (idx > 0) {
          var prevSurah = avail[idx - 1].n;
          if (hasReaderList && typeof window !== 'undefined' && typeof window.openS === 'function') {
            window.openS(prevSurah).then(function() {
              playSurah(prevSurah, state.reciterId);
            }).catch(function() {
              playSurah(prevSurah, state.reciterId);
            });
          } else {
            playSurah(prevSurah, state.reciterId);
          }
        }
      }
    }
  }

  function seekFraction(frac) {
    var a = _getAudio();
    if (!a || !a.duration || isNaN(a.duration)) return;
    var f = Math.max(0, Math.min(1, Number(frac) || 0));
    a.currentTime = f * a.duration;
    _updateProgress();
  }

  function seekSeconds(sec) {
    var a = _getAudio();
    if (!a || !a.duration || isNaN(a.duration)) return;
    var t = Math.max(0, Math.min(a.duration, Number(sec) || 0));
    a.currentTime = t;
    _updateProgress();
  }

  function seek(target) {
    if (target <= 1) seekFraction(target);
    else seekSeconds(target);
  }

  function setSeeking(isSeeking) {
    state.isSeeking = !!isSeeking;
  }

  function setSpeed(rate) {
    state.speed = Number(rate) || 1;
    NoorStorage.set('quran_speed', state.speed);
    var a = _getAudio();
    if (a) a.playbackRate = state.speed;
    _syncButtons();
    if (typeof showToast === 'function') {
      showToast('Playback speed: ' + state.speed + '×', 'info', 1500);
    }
  }

  function setLoop(mode, silent) {
    state.loopMode = mode;
    state.loopCounter = 0;
    _syncButtons();
    var labels = { off: 'Loop: Off', '1x': 'Loop: 1×', '3x': 'Repeat 3×', inf: 'Loop: ∞' };
    if (!silent && typeof showToast === 'function') {
      showToast(labels[mode] || mode, 'info', 1500);
    }
  }

  function setVolume(vol) {
    state.volume = Math.max(0, Math.min(1, Number(vol) || 0));
    if (state.volume > 0 && state.isMuted) state.isMuted = false;
    NoorStorage.set('quran_volume', state.volume.toFixed(2));
    var a = _getAudio();
    if (a) {
      a.volume = state.volume;
      a.muted = state.isMuted;
    }
    _syncButtons();
  }

  function setMuted(muted) {
    state.isMuted = !!muted;
    var a = _getAudio();
    if (a) a.muted = state.isMuted;
    _syncButtons();
  }

  function toggleMute() {
    setMuted(!state.isMuted);
    return state.isMuted;
  }

  function _bindSeekDrag(slider) {
    if (!slider || slider.dataset.dragBound) return;
    slider.dataset.dragBound = '1';
    var start = function() {
      slider.dataset.dragging = '1';
      state.isSeeking = true;
    };
    var end = function() {
      delete slider.dataset.dragging;
      state.isSeeking = false;
    };
    slider.addEventListener('mousedown', start);
    slider.addEventListener('touchstart', start, { passive: true });
    slider.addEventListener('mouseup', end);
    slider.addEventListener('touchend', end);
    slider.addEventListener('change', end);
    slider.addEventListener('input', function() {
      var pct = Math.max(0, Math.min(100, parseFloat(slider.value) || 0));
      slider.style.setProperty('--val', pct + '%');
    });
  }

  function init() {
    _getAudio();
    _syncButtons();
    if (_initialized || typeof document === 'undefined') return;
    _initialized = true;

    // Clickable progress bar track (.prog wrapper around .pb)
    document.querySelectorAll('.abar .prog').forEach(function(progEl) {
      if (!progEl.querySelector('.pb')) return;
      progEl.addEventListener('click', function(e) {
        var pb = progEl.querySelector('.pb') || progEl;
        var rect = pb.getBoundingClientRect();
        if (rect.width > 0) {
          seekFraction((e.clientX - rect.left) / rect.width);
        }
      });
    });

    ['seekSlider', 'playerSeekSlider'].forEach(function(id) {
      _bindSeekDrag(document.getElementById(id));
    });

    // Global audio keyboard shortcuts when focus is outside interactive controls
    document.addEventListener('keydown', function(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target && e.target.closest && e.target.closest('input, textarea, select, button, a, [role="button"], [contenteditable="true"]')) return;
      var a = _audio || document.getElementById('aud');
      if (!a || !a.src || a.src === window.location.href) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowRight' && a.duration) {
        e.preventDefault();
        seekSeconds((a.currentTime || 0) + 5);
      } else if (e.code === 'ArrowLeft' && a.duration) {
        e.preventDefault();
        seekSeconds(Math.max(0, (a.currentTime || 0) - 5));
      } else if (e.key === 'm' || e.key === 'M') {
        toggleMute();
      }
    });
  }

  return {
    state: state,
    stageSurah: stageSurah,
    syncContext: syncContext,
    playAyah: playAyah,
    playSurah: playSurah,
    togglePlay: togglePlay,
    pause: pause,
    dismissBar: dismissBar,
    stop: stop,
    next: next,
    prev: prev,
    seek: seek,
    seekFraction: seekFraction,
    seekSeconds: seekSeconds,
    setSeeking: setSeeking,
    setSpeed: setSpeed,
    setLoop: setLoop,
    setVolume: setVolume,
    setMuted: setMuted,
    toggleMute: toggleMute,
    init: init,
  };
})();
if (typeof window !== 'undefined') {
  window.NoorAudioManager = NoorAudioManager;

  window.cycleAudioSpeed = function() {
    var idx = AUDIO_SPEEDS.indexOf(NoorAudioManager.state.speed);
    var nextSpeed = AUDIO_SPEEDS[(idx + 1) % AUDIO_SPEEDS.length];
    NoorAudioManager.setSpeed(nextSpeed);
  };

  window.cycleAudioLoop = function() {
    var modes = ['off', '1x', '3x', 'inf'];
    var idx = modes.indexOf(NoorAudioManager.state.loopMode);
    var nextLoop = modes[(idx + 1) % modes.length];
    NoorAudioManager.setLoop(nextLoop);
  };
}

function updateMediaSession(surahTitle, ayahNum, reciterName) {
  if ('mediaSession' in navigator && window.MediaMetadata) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: (surahTitle || 'The Holy Quran') + (ayahNum ? ' — Ayah ' + ayahNum : ''),
        artist: reciterName || 'Noor Al-Quran',
        album: 'The Holy Quran · القرآن الكريم',
        artwork: [
          { src: '/assets/images/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/assets/images/icon-512.png', sizes: '512x512', type: 'image/png' }
        ]
      });
      navigator.mediaSession.setActionHandler('play', function() {
        if (!NoorAudioManager.state.isPlaying) {
          if (typeof window.togPlay === 'function') window.togPlay(); else NoorAudioManager.togglePlay();
        }
      });
      navigator.mediaSession.setActionHandler('pause', function() { NoorAudioManager.pause(); });
      navigator.mediaSession.setActionHandler('previoustrack', function() { if (typeof window.prevA === 'function') window.prevA(); else NoorAudioManager.prev(); });
      navigator.mediaSession.setActionHandler('nexttrack', function() { if (typeof window.nextA === 'function') window.nextA(); else NoorAudioManager.next(); });
      navigator.mediaSession.setActionHandler('seekto', function(details) {
        if (details && typeof details.seekTime === 'number') NoorAudioManager.seekSeconds(details.seekTime);
      });
    } catch (e) {
      console.warn('MediaSession metadata setup failed:', e);
    }
  }
}
if (typeof window !== 'undefined') window.updateMediaSession = updateMediaSession;

function highlightPlayingAyah(ayahNum) {
  document.querySelectorAll('.ac.playing').forEach(function(el) { el.classList.remove('playing'); });
  var target = document.getElementById('ay' + ayahNum) || document.getElementById('ayah-' + ayahNum);
  if (target) {
    target.classList.add('playing');
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}
if (typeof window !== 'undefined') window.highlightPlayingAyah = highlightPlayingAyah;

function addBM(s, a) {
  s = parseInt(s, 10);
  a = parseInt(a, 10);
  if (!isValidAyahRef(s, a)) {
    showToast('Invalid surah or ayah reference', 'warning');
    return;
  }
  // Сохраняем локально в localStorage всегда!
  var localBMs;
  try {
    localBMs = JSON.parse(localStorage.getItem('nq_local_bookmarks') || '[]');
  } catch (e) { localBMs = []; }

  var exists = localBMs.some(function(bm) { return bm.surah_number === s && bm.ayah_number === a; });
  if (!exists) {
    localBMs.push({
      id: 'local_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      surah_number: s,
      ayah_number: a,
      created_at: new Date().toISOString()
    });
    try {
      localStorage.setItem('nq_local_bookmarks', JSON.stringify(localBMs));
    } catch (e) {
      console.warn('Saving local bookmarks failed:', e);
    }
  }

  // Если пользователь авторизован на бэкенде — синхронизируем
  if (typeof NoorAuth !== 'undefined' && NoorAuth.isAuthenticated() && typeof window !== 'undefined' && typeof window.authFetch === 'function') {
    window.authFetch(`${API_BASE}/bookmarks/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ surah_number: s, ayah_number: a }),
    }).then(function (r) {
      if (r.status === 201) showToast('Bookmark saved! 🔖', 'success');
      else if (r.status === 400) showToast('Already bookmarked ✓', 'info');
    }).catch(function () {
      showToast('Bookmark saved to device 📱', 'success');
    });
  } else {
    showToast(exists ? 'Already bookmarked ✓' : 'Bookmark saved! 🔖', 'success');
  }
}

// ── UNIFIED TOAST SYSTEM (Success, Warning, Error, Info) ──
function showToast(msg, type, duration) {
  var allowedTypes = ['info', 'success', 'warning', 'error'];
  type = allowedTypes.indexOf(type) !== -1 ? type : 'info';
  duration = duration !== undefined ? duration : 3500;

  var container = document.getElementById('noor-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'noor-toast-container';
    container.className = 'noor-toast-container';
    container.setAttribute('aria-live', 'polite');
    container.setAttribute('aria-atomic', 'false');
    document.body.appendChild(container);
  }

  var icons = {
    success: '✓',
    warning: '⚠',
    error: '✕',
    info: 'ℹ'
  };

  var toast = document.createElement('div');
  toast.className = 'noor-toast toast-' + type;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  var iconSpan = document.createElement('span');
  iconSpan.className = 'noor-toast-icon';
  iconSpan.textContent = icons[type] || '✨';

  var msgSpan = document.createElement('span');
  msgSpan.className = 'noor-toast-msg';
  msgSpan.textContent = msg === undefined || msg === null ? '' : String(msg);

  var closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'noor-toast-close';
  closeBtn.setAttribute('aria-label', 'Dismiss');
  closeBtn.textContent = '×';

  var dismiss = function() {
    toast.classList.remove('show');
    setTimeout(function() { toast.remove(); }, 300);
  };
  closeBtn.addEventListener('click', function(e) { e.stopPropagation(); dismiss(); });
  toast.addEventListener('click', dismiss);

  toast.append(iconSpan, msgSpan, closeBtn);
  container.appendChild(toast);
  requestAnimationFrame(function() {
    toast.classList.add('show');
  });

  if (duration > 0) {
    setTimeout(dismiss, duration);
  }
}
if (typeof window !== 'undefined') window.showToast = showToast;

// ── RECITERS PAGE ──
function loadReciters() {
  var rg = document.getElementById('rg'); if (!rg) return;
  rg.innerHTML = '';
  RECITERS.forEach(function (r) {
    var link = document.createElement('a');
    link.href = r.page;
    link.className = 'rc card';
    link.style.textDecoration = 'none';

    var img = document.createElement('img');
    img.className = 'rav-img';
    img.src = r.photo || '/assets/images/icon-192.png';
    img.alt = r.en;
    img.width = 80;
    img.height = 80;
    img.loading = 'lazy';

    var ar = document.createElement('div'); ar.className = 'rna'; ar.textContent = r.ar;
    var en = document.createElement('div'); en.className = 'rne'; en.textContent = r.en;
    var badge = document.createElement('div'); badge.className = 'rb'; badge.textContent = r.style;
    var country = document.createElement('p'); country.className = 'rc-country'; country.textContent = r.country;
    var cta = document.createElement('div'); cta.className = 'rc-cta'; cta.textContent = 'View Full Page →';

    link.append(img, ar, en, badge, country, cta);
    rg.appendChild(link);
  });

  // Quick-play selects
  var recSel = document.getElementById('reciterSel');
  var surahSel = document.getElementById('surahSel');

  if (recSel && surahSel) {
    recSel.innerHTML = '';
    RECITERS.forEach(function (r) {
      recSel.add(new Option(r.en, r.id));
    });

    function updateSurahSel() {
      surahSel.innerHTML = '';
      var displaySurahs = getReciterAvailableSurahs(recSel.value);
      displaySurahs.forEach(function (s) {
        surahSel.add(new Option(s.n + '. ' + s.en + ' — ' + s.ar, String(s.n)));
      });
    }

    recSel.addEventListener('change', updateSurahSel);
    updateSurahSel();
  }
}

function quickPlay() {
  var recSel = document.getElementById('reciterSel');
  var surahSel = document.getElementById('surahSel');
  if (!recSel || !recSel.value || !surahSel || !surahSel.value) return;
  var sn = parseInt(surahSel.value, 10);
  NoorAudioManager.playSurah(sn, recSel.value);
}

// togPlay — used by reciters.html and general audio bars
function togPlay() {
  NoorAudioManager.togglePlay();
}

function stopSurah() {
  NoorAudioManager.stop();
  NoorAudioManager.dismissBar();
}

function closeAudio() {
  NoorAudioManager.dismissBar();
}

// updP — progress update for reciters.html seek bar
function updP() {
  var aud = document.getElementById('aud'); if (!aud) return;
  var p = aud.duration ? aud.currentTime / aud.duration * 100 : 0;
  var sl = document.getElementById('seekSlider'); if (sl) sl.value = p;
}
function seekAudio() {
  var sl = document.getElementById('seekSlider');
  if (sl) NoorAudioManager.seekFraction(parseFloat(sl.value) / 100);
}
function onEnd() {
  NoorAudioManager.next();
}

// ── PRAYER PAGE ──
function loadPrayerBig(userInitiated) {
  var settings = getPrayerSettings();
  var now = new Date();
  var dateStr = _formatAladhanDate(now);
  var cacheKey = 'prayer_cache_' + dateStr + '_' + settings.method + '_' + settings.school;
  var PRAYER_CACHE_TTL = 30 * 60 * 1000;
  var err = function() {
    var lastCoords = null;
    try {
      var raw = localStorage.getItem('last_coords');
      if (raw) lastCoords = JSON.parse(raw);
    } catch(e) {
      console.warn('Error reading last_coords:', e);
    }
    var la = lastCoords ? lastCoords.lat : 21.3891;
    var lo = lastCoords ? lastCoords.lng : 39.8579;
    var t = calculateOfflinePrayerTimes(la, lo, new Date(), {
      method: settings.method,
      hanafi: settings.hanafi,
      timeZone: lastCoords && lastCoords.tz ? lastCoords.tz : undefined
    });
    set('bft', t.Fajr); set('bst', t.Sunrise); set('bdt', t.Dhuhr);
    set('bat', t.Asr); set('bmt', t.Maghrib); set('bit', t.Isha);
    set('ft', t.Fajr); set('srt', t.Sunrise); set('dt', t.Dhuhr);
    set('at', t.Asr); set('mt', t.Maghrib); set('it', t.Isha);
    updatePrayerCards(t);
    hlPrayer(t); schedulePrayer(t);
    const msg = document.getElementById('pm-nxt');
    if (msg) msg.textContent = "Offline Mode: Prayer times calculated via astronomical math.";
    const loc = document.getElementById('locLabel');
    if (loc) loc.textContent = "📍 Calculated offline for last known position";
  };
  var applyLoaded = function (t, tzLabel) {
    set('bft', t.Fajr); set('bst', t.Sunrise); set('bdt', t.Dhuhr);
    set('bat', t.Asr); set('bmt', t.Maghrib); set('bit', t.Isha);
    set('ft', t.Fajr); set('srt', t.Sunrise); set('dt', t.Dhuhr);
    set('at', t.Asr); set('mt', t.Maghrib); set('it', t.Isha);
    updatePrayerCards(t);
    hlPrayer(t); schedulePrayer(t);
    const loc = document.getElementById('locLabel');
    if (loc) loc.textContent = tzLabel ? `📍 Location found · ${tzLabel}` : "📍 Prayer times loaded";
  };
  if (!userInitiated) {
    try {
      var cachedRaw = localStorage.getItem(cacheKey);
      if (cachedRaw) {
        var cachedParsed = JSON.parse(cachedRaw);
        if (cachedParsed && cachedParsed.data && (Date.now() - cachedParsed.ts < PRAYER_CACHE_TTL)) {
          applyLoaded(cachedParsed.data, cachedParsed.tz || '');
          return;
        }
      }
    } catch (e) { /* ignore cache parse errors */ }
  }
  var fetchPrayer = function (la, lo) {
    _saveLastCoords(la, lo);
    fetch(`${API_BASE}/prayer-times/?lat=${la}&lng=${lo}&method=${settings.method}&school=${settings.school}&date=${dateStr}`)
      .then(function (r) { return r.json(); }).then(function (d) {
        if (!d || !d.data || !d.data.timings) throw new Error('Invalid prayer data response');
        var t = d.data.timings;
        var tzName = (d.data.meta && d.data.meta.timezone) || '';
        _saveLastCoords(la, lo, tzName);
        try { localStorage.setItem(cacheKey, JSON.stringify({ts: Date.now(), data: t, tz: tzName})); } catch(e) {
          console.warn('Error saving prayer cache:', e);
        }
        applyLoaded(t, tzName);
      }).catch(err);
  };
  var fb = async function() {
    const loc = document.getElementById('locLabel');
    if (loc) loc.textContent = "Using IP Location Fallback...";
    try {
      let r = await fetch('https://ipapi.co/json/');
      let d = await r.json();
      if (d && d.latitude && d.longitude) return fetchPrayer(d.latitude, d.longitude);
    } catch(e) {
      console.warn('ipapi fallback failed:', e);
    }
    try {
      let r2 = await fetch('https://get.geojs.io/v1/ip/geo.json');
      let d2 = await r2.json();
      if (d2 && d2.latitude && d2.longitude) return fetchPrayer(d2.latitude, d2.longitude);
    } catch(e) {
      console.warn('geojs fallback failed:', e);
    }
    err();
  };
  if (!userInitiated || typeof navigator === 'undefined' || !navigator.geolocation) {
    try {
      var lastRaw = localStorage.getItem('last_coords');
      if (lastRaw) {
        var lc = JSON.parse(lastRaw);
        if (lc && typeof lc.lat === 'number' && typeof lc.lng === 'number') {
          return fetchPrayer(lc.lat, lc.lng);
        }
      }
    } catch (e) { /* ignore */ }
    return err();
  }
  navigator.geolocation.getCurrentPosition(
    function (pos) { fetchPrayer(pos.coords.latitude, pos.coords.longitude); },
    fb,
    { timeout: 7000 }
  );
}
if (typeof window !== 'undefined') window.loadPrayerBig = loadPrayerBig;

function updatePrayerCards(t) {
  var now = new Date();
  var timeMap = { Fajr: t.Fajr, Sunrise: t.Sunrise, Dhuhr: t.Dhuhr, Asr: t.Asr, Maghrib: t.Maghrib, Isha: t.Isha };
  var prayers = [
    { id: 'pb-fajr', name: 'Fajr', tip: 'bfl' }, { id: 'pb-sunrise', name: 'Sunrise', tip: 'bsl' },
    { id: 'pb-dhuhr', name: 'Dhuhr', tip: 'bdl' }, { id: 'pb-asr', name: 'Asr', tip: 'bal' },
    { id: 'pb-maghrib', name: 'Maghrib', tip: 'bml' }, { id: 'pb-isha', name: 'Isha', tip: 'bil' },
  ];
  prayers.forEach(function (p) {
    var e = document.getElementById(p.id); if (!e) return;
    var mins = _parseHHMMMinutes(timeMap[p.name]);
    if (isNaN(mins)) { e.classList.remove('now'); return; }
    var h = Math.floor(mins / 60), m = mins % 60;
    var next = new Date(); next.setHours(h, m, 0, 0);
    var diff = next - now;
    if (diff > 0 && diff < 86400000) { set(p.tip, Math.round(diff / 60000) + 'm left'); e.classList.add('now'); }
    else e.classList.remove('now');
  });
}

function loadNames() {
  var ng = document.getElementById('ng'); if (!ng) return;
  if (Array.isArray(window.NAMES_OF_ALLAH_DATA) && window.NAMES_OF_ALLAH_DATA.length) {
    renderNames(window.NAMES_OF_ALLAH_DATA);
  } else {
    ng.innerHTML = getNamesSkeletons(16);
  }

  fetch(API_BASE + '/names/')
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (d && d.names && d.names.length) renderNames(d.names);
    })
    .catch(function (err) {
      console.warn('Background names update skipped:', err);
    });
}

function renderNames(names) {
  var ng = document.getElementById('ng'); if (!ng) return;
  ng.innerHTML = '';
  var isRu = _getActiveLang() === 'ru';
  var frag = document.createDocumentFragment();
  names.forEach(function (n) {
    var div = document.createElement('div'); div.className = 'nc card';
    var meaning = (isRu && n.meaning_ru) ? n.meaning_ru : (n.meaning_en || '');
    var nNum = document.createElement('div'); nNum.className = 'nn2'; nNum.textContent = String(n.num);
    var nAr = document.createElement('div'); nAr.className = 'na'; nAr.lang = 'ar'; nAr.dir = 'rtl'; nAr.textContent = n.arabic || '';
    var nTr = document.createElement('div'); nTr.className = 'nt'; nTr.textContent = n.transliteration || '';
    var nMn = document.createElement('div'); nMn.className = 'nm'; nMn.textContent = meaning;
    div.append(nNum, nAr, nTr, nMn);
    frag.appendChild(div);
  });
  ng.appendChild(frag);
}
if (typeof window !== 'undefined') window.loadNames = loadNames;

if (typeof window !== 'undefined') {
  window.toggleMobileAccount = function() {
    var sheet = document.getElementById('mobAccountSheet');
    var overlay = document.getElementById('sheetOverlay');
    if (sheet) sheet.classList.toggle('open');
    if (overlay) overlay.classList.toggle('open');
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    calculateOfflinePrayerTimes,
    resolveCoordsTimeZoneOffset,
    getTimeZoneOffsetHours,
    inferTimeZoneFromCoords,
    cleanQuranText,
    stripLeadingBasmala,
    getSurahAyahCount,
    isValidAyahRef,
    calculateQiblaBearing,
    calculateQiblaDistanceKm,
    toHijri,
    SURAHS,
    RECITERS,
    RECITER_SURAH_AVAILABILITY,
    RECITER_AUDIO_MANIFEST,
    NoorAudioManager,
    getReciterAvailableSurahs,
    isSurahAvailableForReciter,
    reciterSupportsAyahAudio,
    getReciterSurahCandidates,
    getReciterAyahCandidates,
    parseJwt,
    isTokenValid,
  };
}
