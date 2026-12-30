/* =========================================================
   Clever Students — Global Web Speech API TTS Module
   File: js/cs-tts.js
   - Reusable, dependency-free Web Speech API engine
   - Supports en, te, hi, ta, ml, kn with IN/regional fallbacks
   - Floating control bar (#floatingTtsBar) with Play,
     Pause/Resume, Stop, Speed, and Language/Voice selector
   - Optional iframe postMessage sync
   - Auto-mount via DOMContentLoaded + MutationObserver for
     [data-theory="true"], .theory-section, .theory-content
     plus per-paragraph Listen buttons (🔊)
   ========================================================= */

(function (window, document) {
  'use strict';

  if (window.__CS_TTS_LOADED__) return;
  window.__CS_TTS_LOADED__ = true;

  var synth = (typeof window.speechSynthesis !== 'undefined') ? window.speechSynthesis : null;
  var hasUtterance = (typeof window.SpeechSynthesisUtterance !== 'undefined');

  var MOUNT_SELECTOR = '[data-theory="true"], .theory-section, .theory-content';
  var BLOCK_SELECTOR = 'h1, h2, h3, h4, p, li, blockquote, .concept-rule, .deep-explanation, .execution-tag, .sdm-q';
  var PARA_SELECTOR = 'p, li, h1, h2, h3, h4, .concept-rule, .deep-explanation, .sdm-q';
  var STORAGE_LANG_KEY = 'cs_tts_lang';
  var STORAGE_VOICE_KEY = 'cs_tts_voice';
  var STORAGE_RATE_KEY = 'cs_tts_rate';
  var STORAGE_DELAY_KEY = 'cs_tts_sdm_delay';

  var DEFAULT_RATES = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0];
  var SDM_DELAY_OPTIONS = [5, 7, 10];
  var LANG_OPTIONS = [
    { value: 'en-IN', label: 'English (IN)' },
    { value: 'en-US', label: 'English (US)' },
    { value: 'te-IN', label: 'Telugu (te-IN)' },
    { value: 'hi-IN', label: 'Hindi (hi-IN)' },
    { value: 'ta-IN', label: 'Tamil (ta-IN)' },
    { value: 'ml-IN', label: 'Malayalam (ml-IN)' },
    { value: 'kn-IN', label: 'Kannada (kn-IN)' }
  ];
  var SUPPORTED_LANG_MAP = {
    en: 'en-in',
    'en-in': 'en-in',
    'en-us': 'en-us',
    'en-gb': 'en-gb',
    te: 'te-in',
    'te-in': 'te-in',
    hi: 'hi-in',
    'hi-in': 'hi-in',
    ta: 'ta-in',
    'ta-in': 'ta-in',
    ml: 'ml-in',
    'ml-in': 'ml-in',
    kn: 'kn-in',
    'kn-in': 'kn-in'
  };
  var INDIC_BASES = ['te', 'hi', 'ta', 'ml', 'kn'];
  var TELUGU_SCRIPT_RE = /[\u0C00-\u0C7F]/;
  var TELUGU_CHUNK_LIMIT = 110;
  var DEFAULT_CHUNK_LIMIT = 120;
  var TELUGU_NO_VOICE_MSG = 'తెలుగు వాయిస్ ఈ బ్రౌజర్‌లో అందుబాటులో లేదు. దయచేసి Microsoft Edge బ్రౌజర్‌లో ఓపెన్ చేయండి.';

  window._activeUtterance = window._activeUtterance || null;

  var availableVoices = [];
  var voicesLoaded = false;
  var voicesChangedBound = false;
  var voiceRetryTimers = [];
  var missingVoiceMessage = '';
  var ttsQueue = [];
  var currentChunkIdx = 0;
  var isPlayingQueue = false;
  var isPausedQueue = false;
  var wakeLock = null;
  var sessionToken = 0;

  var countdownTimer = null;
  var countdownRemaining = 0;
  var countdownNextIdx = -1;
  var countdownCardEl = null;
  var isCountingDown = false;

  var activeContainer = null;
  var activeBlock = null;
  var activeParagraphIndex = -1;
  var activeParagraphText = '';
  var lastContainer = null;
  var activeIframeDomId = null;
  var activeIframeWindow = null;
  var activeChapterId = '';
  var ownsFloatingBar = false;
  var selectedLang = readStorage(STORAGE_LANG_KEY) || 'en-IN';
  var selectedVoiceURI = readStorage(STORAGE_VOICE_KEY) || '';
  var selectedRate = parseFloat(readStorage(STORAGE_RATE_KEY)) || 1.0;
  if (isNaN(selectedRate) || selectedRate < 0.5 || selectedRate > 2.5) {
    selectedRate = 1.0;
  }
  var selectedDelaySec = parseInt(readStorage(STORAGE_DELAY_KEY), 10);
  if (SDM_DELAY_OPTIONS.indexOf(selectedDelaySec) === -1) {
    selectedDelaySec = 7;
  }

  function readStorage(key) {
    try {
      return window.localStorage ? window.localStorage.getItem(key) : '';
    } catch (e) {
      return '';
    }
  }

  function writeStorage(key, value) {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(key, String(value));
      }
    } catch (e) {}
  }

  function normalizeLocale(code) {
    return String(code || '').toLowerCase().replace(/_/g, '-').trim();
  }

  function resolveTargetLocale(langCode) {
    var rawLang = normalizeLocale(langCode || selectedLang || 'en-IN');
    return SUPPORTED_LANG_MAP[rawLang] || rawLang || 'en-in';
  }

  function hasTeluguScript(text) {
    return TELUGU_SCRIPT_RE.test(String(text || ''));
  }

  function getChunkLimitForLang(langCode, text) {
    var target = resolveTargetLocale(langCode);
    var base = target.split('-')[0];
    if (base === 'te' || hasTeluguScript(text)) {
      return TELUGU_CHUNK_LIMIT;
    }
    return DEFAULT_CHUNK_LIMIT;
  }

  function getEdgeLaunchUrl() {
    var currentUrl = '';
    try {
      currentUrl = (window.location && window.location.href) ? String(window.location.href) : '';
    } catch (e) {}
    if (!currentUrl) return 'microsoft-edge:';
    if (currentUrl.indexOf('microsoft-edge:') === 0) return currentUrl;
    return 'microsoft-edge:' + currentUrl;
  }

  function fallbackCopyText(text, onDone) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      if (ta.style) {
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
      }
      if (document.body) {
        document.body.appendChild(ta);
        if (typeof ta.select === 'function') ta.select();
        if (typeof document.execCommand === 'function') document.execCommand('copy');
        if (ta.parentNode && typeof ta.parentNode.removeChild === 'function') {
          ta.parentNode.removeChild(ta);
        }
      }
    } catch (e) {}
    if (typeof onDone === 'function') onDone();
  }

  function copyCurrentUrl(btn) {
    var url = '';
    try {
      url = (window.location && window.location.href) ? String(window.location.href) : '';
    } catch (e) {}
    if (!url) return;
    function markCopied() {
      if (!btn) return;
      var orig = btn.getAttribute('data-orig-label') || btn.textContent || 'Copy URL';
      if (!btn.getAttribute('data-orig-label')) btn.setAttribute('data-orig-label', orig);
      btn.textContent = '✓ Copied!';
      window.setTimeout(function () {
        btn.textContent = orig;
      }, 2000);
    }
    if (typeof navigator !== 'undefined' && navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(url).then(markCopied, function () {
        fallbackCopyText(url, markCopied);
      });
    } else {
      fallbackCopyText(url, markCopied);
    }
  }

  // ---------------------------------------------------------
  // 1. VOICE LOADING & SELECTION (en, te, hi, ta, ml, kn + fallbacks)
  // ---------------------------------------------------------
  function refreshVoicesArray() {
    if (!synth || typeof synth.getVoices !== 'function') {
      availableVoices = [];
      return availableVoices;
    }
    try {
      var list = synth.getVoices() || [];
      availableVoices = list;
      if (list.length > 0) {
        voicesLoaded = true;
      }
    } catch (e) {
      availableVoices = [];
    }
    return availableVoices;
  }

  function getVoicesForLang(langCode) {
    if (!availableVoices.length) {
      refreshVoicesArray();
    }
    if (!availableVoices.length) return [];
    var target = resolveTargetLocale(langCode);
    var base = target.split('-')[0];
    return availableVoices.filter(function (v) {
      var vl = normalizeLocale(v.lang);
      if (vl === target || vl.indexOf(base + '-') === 0 || vl === base) return true;
      if (base === 'te' && /telugu/i.test(String(v.name || ''))) return true;
      return false;
    });
  }

  function hasVoiceForLang(langCode) {
    return getVoicesForLang(langCode).length > 0;
  }

  function hasTeluguVoice() {
    return hasVoiceForLang('te-IN');
  }

  function waitForTeluguVoice(timeoutMs) {
    var waitMs = (typeof timeoutMs === 'number' && timeoutMs >= 0) ? timeoutMs : 600;
    refreshVoicesArray();
    if (hasTeluguVoice()) {
      return Promise.resolve(true);
    }
    if (!synth || voicesLoaded || availableVoices.length > 0) {
      return Promise.resolve(false);
    }
    return new Promise(function (resolve) {
      var done = false;
      var timer = null;
      var finish = function () {
        if (done) return;
        done = true;
        if (timer) window.clearTimeout(timer);
        if (synth && typeof synth.removeEventListener === 'function') {
          try { synth.removeEventListener('voiceschanged', onChanged); } catch (e) {}
        }
        refreshVoicesArray();
        resolve(hasTeluguVoice());
      };
      var onChanged = function () {
        voicesLoaded = true;
        finish();
      };
      if (typeof synth.addEventListener === 'function') {
        try {
          synth.addEventListener('voiceschanged', onChanged);
        } catch (e) {}
      } else if ('onvoiceschanged' in synth) {
        var prev = synth.onvoiceschanged;
        synth.onvoiceschanged = function () {
          if (typeof prev === 'function') prev.apply(this, arguments);
          onChanged();
        };
      }
      timer = window.setTimeout(function () {
        refreshVoicesArray();
        if (!availableVoices.length) voicesLoaded = true;
        finish();
      }, waitMs);
    });
  }

  function getVoiceStatus(langCode) {
    var target = resolveTargetLocale(langCode);
    var base = target.split('-')[0];
    var matching = getVoicesForLang(target);
    var hasNative = matching.length > 0;
    var best = hasNative ? getBestVoice(target) : (availableVoices.length ? getBestVoice(target) : null);
    return {
      targetLang: target,
      baseLang: base,
      hasVoice: hasNative,
      hasTeluguVoice: hasTeluguVoice(),
      isFallback: !hasNative && !!best,
      voicesCount: availableVoices.length,
      voicesLoaded: voicesLoaded || availableVoices.length > 0,
      matchedVoice: best ? { name: best.name, lang: best.lang, voiceURI: best.voiceURI } : null
    };
  }

  function showTeluguMissingVoiceBanner(forceShow) {
    missingVoiceMessage = TELUGU_NO_VOICE_MSG;
    updateFloatingBarUI('', forceShow !== false);
  }

  function syncMissingVoiceWarning(showIfMissing) {
    var status = getVoiceStatus(selectedLang);
    if (status.baseLang === 'te' && !selectedVoiceURI && status.voicesLoaded && !status.hasVoice) {
      missingVoiceMessage = TELUGU_NO_VOICE_MSG;
      updateFloatingBarUI('', !!showIfMissing);
    } else if (missingVoiceMessage && (status.baseLang !== 'te' || status.hasVoice || !!selectedVoiceURI)) {
      missingVoiceMessage = '';
      updateFloatingBarUI('', false);
    }
    return status;
  }

  function loadVoices(markLoaded) {
    refreshVoicesArray();
    if (markLoaded === true) {
      voicesLoaded = true;
    }
    populateVoiceSelect();
    if (voicesLoaded || availableVoices.length > 0) {
      syncMissingVoiceWarning(false);
    }
    return availableVoices;
  }

  function scoreVoice(voice, targetLocale) {
    var vLang = normalizeLocale(voice.lang);
    var vName = String(voice.name || '');
    var base = targetLocale.split('-')[0];
    var score = 0;

    if (vLang === targetLocale) score += 20;
    else if (vLang === base || vLang.indexOf(base + '-') === 0) score += 10;

    if (base === 'en') {
      if (vLang === 'en-in') score += 8;
      else if (vLang === 'en-us') score += 6;
      else if (vLang.indexOf('en-') === 0) score += 4;
    } else if (INDIC_BASES.indexOf(base) !== -1) {
      if (vLang === base + '-in') score += 12;
      else if (vLang === base || vLang.indexOf(base + '-') === 0) score += 8;
      if (base === 'te' && /telugu/i.test(vName)) score += 10;
    }

    if (/natural|online|neural/i.test(vName)) score += 5;
    if (/google/i.test(vName)) score += 3;
    if (vLang.indexOf('-in') !== -1) score += 2;
    if (voice.default) score += 1;

    return score;
  }

  function getBestVoice(langCode) {
    if (!availableVoices.length && synth && typeof synth.getVoices === 'function') {
      refreshVoicesArray();
    }
    if (!availableVoices.length) return null;

    if (selectedVoiceURI) {
      var explicit = availableVoices.find(function (v) {
        return v.voiceURI === selectedVoiceURI;
      });
      if (explicit) {
        // Use explicit voice only when no override langCode differs from selectedLang
        if (!langCode || normalizeLocale(langCode) === normalizeLocale(selectedLang)) {
          return explicit;
        }
      }
    }

    var target = resolveTargetLocale(langCode);
    var base = target.split('-')[0];

    // 1. Exact locale or base language match (supports en, te, hi, ta, ml, kn & regional tags)
    var matching = getVoicesForLang(target);

    // 2. For English, prefer en-IN / en-US before any English
    if (!matching.length && base === 'en') {
      matching = availableVoices.filter(function (v) {
        var vl = normalizeLocale(v.lang);
        return vl.indexOf('en-in') === 0 || vl.indexOf('en-us') === 0 || vl.indexOf('en') === 0;
      });
    }

    // 3. For Indic/non-English languages without native voice, fall back to Indian regional voices then English
    if (!matching.length && base !== 'en') {
      matching = availableVoices.filter(function (v) {
        return normalizeLocale(v.lang).indexOf('-in') !== -1;
      });
    }
    if (!matching.length) {
      matching = availableVoices.filter(function (v) {
        var vl = normalizeLocale(v.lang);
        return vl === 'en-in' || vl === 'en-us' || vl.indexOf('en') === 0;
      });
    }
    if (!matching.length) {
      matching = availableVoices.slice();
    }

    matching.sort(function (a, b) {
      return scoreVoice(b, target) - scoreVoice(a, target);
    });

    return matching[0] || availableVoices[0] || null;
  }

  // ---------------------------------------------------------
  // 2. MICRO-CHUNKING (prevents mobile/browser TTS dropouts)
  // ---------------------------------------------------------
  function splitIntoMicroChunks(text, maxLen) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    var defaultLimit = hasTeluguScript(clean) ? TELUGU_CHUNK_LIMIT : DEFAULT_CHUNK_LIMIT;
    var limit = (typeof maxLen === 'number' && maxLen > 20) ? maxLen : defaultLimit;

    var rawSentences = clean.match(/[^.!?।,;:\n]+[.!?।,;:\n]*|[^.!?।,;:\n]+$/g) || [clean];
    var result = [];
    var current = '';

    rawSentences.forEach(function (part) {
      part = part.trim();
      if (!part) return;

      var candidate = current ? (current + ' ' + part) : part;
      if (candidate.length <= limit) {
        current = candidate;
        return;
      }

      if (current) {
        result.push(current);
        current = '';
      }

      if (part.length <= limit) {
        current = part;
        return;
      }

      var words = part.split(' ');
      words.forEach(function (word) {
        if (!word) return;
        var next = current ? (current + ' ' + word) : word;
        if (next.length <= limit) {
          current = next;
        } else {
          if (current) result.push(current);
          current = word;
        }
      });
    });

    if (current) result.push(current);
    return result;
  }

  // ---------------------------------------------------------
  // 2b. TELUGU TTS NORMALIZER ([TTS_SINGLE_INSTRUCTION - TELUGU INDIAN SOCIETY])
  // ---------------------------------------------------------
  var TE_ONES = ['సున్నా', 'ఒకటి', 'రెండు', 'మూడు', 'నాలుగు', 'ఐదు', 'ఆరు', 'ఏడు', 'ఎనిమిది', 'తొమ్మిది'];
  var TE_TEENS = ['పది', 'పదకొండు', 'పన్నెండు', 'పదమూడు', 'పద్నాలుగు', 'పదిహేను', 'పదహారు', 'పదిహేడు', 'పద్దెనిమిది', 'పంతొమ్మిది'];
  var TE_TENS = ['', '', 'ఇరవై', 'ముప్పై', 'నలభై', 'యాభై', 'అరవై', 'డెబ్బై', 'ఎనభై', 'తొంభై'];
  var TE_ORDINALS_0_19 = [
    'సున్నావ', 'మొదటి', 'రెండవ', 'మూడవ', 'నాల్గవ', 'ఐదవ', 'ఆరవ', 'ఏడవ', 'ఎనిమిదవ', 'తొమ్మిదవ',
    'పదవ', 'పదకొండవ', 'పన్నెండవ', 'పదమూడవ', 'పద్నాలుగవ', 'పదిహేనవ', 'పదహారవ', 'పదిహేడవ', 'పద్దెనిమిదవ', 'పంతొమ్మిదవ'
  ];
  var TE_LIST_ITEMS = {
    1: 'మొదటి అంశం',
    2: 'రెండవ అంశం',
    3: 'మూడవ అంశం',
    4: 'నాల్గవ అంశం',
    5: 'ఐదవ అంశం',
    6: 'ఆరవ అంశం',
    7: 'ఏడవ అంశం',
    8: 'ఎనిమిదవ అంశం',
    9: 'తొమ్మిదవ అంశం',
    10: 'పదవ అంశం'
  };
  var ROMAN_TO_INT = {
    I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10,
    XI: 11, XII: 12, XIII: 13, XIV: 14, XV: 15
  };
  var TE_ABBR_RULES = [
    { re: /\bu\/s\.?\b/gi, rep: 'సెక్షన్ కింద' },
    { re: /\be\.g\.,?\s*/gi, rep: 'ఉదాహరణకు ' },
    { re: /\bi\.e\.,?\s*/gi, rep: 'అంటే ' },
    { re: /\betc\.(?=\s|$|[.,;:])/gi, rep: 'మొదలైనవి' },
    { re: /\bvs\.?(?=\s|$)/gi, rep: 'వర్సెస్' },
    { re: /\bArt\.\s*/gi, rep: 'ఆర్టికల్ ' },
    { re: /\bSec\.\s*/gi, rep: 'సెక్షన్ ' },
    { re: /\bGPDP\b/gi, rep: 'జీ పీ డీ పీ' },
    { re: /\bPVTG\b/gi, rep: 'పీ వీ టీ జీ' },
    { re: /\bPOCSO\b/gi, rep: 'పోక్సో' },
    { re: /\bNCRB\b/gi, rep: 'ఎన్ సీ ఆర్ బీ' },
    { re: /\bNHRC\b/gi, rep: 'ఎన్ హెచ్ ఆర్ సీ' },
    { re: /\bNCSC\b/gi, rep: 'ఎన్ సీ ఎస్ సీ' },
    { re: /\bNCST\b/gi, rep: 'ఎన్ సీ ఎస్ టీ' },
    { re: /\bNCBC\b/gi, rep: 'ఎన్ సీ బీ సీ' },
    { re: /\bNCW\b/gi, rep: 'ఎన్ సీ డబ్ల్యూ' },
    { re: /\bOBC\b/gi, rep: 'ఓ బీ సీ' },
    { re: /\bEWS\b/gi, rep: 'ఈ డబ్ల్యూ ఎస్' },
    { re: /\bDNT\b/gi, rep: 'డీ ఎన్ టీ' },
    { re: /\bRTI\b/gi, rep: 'ఆర్ టీ ఐ' },
    { re: /\bPIL\b/gi, rep: 'పీ ఐ ఎల్' },
    { re: /\bNGO\b/gi, rep: 'ఎన్ జీ ఓ' },
    { re: /\bSHG\b/gi, rep: 'ఎస్ హెచ్ జీ' },
    { re: /\bSC\b/g, rep: 'ఎస్ సీ' },
    { re: /\bST\b/g, rep: 'ఎస్ టీ' },
    { re: /\bBC\b/g, rep: 'బీ సీ' },
    { re: /\bOC\b/g, rep: 'ఓ సీ' }
  ];

  function intToTeluguWords(num) {
    var n = Math.floor(Math.abs(Number(num)));
    if (!isFinite(n)) return String(num);
    if (n === 0) return TE_ONES[0];
    if (n < 10) return TE_ONES[n];
    if (n < 20) return TE_TEENS[n - 10];
    if (n < 100) {
      var t = Math.floor(n / 10);
      var r = n % 10;
      return r ? (TE_TENS[t] + ' ' + TE_ONES[r]) : TE_TENS[t];
    }

    var parts = [];
    if (n >= 10000000) {
      var cr = Math.floor(n / 10000000);
      n = n % 10000000;
      parts.push((cr === 1 ? 'ఒక కోటి' : intToTeluguWords(cr) + (n > 0 ? ' కోట్ల' : ' కోట్లు')));
    }
    if (n >= 100000) {
      var lk = Math.floor(n / 100000);
      n = n % 100000;
      parts.push((lk === 1 ? 'ఒక లక్ష' : intToTeluguWords(lk) + (n > 0 ? ' లక్షల' : ' లక్షలు')));
    }
    if (n >= 1000) {
      var th = Math.floor(n / 1000);
      n = n % 1000;
      parts.push((th === 1 ? 'ఒక వేయి' : intToTeluguWords(th) + (n > 0 ? ' వేల' : ' వేలు')));
    }
    if (n >= 100) {
      var hu = Math.floor(n / 100);
      n = n % 100;
      if (hu === 1) {
        parts.push(n > 0 ? 'వంద' : 'వంద');
      } else {
        parts.push(TE_ONES[hu] + (n > 0 ? ' వందల' : ' వందలు'));
      }
    }
    if (n > 0) {
      parts.push(intToTeluguWords(n));
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function decimalToTeluguWords(rawNum) {
    var clean = String(rawNum || '').replace(/,/g, '');
    if (clean.indexOf('.') === -1) {
      return intToTeluguWords(parseInt(clean, 10));
    }
    var split = clean.split('.');
    var intPart = parseInt(split[0] || '0', 10) || 0;
    var fracDigits = String(split[1] || '').split('').map(function (d) {
      var idx = parseInt(d, 10);
      return isNaN(idx) ? d : TE_ONES[idx];
    }).join(' ');
    return intToTeluguWords(intPart) + ' పాయింట్ ' + fracDigits;
  }

  function yearToTeluguWords(yearNum) {
    var y = parseInt(yearNum, 10);
    if (y >= 1900 && y <= 1999) {
      var r19 = y - 1900;
      return r19 ? ('పందొమ్మిది వందల ' + intToTeluguWords(r19)) : 'పందొమ్మిది వందలు';
    }
    if (y >= 1800 && y <= 1899) {
      var r18 = y - 1800;
      return r18 ? ('పద్దెనిమిది వందల ' + intToTeluguWords(r18)) : 'పద్దెనిమిది వందలు';
    }
    if (y >= 1700 && y <= 1799) {
      var r17 = y - 1700;
      return r17 ? ('పదిహేడు వందల ' + intToTeluguWords(r17)) : 'పదిహేడు వందలు';
    }
    if (y >= 2000 && y <= 2099) {
      var r20 = y - 2000;
      return r20 ? ('రెండు వేల ' + intToTeluguWords(r20)) : 'రెండు వేలు';
    }
    return intToTeluguWords(y);
  }

  function ordinalToTeluguWords(num) {
    var n = parseInt(num, 10);
    if (!isFinite(n) || n < 0) return String(num);
    if (n < 20) return TE_ORDINALS_0_19[n];
    if (n < 100) {
      var t = Math.floor(n / 10);
      var r = n % 10;
      return r ? (TE_TENS[t] + ' ' + TE_ORDINALS_0_19[r]) : (TE_TENS[t] + 'వ');
    }
    return intToTeluguWords(n) + 'వ';
  }

  function normalizeForTTS(text, lang) {
    var s = String(text || '');
    if (!s.trim()) return '';

    var target = resolveTargetLocale(lang || selectedLang);
    var base = target.split('-')[0];
    var isTelugu = (base === 'te') || hasTeluguScript(s);

    // 1. Strip citations [1], [12, 13], footnote marks, pipes, and non-speakable symbols
    s = s.replace(/\[\s*\d+(?:\s*[,–\-]\s*\d+)*\s*\]/g, ' ');
    s = s.replace(/[†‡§¶•▪●◆►▸★☆✓✔]/g, ' ');
    s = s.replace(/\|+/g, ', ');

    if (!isTelugu) {
      s = s.replace(/[\[\]{}()]/g, ' ');
      s = s.replace(/\//g, ' ');
      s = s.replace(/\s+/g, ' ').trim();
      return s;
    }

    // 2. Prevent list/Roman time traps BEFORE stripping punctuation
    // e.g. "1. ", "1: ", "2) " at start or after sentence break/newline
    s = s.replace(/(^|[\n;।.!?]\s*)(\d{1,2})\s*[.:)]\s+/g, function (_, pre, numStr) {
      var n = parseInt(numStr, 10);
      if (TE_LIST_ITEMS[n]) return pre + TE_LIST_ITEMS[n] + ', ';
      return pre + 'పాయింట్ ' + intToTeluguWords(n) + ', ';
    });

    // Roman numeral list labels (I., II:, III), IV.) and standalone Roman markers in Telugu context
    s = s.replace(/(^|[\n;।.!?]\s*)(XV|XIV|XIII|XII|XI|IX|VIII|VII|VI|IV|III|II|I|V|X)\s*[.:)]\s+/g, function (_, pre, rom) {
      var val = ROMAN_TO_INT[rom];
      return val ? (pre + (TE_LIST_ITEMS[val] || ('పాయింట్ ' + intToTeluguWords(val))) + ', ') : _;
    });
    s = s.replace(/(^|[\s(])(XIV|XIII|XII|XI|IX|VIII|VII|VI|IV|III|II)(?=[\s).,;:\-]|$)/g, function (match, pre, rom) {
      var val = ROMAN_TO_INT[rom];
      return val ? (pre + (TE_LIST_ITEMS[val] || ('పాయింట్ ' + intToTeluguWords(val)))) : match;
    });
    // Standalone Roman I when paired with Telugu words like "భాగం I" / "అధ్యాయం I" / "షెడ్యూల్ I"
    s = s.replace(/((?:భాగం|అధ్యాయం|షెడ్యూల్|ప్రకరణం|పట్టిక|దశ|విభాగం)\s+)I(?=[\s).,;:]|$)/g, '$1మొదటి అంశం');

    // 3. Expand abbreviations (before stripping slashes/dots)
    for (var i = 0; i < TE_ABBR_RULES.length; i++) {
      s = s.replace(TE_ABBR_RULES[i].re, TE_ABBR_RULES[i].rep);
    }

    // 4. Currency (₹ / Rs.) + optional decimal/scale word
    s = s.replace(/(?:₹|Rs\.?)\s*(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)\s*(కోట్లు|కోట్ల|లక్షలు|లక్షల|వేలు|వేల)?/gi, function (_, numStr, unit) {
      var word = decimalToTeluguWords(numStr);
      if (unit) {
        var oblUnit = unit.replace(/లు$/, 'ల').replace(/ట్లు$/, 'ట్ల');
        return word + ' ' + oblUnit + ' రూపాయలు';
      }
      word = word.replace(/వేలు$/, 'వేల').replace(/లక్షలు$/, 'లక్షల').replace(/కోట్లు$/, 'కోట్ల');
      return word + ' రూపాయలు';
    });

    // 5. Ranges with optional % (e.g., 50-60%, 50–60%, 10-20)
    s = s.replace(/(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)\s*[-–—]\s*(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)\s*(%)?/g, function (_, a, b, pct) {
      return decimalToTeluguWords(a) + ' నుండి ' + decimalToTeluguWords(b) + (pct ? ' శాతం' : '');
    });

    // 6. Ratios (e.g., 1:2, 3:4:5)
    s = s.replace(/\b(\d+)\s*:\s*(\d+)(?:\s*:\s*(\d+))?\b/g, function (_, a, b, c) {
      var res = intToTeluguWords(parseInt(a, 10)) + ' నిష్పత్తి ' + intToTeluguWords(parseInt(b, 10));
      if (c !== undefined) res += ' నిష్పత్తి ' + intToTeluguWords(parseInt(c, 10));
      return res;
    });

    // 7. Percentages (e.g., 50%, 12.5%)
    s = s.replace(/(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)\s*%/g, function (_, numStr) {
      return decimalToTeluguWords(numStr) + ' శాతం';
    });

    // 8. Ordinals (e.g., 73rd, 74th, 42nd, 1st, 2nd, 3rd)
    s = s.replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, function (_, numStr) {
      return ordinalToTeluguWords(numStr);
    });

    // 9. Years in context (1800-2099, e.g., "1955 చట్టం" -> "పందొమ్మిది వందల యాభై ఐదు చట్టం")
    s = s.replace(/\b(1[7-9]\d{2}|20\d{2})\b/g, function (yr) {
      return yearToTeluguWords(yr);
    });

    // 10. Indian-formatted numbers and decimals (e.g., 1,25,000 -> ఒక లక్ష ఇరవై ఐదు వేలు; 12.5 -> పన్నెండు పాయింట్ ఐదు)
    s = s.replace(/\b\d{1,3}(?:,\d{2,3})+(?:\.\d+)?\b/g, function (numStr) {
      return decimalToTeluguWords(numStr);
    });
    s = s.replace(/\b\d+\.\d+\b/g, function (numStr) {
      return decimalToTeluguWords(numStr);
    });
    s = s.replace(/\b\d+\b/g, function (numStr) {
      return intToTeluguWords(parseInt(numStr, 10));
    });

    // 11. Strip remaining brackets, slashes, pipes, and excessive punctuation
    s = s.replace(/[\[\]{}()]/g, ' ');
    s = s.replace(/\//g, ' ');
    s = s.replace(/[*_~`^]/g, ' ');
    s = s.replace(/\s*,\s*,+/g, ', ');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  // ---------------------------------------------------------
  // 3. SCREEN WAKE LOCK
  // ---------------------------------------------------------
  async function requestWakeLock() {
    if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && navigator.wakeLock) {
      try {
        if (wakeLock) return wakeLock;
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', function () {
          wakeLock = null;
        });
        return wakeLock;
      } catch (err) {
        wakeLock = null;
      }
    }
    return null;
  }

  function releaseWakeLock() {
    if (wakeLock !== null) {
      try {
        wakeLock.release().catch(function () {});
      } catch (err) {}
      wakeLock = null;
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && isPlayingQueue && !isPausedQueue) {
      requestWakeLock();
    }
  });

  // ---------------------------------------------------------
  // 4. FLOATING TTS BAR (#floatingTtsBar)
  // ---------------------------------------------------------
  function ensureFloatingBar() {
    var existing = document.getElementById('floatingTtsBar');
    if (existing) {
      if (existing.getAttribute('data-cs-tts') === '1') {
        ownsFloatingBar = true;
      }
      return existing;
    }
    if (!document.body) return null;

    var bar = document.createElement('div');
    bar.id = 'floatingTtsBar';
    bar.className = 'cs-tts-bar notranslate';
    bar.setAttribute('translate', 'no');
    bar.setAttribute('data-cs-tts', '1');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Text-to-speech controls');

    var speedOptionsHtml = DEFAULT_RATES.map(function (r) {
      var sel = (Math.abs(r - selectedRate) < 0.01) ? ' selected' : '';
      return '<option value="' + r + '"' + sel + '>' + r + 'x</option>';
    }).join('');
    var delayOptionsHtml = SDM_DELAY_OPTIONS.map(function (sec) {
      var sel = (sec === selectedDelaySec) ? ' selected' : '';
      return '<option value="' + sec + '"' + sel + '>' + sec + 's pause</option>';
    }).join('');

    bar.innerHTML =
      '<div class="cs-tts-edge-banner" id="csTtsEdgeBanner" role="alert" aria-live="polite" style="display:none;">' +
        '<span class="cs-tts-edge-text" id="csTtsEdgeText"></span>' +
        '<div class="cs-tts-edge-actions">' +
          '<a class="cs-tts-btn cs-tts-edge-btn" id="csTtsOpenEdgeBtn" href="microsoft-edge:" title="Open this page in Microsoft Edge">Open in Edge</a>' +
          '<button type="button" class="cs-tts-btn cs-tts-copy-btn" id="csTtsCopyUrlBtn" title="Copy current page URL">Copy URL</button>' +
        '</div>' +
      '</div>' +
      '<div class="cs-tts-main-row">' +
        '<span class="cs-tts-status" id="csTtsStatus">🎧 Listen Mode Ready</span>' +
        '<span class="cs-tts-countdown" id="csTtsCountdown" aria-live="polite" style="display:none;"></span>' +
        '<div class="cs-tts-controls">' +
          '<button type="button" class="cs-tts-btn cs-tts-play" id="csTtsPlayBtn" title="Play">▶ Play</button>' +
          '<button type="button" class="cs-tts-btn" id="csTtsPauseBtn" title="Pause or Resume" style="display:none;">⏸ Pause</button>' +
          '<button type="button" class="cs-tts-btn cs-tts-stop" id="csTtsStopBtn" title="Stop" style="display:none;">⏹ Stop</button>' +
          '<select class="cs-tts-select" id="csTtsSpeedSelect" aria-label="Speech speed" title="Speech speed">' +
            speedOptionsHtml +
          '</select>' +
          '<select class="cs-tts-select cs-tts-delay-select" id="csTtsDelaySelect" aria-label="Delay after question" title="Pause after each question">' +
            delayOptionsHtml +
          '</select>' +
          '<select class="cs-tts-select" id="csTtsVoiceSelect" aria-label="Language and voice" title="Language / Voice"></select>' +
          '<button type="button" class="cs-tts-btn cs-tts-close" id="csTtsCloseBtn" aria-label="Close TTS bar" title="Close">✕</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(bar);
    ownsFloatingBar = true;

    bindFloatingBarEvents(bar);
    populateVoiceSelect();
    return bar;
  }

  function populateVoiceSelect() {
    var select = document.getElementById('csTtsVoiceSelect');
    if (!select) return;

    var currentValue = selectedVoiceURI ? ('voice:' + selectedVoiceURI) : ('lang:' + selectedLang);
    select.innerHTML = '';

    var langGroup = document.createElement('optgroup');
    langGroup.label = 'Language (Auto Best Voice)';
    LANG_OPTIONS.forEach(function (opt) {
      var el = document.createElement('option');
      el.value = 'lang:' + opt.value;
      if (opt.value === 'te-IN' && (voicesLoaded || availableVoices.length > 0) && !hasTeluguVoice()) {
        el.textContent = opt.label + ' ⚠️ Open in Edge';
      } else {
        el.textContent = opt.label;
      }
      langGroup.appendChild(el);
    });
    select.appendChild(langGroup);

    var filteredVoices = availableVoices.filter(function (v) {
      var vl = normalizeLocale(v.lang);
      return vl.indexOf('en') === 0 ||
        vl.indexOf('te') === 0 ||
        vl.indexOf('hi') === 0 ||
        vl.indexOf('ta') === 0 ||
        vl.indexOf('ml') === 0 ||
        vl.indexOf('kn') === 0;
    });

    if (filteredVoices.length) {
      var voiceGroup = document.createElement('optgroup');
      voiceGroup.label = 'Installed Voices';
      filteredVoices.forEach(function (v) {
        var el = document.createElement('option');
        el.value = 'voice:' + v.voiceURI;
        el.textContent = v.name + ' (' + v.lang + ')';
        voiceGroup.appendChild(el);
      });
      select.appendChild(voiceGroup);
    }

    var hasCurrent = Array.prototype.some.call(select.options, function (o) {
      return o.value === currentValue;
    });
    if (hasCurrent) {
      select.value = currentValue;
    } else {
      select.value = 'lang:' + (LANG_OPTIONS.some(function (l) { return l.value === selectedLang; }) ? selectedLang : 'en-IN');
    }
  }

  function bindFloatingBarEvents(bar) {
    var playBtn = bar.querySelector('#csTtsPlayBtn');
    var pauseBtn = bar.querySelector('#csTtsPauseBtn');
    var stopBtn = bar.querySelector('#csTtsStopBtn');
    var speedSelect = bar.querySelector('#csTtsSpeedSelect');
    var delaySelect = bar.querySelector('#csTtsDelaySelect');
    var voiceSelect = bar.querySelector('#csTtsVoiceSelect');
    var closeBtn = bar.querySelector('#csTtsCloseBtn');
    var openEdgeBtn = bar.querySelector('#csTtsOpenEdgeBtn');
    var copyUrlBtn = bar.querySelector('#csTtsCopyUrlBtn');

    if (delaySelect) {
      delaySelect.addEventListener('change', function () {
        setQuestionDelay(parseInt(delaySelect.value, 10));
      });
    }

    if (openEdgeBtn) {
      openEdgeBtn.addEventListener('click', function () {
        openEdgeBtn.setAttribute('href', getEdgeLaunchUrl());
      });
    }

    if (copyUrlBtn) {
      copyUrlBtn.addEventListener('click', function () {
        copyCurrentUrl(copyUrlBtn);
      });
    }

    if (playBtn) {
      playBtn.addEventListener('click', function () {
        if (isPlayingQueue && isPausedQueue) {
          pauseResumeSpeech();
          return;
        }
        var target = activeContainer || lastContainer || document.querySelector(MOUNT_SELECTOR);
        if (target) {
          playFromContainer(target, target);
        }
      });
    }

    if (pauseBtn) {
      pauseBtn.addEventListener('click', pauseResumeSpeech);
    }

    if (stopBtn) {
      stopBtn.addEventListener('click', stopAllSpeech);
    }

    if (speedSelect) {
      speedSelect.addEventListener('change', function () {
        var nextRate = parseFloat(speedSelect.value);
        if (!isNaN(nextRate) && nextRate >= 0.5 && nextRate <= 2.5) {
          selectedRate = nextRate;
          writeStorage(STORAGE_RATE_KEY, selectedRate);
          if (isPlayingQueue && !isPausedQueue) {
            speakNextChunk(currentChunkIdx, sessionToken);
          }
        }
      });
    }

    if (voiceSelect) {
      voiceSelect.addEventListener('change', function () {
        var val = voiceSelect.value || '';
        if (val.indexOf('voice:') === 0) {
          selectedVoiceURI = val.slice(6);
          var picked = availableVoices.find(function (v) { return v.voiceURI === selectedVoiceURI; });
          if (picked && picked.lang) {
            selectedLang = picked.lang;
            writeStorage(STORAGE_LANG_KEY, selectedLang);
          }
          writeStorage(STORAGE_VOICE_KEY, selectedVoiceURI);
        } else if (val.indexOf('lang:') === 0) {
          selectedVoiceURI = '';
          selectedLang = val.slice(5) || 'en-IN';
          writeStorage(STORAGE_VOICE_KEY, '');
          writeStorage(STORAGE_LANG_KEY, selectedLang);
        }
        syncMissingVoiceWarning(true);
        if (isPlayingQueue && !isPausedQueue) {
          speakNextChunk(currentChunkIdx, sessionToken);
        }
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        stopAllSpeech();
        bar.classList.remove('show');
        bar.classList.remove('cs-tts-warn');
        if (document.body && document.body.classList) {
          document.body.classList.remove('cs-tts-bar-open');
          document.body.classList.remove('cs-tts-warn-open');
        }
        if (document.documentElement && document.documentElement.style && document.documentElement.style.removeProperty) {
          document.documentElement.style.removeProperty('--cs-tts-bar-height');
        }
      });
    }
  }

  function syncFloatingBarBodyState(bar) {
    if (!document.body || !document.body.classList) return;
    var isShown = bar && bar.classList && bar.classList.contains('show');
    var isWarn = bar && bar.classList && bar.classList.contains('cs-tts-warn');
    if (isShown) {
      document.body.classList.add('cs-tts-bar-open');
      if (isWarn) document.body.classList.add('cs-tts-warn-open');
      else document.body.classList.remove('cs-tts-warn-open');
      var setH = function () {
        if (document.documentElement && document.documentElement.style && bar.offsetHeight) {
          document.documentElement.style.setProperty('--cs-tts-bar-height', bar.offsetHeight + 'px');
        }
      };
      setH();
      if (typeof window.setTimeout === 'function') {
        window.setTimeout(setH, 0);
      }
    } else {
      document.body.classList.remove('cs-tts-bar-open');
      document.body.classList.remove('cs-tts-warn-open');
      if (document.documentElement && document.documentElement.style && document.documentElement.style.removeProperty) {
        document.documentElement.style.removeProperty('--cs-tts-bar-height');
      }
    }
  }

  function updateFloatingBarUI(currentSnippet, forceShow) {
    if (!ownsFloatingBar && document.getElementById('floatingTtsBar')) {
      return;
    }
    var bar = ensureFloatingBar();
    if (!bar || !ownsFloatingBar) return;

    var statusEl = bar.querySelector('#csTtsStatus');
    var playBtn = bar.querySelector('#csTtsPlayBtn');
    var pauseBtn = bar.querySelector('#csTtsPauseBtn');
    var stopBtn = bar.querySelector('#csTtsStopBtn');
    var edgeBanner = bar.querySelector('#csTtsEdgeBanner');
    var edgeText = bar.querySelector('#csTtsEdgeText');
    var openEdgeBtn = bar.querySelector('#csTtsOpenEdgeBtn');

    if (forceShow || isPlayingQueue || activeContainer) {
      bar.classList.add('show');
    }

    function hideEdgeBanner() {
      if (edgeBanner) {
        edgeBanner.style.display = 'none';
        if (edgeBanner.classList) edgeBanner.classList.remove('show');
      }
    }

    function showEdgeBanner(msg) {
      if (openEdgeBtn) {
        openEdgeBtn.setAttribute('href', getEdgeLaunchUrl());
      }
      if (edgeText) {
        edgeText.textContent = msg;
      }
      if (edgeBanner) {
        edgeBanner.style.display = 'flex';
        if (edgeBanner.classList) edgeBanner.classList.add('show');
      }
    }

    if (!synth || !hasUtterance) {
      hideEdgeBanner();
      if (statusEl) {
        statusEl.textContent = '⚠ TTS not supported';
        if (statusEl.classList) statusEl.classList.add('cs-tts-status-warn');
      }
      if (bar.classList) bar.classList.add('cs-tts-warn');
      if (playBtn) playBtn.disabled = true;
      if (pauseBtn) pauseBtn.style.display = 'none';
      if (stopBtn) stopBtn.style.display = 'none';
      syncFloatingBarBodyState(bar);
      return;
    }

    if (isPlayingQueue) {
      hideEdgeBanner();
      if (bar.classList) bar.classList.remove('cs-tts-warn');
      if (statusEl && statusEl.classList) statusEl.classList.remove('cs-tts-status-warn');
      if (playBtn) playBtn.style.display = 'none';
      if (pauseBtn) {
        pauseBtn.style.display = 'inline-flex';
        pauseBtn.textContent = isPausedQueue ? '▶ Resume' : '⏸ Pause';
      }
      if (stopBtn) stopBtn.style.display = 'inline-flex';
      if (statusEl) {
        statusEl.textContent = isPausedQueue ? '⏸ Paused' : ('🔊 ' + (currentSnippet || 'Reading...'));
      }
    } else {
      if (playBtn) playBtn.style.display = 'inline-flex';
      if (pauseBtn) pauseBtn.style.display = 'none';
      if (stopBtn) stopBtn.style.display = 'none';
      if (missingVoiceMessage) {
        if (bar.classList) bar.classList.add('cs-tts-warn');
        showEdgeBanner(missingVoiceMessage);
        if (statusEl) {
          statusEl.textContent = '⚠️ తెలుగు వాయిస్ లేదు';
          if (statusEl.classList) statusEl.classList.add('cs-tts-status-warn');
        }
      } else {
        hideEdgeBanner();
        if (bar.classList) bar.classList.remove('cs-tts-warn');
        if (statusEl) {
          statusEl.textContent = '🎧 Listen Mode Ready';
          if (statusEl.classList) statusEl.classList.remove('cs-tts-status-warn');
        }
      }
    }
    syncFloatingBarBodyState(bar);
  }

  // ---------------------------------------------------------
  // 5. IFRAME POSTMESSAGE HELPERS
  // ---------------------------------------------------------
  function resolveIframeWindow(domId) {
    if (domId) {
      var host = document.getElementById(domId);
      if (host) {
        var ifr = host.tagName === 'IFRAME' ? host : host.querySelector('iframe');
        if (ifr && ifr.contentWindow) return ifr.contentWindow;
      }
    }
    return activeIframeWindow;
  }

  function sendMessageToIframe(domId, msgObj) {
    var win = resolveIframeWindow(domId);
    if (win && typeof win.postMessage === 'function') {
      try {
        win.postMessage(msgObj, '*');
      } catch (e) {}
    }
  }

  function setActiveIframe(domId, iframeWindow, chapterId) {
    activeIframeDomId = domId || null;
    activeIframeWindow = iframeWindow || null;
    activeChapterId = chapterId ? String(chapterId) : '';
  }

  function handleParentMessage(e) {
    if (!e || !e.data || typeof e.data !== 'object') return;
    // Avoid double-speaking if a page ships its own non-cs-tts #floatingTtsBar handler
    var existingBar = document.getElementById('floatingTtsBar');
    if (existingBar && existingBar.getAttribute('data-cs-tts') !== '1') return;

    var data = e.data;
    if (data.type === 'speakQueue') {
      var hostEl = data.domId ? document.getElementById(data.domId) : null;
      activeContainer = (hostEl && hostEl.matches && hostEl.matches(MOUNT_SELECTOR)) ? hostEl : null;
      activeIframeDomId = data.domId || null;
      activeIframeWindow = e.source || null;
      activeChapterId = data.chapterId ? String(data.chapterId) : '';
      activeParagraphIndex = (typeof data.paragraphIndex === 'number' && data.paragraphIndex >= 0) ? data.paragraphIndex : -1;
      activeParagraphText = data.paragraphText ? String(data.paragraphText) : '';

      var safeQueue = [];
      (Array.isArray(data.queue) ? data.queue : []).forEach(function (item) {
        if (!item) return;
        var text = (typeof item === 'string') ? item : item.text;
        if (!text) return;
        var itemIdx = (typeof item === 'object')
          ? ((typeof item.paragraphIndex === 'number' && item.paragraphIndex >= 0) ? item.paragraphIndex : item.blockIndex)
          : undefined;
        var itemParaText = (typeof item === 'object' && item.paragraphText) ? String(item.paragraphText) : String(text);
        var itemLang = (typeof item === 'object' && item.lang) ? item.lang : (data.lang || '');
        var subParts = splitIntoMicroChunks(text, getChunkLimitForLang(itemLang || selectedLang, text));
        subParts.forEach(function (sp) {
          var chunkObj = {
            text: sp,
            blockIndex: (typeof item === 'object') ? (item.blockIndex !== undefined ? item.blockIndex : itemIdx) : undefined,
            paragraphIndex: itemIdx,
            paragraphText: itemParaText
          };
          if (itemLang) chunkObj.lang = itemLang;
          safeQueue.push(chunkObj);
        });
      });
      if (safeQueue.length) {
        ensureFloatingBar();
        playTextQueue(safeQueue, 0);
      }
    } else if (data.type === 'stopSpeechFromIframe') {
      stopAllSpeech();
    } else if (data.type === 'scrollParentToIframeY') {
      var ifr = null;
      if (data.domId) {
        var box = document.getElementById(data.domId);
        ifr = box ? (box.tagName === 'IFRAME' ? box : box.querySelector('iframe')) : null;
      }
      if (!ifr && e.source) {
        var frames = document.querySelectorAll('iframe');
        for (var i = 0; i < frames.length; i++) {
          if (frames[i].contentWindow === e.source) {
            ifr = frames[i];
            break;
          }
        }
      }
      if (ifr && typeof data.offsetY === 'number' && isFinite(data.offsetY)) {
        var rect = ifr.getBoundingClientRect();
        var targetY = window.scrollY + rect.top + data.offsetY - (window.innerHeight * 0.42);
        window.scrollTo({ top: Math.max(0, targetY), behavior: 'smooth' });
      }
    }
  }

  // ---------------------------------------------------------
  // 6. PLAYBACK ENGINE
  // ---------------------------------------------------------
  function findDirectParaButton(el) {
    if (!el || !el.children) return null;
    for (var i = 0; i < el.children.length; i++) {
      var child = el.children[i];
      if (child && child.classList && child.classList.contains('cs-tts-para-btn')) {
        return child;
      }
    }
    return null;
  }

  function resetParaButtons() {
    document.querySelectorAll('.cs-tts-para-btn.cs-tts-playing').forEach(function (b) {
      b.classList.remove('cs-tts-playing');
      b.textContent = '🔊';
      b.setAttribute('aria-pressed', 'false');
    });
  }

  function clearAllHighlights() {
    document.querySelectorAll('.tts-hl').forEach(function (n) {
      n.classList.remove('tts-hl');
    });
    document.querySelectorAll('.tts-reading-now').forEach(function (n) {
      n.classList.remove('tts-reading-now');
    });
    document.querySelectorAll('.cs-tts-trigger-btn.cs-tts-playing').forEach(function (b) {
      b.classList.remove('cs-tts-playing');
      b.textContent = '🔊 Listen';
      b.setAttribute('aria-pressed', 'false');
    });
    resetParaButtons();
  }

  function emitStateEvent(action) {
    try {
      if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
        var voiceStatus = getVoiceStatus(selectedLang);
        window.dispatchEvent(new window.CustomEvent('cs-tts-state', {
          detail: {
            action: action,
            lang: selectedLang,
            rate: selectedRate,
            hasVoice: voiceStatus.hasVoice,
            voiceStatus: voiceStatus,
            missingVoiceMessage: missingVoiceMessage,
            container: activeContainer,
            block: activeBlock,
            paragraphIndex: activeParagraphIndex,
            paragraphText: activeParagraphText,
            chapterId: activeChapterId,
            iframeDomId: activeIframeDomId
          }
        }));
      }
    } catch (e) {}
  }

  function clearSdmCountdownUI() {
    var badge = document.getElementById('csTtsCountdown');
    if (badge) {
      if (badge.style) badge.style.display = 'none';
      badge.textContent = '';
    }
    if (document.querySelectorAll) {
      var pills = document.querySelectorAll('.sdm-countdown');
      for (var i = 0; i < pills.length; i++) {
        if (pills[i].parentNode && typeof pills[i].parentNode.removeChild === 'function') {
          pills[i].parentNode.removeChild(pills[i]);
        }
      }
    }
  }

  function clearSdmCountdown() {
    if (countdownTimer !== null) {
      try { window.clearInterval(countdownTimer); } catch (e) {}
      countdownTimer = null;
    }
    isCountingDown = false;
    countdownRemaining = 0;
    countdownNextIdx = -1;
    countdownCardEl = null;
    clearSdmCountdownUI();
  }

  function renderSdmCountdown(remainingSec, cardEl) {
    var badge = document.getElementById('csTtsCountdown');
    if (badge) {
      badge.textContent = '⏳ ' + remainingSec + 's → Next';
      if (badge.style) badge.style.display = 'inline-flex';
    }
    var statusEl = document.getElementById('csTtsStatus');
    if (statusEl) {
      statusEl.textContent = '⏳ Next question in ' + remainingSec + 's...';
    }
    if (cardEl) {
      var host = (cardEl.closest && cardEl.closest('.sdm-qa-item')) || cardEl;
      if (host && host.querySelector) {
        var pill = host.querySelector('.sdm-countdown');
        if (!pill && document.createElement) {
          pill = document.createElement('span');
          pill.className = 'sdm-countdown notranslate';
          pill.setAttribute('translate', 'no');
          if (typeof host.appendChild === 'function') {
            host.appendChild(pill);
          }
        }
        if (pill) {
          pill.textContent = 'Next in ' + remainingSec + 's';
        }
      }
    }
  }

  function startSdmCountdown(nextIdx, token, delaySec, cardEl) {
    var waitSec = (typeof delaySec === 'number' && delaySec > 0) ? Math.ceil(delaySec) : selectedDelaySec;
    if (countdownTimer !== null) {
      try { window.clearInterval(countdownTimer); } catch (e) {}
      countdownTimer = null;
    }
    isCountingDown = true;
    countdownRemaining = waitSec;
    countdownNextIdx = nextIdx;
    countdownCardEl = cardEl || null;
    renderSdmCountdown(countdownRemaining, countdownCardEl);

    countdownTimer = window.setInterval(function () {
      if (token !== sessionToken || !isPlayingQueue || isPausedQueue) {
        if (countdownTimer !== null) {
          try { window.clearInterval(countdownTimer); } catch (e) {}
          countdownTimer = null;
        }
        return;
      }
      countdownRemaining -= 1;
      if (countdownRemaining <= 0) {
        clearSdmCountdown();
        speakNextChunk(nextIdx, token);
        return;
      }
      renderSdmCountdown(countdownRemaining, countdownCardEl);
    }, 1000);
  }

  function pauseSpeech() {
    if (!isPlayingQueue || isPausedQueue || !synth) return;
    isPausedQueue = true;
    if (countdownTimer !== null) {
      try { window.clearInterval(countdownTimer); } catch (e) {}
      countdownTimer = null;
    }
    try {
      synth.cancel();
    } catch (e) {}
    releaseWakeLock();
    updateFloatingBarUI();
    emitStateEvent('pause');
  }

  function resumeSpeech() {
    if (!isPlayingQueue || !isPausedQueue || !synth) return;
    isPausedQueue = false;
    requestWakeLock();
    updateFloatingBarUI();
    emitStateEvent('resume');
    if (isCountingDown && countdownRemaining > 0 && countdownNextIdx >= 0) {
      startSdmCountdown(countdownNextIdx, sessionToken, countdownRemaining, countdownCardEl);
      return;
    }
    speakNextChunk(currentChunkIdx, sessionToken);
  }

  function pauseResumeSpeech() {
    if (!isPlayingQueue || !synth) return;
    if (!isPausedQueue) {
      pauseSpeech();
    } else {
      resumeSpeech();
    }
  }

  function stopAllSpeech(silent, keepWarning) {
    var wasPlaying = isPlayingQueue;
    var prevParagraphIndex = activeParagraphIndex;
    var prevParagraphText = activeParagraphText;
    sessionToken++;
    clearSdmCountdown();
    isPlayingQueue = false;
    isPausedQueue = false;
    ttsQueue = [];
    currentChunkIdx = 0;
    activeBlock = null;
    activeParagraphIndex = -1;
    activeParagraphText = '';
    window._activeUtterance = null;
    if (!keepWarning) {
      missingVoiceMessage = '';
    }

    if (synth) {
      try {
        synth.cancel();
      } catch (e) {}
    }

    releaseWakeLock();
    clearAllHighlights();

    if (activeIframeDomId || activeIframeWindow) {
      sendMessageToIframe(activeIframeDomId, { action: 'clearHighlights' });
    }
    activeIframeDomId = null;
    activeIframeWindow = null;
    activeChapterId = '';

    updateFloatingBarUI('', !!keepWarning);
    if (!silent && wasPlaying) {
      activeParagraphIndex = prevParagraphIndex;
      activeParagraphText = prevParagraphText;
      emitStateEvent('stop');
      activeParagraphIndex = -1;
      activeParagraphText = '';
    }
  }

  function playTextQueue(chunks, startIndex) {
    if (!synth || !hasUtterance) {
      updateFloatingBarUI('', true);
      return;
    }

    var savedIframeId = activeIframeDomId;
    var savedIframeWin = activeIframeWindow;
    var savedChapterId = activeChapterId;
    var savedContainer = activeContainer;
    var savedBlock = activeBlock;
    var savedParaIdx = activeParagraphIndex;
    var savedParaText = activeParagraphText;

    stopAllSpeech(true);

    activeIframeDomId = savedIframeId;
    activeIframeWindow = savedIframeWin;
    activeChapterId = savedChapterId;
    activeContainer = savedContainer;
    activeBlock = savedBlock;
    activeParagraphIndex = savedParaIdx;
    activeParagraphText = savedParaText;

    var list = Array.isArray(chunks) ? chunks : [];
    var offset = (typeof startIndex === 'number' && startIndex > 0) ? startIndex : 0;
    ttsQueue = list.slice(offset);
    if (!ttsQueue.length) return;

    var firstItem = ttsQueue[0];
    if (firstItem && typeof firstItem === 'object') {
      if (typeof firstItem.paragraphIndex === 'number' && firstItem.paragraphIndex >= 0) {
        activeParagraphIndex = firstItem.paragraphIndex;
      } else if (typeof firstItem.blockIndex === 'number' && firstItem.blockIndex >= 0) {
        activeParagraphIndex = firstItem.blockIndex;
      }
      if (firstItem.paragraphText) {
        activeParagraphText = String(firstItem.paragraphText);
      } else if (!activeParagraphText && firstItem.text) {
        activeParagraphText = String(firstItem.text);
      }
    }

    isPlayingQueue = true;
    isPausedQueue = false;
    currentChunkIdx = 0;
    var myToken = ++sessionToken;

    if (activeContainer) {
      var btn = activeContainer.querySelector('.cs-tts-trigger-btn');
      if (btn) {
        btn.classList.add('cs-tts-playing');
        btn.textContent = '⏹ Stop';
        btn.setAttribute('aria-pressed', 'true');
      }
    }

    requestWakeLock();
    updateFloatingBarUI('', true);
    emitStateEvent('play');
    speakNextChunk(0, myToken);
  }

  function normalizeTeluguForTTS(rawText, lang) {
    var input = String(rawText === undefined || rawText === null ? '' : rawText);
    if (!input.trim()) return '';
    return normalizeForTTS(input, lang || selectedLang);
  }

  function speakNextChunk(idx, token) {
    if (token !== sessionToken || !isPlayingQueue || isPausedQueue) return;
    if (!synth || !hasUtterance) {
      stopAllSpeech();
      return;
    }
    if (idx >= ttsQueue.length) {
      var doneContainer = activeContainer;
      var doneTopicIdx = -1;
      var doneTotalPages = 0;
      if (doneContainer && typeof doneContainer.getAttribute === 'function') {
        var donePages = getSdmPages(doneContainer);
        doneTotalPages = donePages.length;
        if (donePages.length) {
          doneTopicIdx = readSdmTopicIndex(doneContainer);
        } else {
          var rawTIdx = doneContainer.getAttribute('data-sdm-topic');
          if (rawTIdx === null || rawTIdx === '') rawTIdx = doneContainer.getAttribute('data-topic-idx');
          if (rawTIdx === null || rawTIdx === '') rawTIdx = doneContainer.getAttribute('data-sdm-page-index');
          if (rawTIdx !== null && rawTIdx !== '') {
            var parsedTIdx = parseInt(rawTIdx, 10);
            if (!isNaN(parsedTIdx) && parsedTIdx >= 0) doneTopicIdx = parsedTIdx;
          }
        }
      }
      var doneDetail = {
        container: doneContainer,
        chapterId: activeChapterId || (doneContainer && doneContainer.getAttribute ? (doneContainer.getAttribute('data-chapter-id') || '') : ''),
        topicIdx: doneTopicIdx,
        totalPages: doneTotalPages,
        iframeDomId: activeIframeDomId,
        lang: selectedLang,
        rate: selectedRate,
        paragraphIndex: activeParagraphIndex,
        paragraphText: activeParagraphText
      };
      stopAllSpeech();
      try {
        if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new window.CustomEvent('cs-tts-chapter-complete', { detail: doneDetail }));
        }
      } catch (e) {}
      return;
    }

    currentChunkIdx = idx;
    var item = ttsQueue[idx];
    var text = (typeof item === 'string') ? item : (item && item.text ? item.text : '');
    if (!String(text).trim()) {
      speakNextChunk(idx + 1, token);
      return;
    }

    if (item && typeof item === 'object') {
      var nextIdx = (typeof item.paragraphIndex === 'number' && item.paragraphIndex >= 0)
        ? item.paragraphIndex
        : ((typeof item.blockIndex === 'number' && item.blockIndex >= 0) ? item.blockIndex : activeParagraphIndex);
      var changedPara = (nextIdx !== activeParagraphIndex && nextIdx >= 0);
      if (nextIdx >= 0) activeParagraphIndex = nextIdx;
      if (item.paragraphText) activeParagraphText = String(item.paragraphText);
      else if (changedPara) activeParagraphText = String(text);
      if (changedPara) {
        try {
          if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new window.CustomEvent('cs-tts-progress', {
              detail: {
                container: activeContainer,
                block: item.el || activeBlock,
                paragraphIndex: activeParagraphIndex,
                paragraphText: activeParagraphText,
                lang: selectedLang,
                rate: selectedRate
              }
            }));
          }
        } catch (e) {}
      }
    }

    updateFloatingBarUI(text, true);

    if (item && item.el && item.box) {
      ensureSdmPageVisibleForElement(item.box, item.el);
      activeBlock = item.el;
      item.box.classList.add('tts-reading-now');
      item.box.querySelectorAll('.tts-hl').forEach(function (n) {
        n.classList.remove('tts-hl');
      });
      item.el.classList.add('tts-hl');
      resetParaButtons();
      var paraBtn = findDirectParaButton(item.el);
      if (paraBtn) {
        paraBtn.classList.add('cs-tts-playing');
        paraBtn.textContent = '⏹';
        paraBtn.setAttribute('aria-pressed', 'true');
      }
      try {
        item.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (e) {}
    } else if (item && item.blockIndex !== undefined && (activeIframeDomId || activeIframeWindow)) {
      sendMessageToIframe(activeIframeDomId, {
        action: 'highlightBlock',
        index: item.blockIndex,
        paragraphIndex: (typeof item.paragraphIndex === 'number' && item.paragraphIndex >= 0) ? item.paragraphIndex : item.blockIndex,
        paragraphText: item.paragraphText || text
      });
    }

    // Cancel any leftover queued utterance to avoid overlap on rate/voice switch
    try {
      if (synth.speaking || synth.pending) {
        synth.cancel();
      }
    } catch (e) {}

    var preferredLang = (item && item.lang) ? item.lang : selectedLang;
    var chunkHasTelugu = hasTeluguScript(text);
    var preferredBase = resolveTargetLocale(preferredLang).split('-')[0];
    var effectiveLang = (chunkHasTelugu && preferredBase !== 'te') ? 'te-IN' : preferredLang;
    var effectiveBase = resolveTargetLocale(effectiveLang).split('-')[0];

    if (!availableVoices.length) {
      refreshVoicesArray();
    }

    if (effectiveBase === 'te' && !selectedVoiceURI) {
      if (!availableVoices.length && !voicesLoaded && !(item && item._voiceWaited)) {
        var waitItem = (typeof item === 'object' && item) ? Object.assign({}, item, { _voiceWaited: true }) : { text: text, lang: effectiveLang, _voiceWaited: true };
        ttsQueue[idx] = waitItem;
        updateFloatingBarUI('Loading Telugu voice...', true);
        window.setTimeout(function () {
          if (token === sessionToken && isPlayingQueue && !isPausedQueue) {
            refreshVoicesArray();
            if (!availableVoices.length) voicesLoaded = true;
            speakNextChunk(idx, token);
          }
        }, 350);
        return;
      }

      if (!hasTeluguVoice()) {
        missingVoiceMessage = TELUGU_NO_VOICE_MSG;
        try {
          if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new window.CustomEvent('cs-tts-missing-voice', {
              detail: {
                lang: 'te-IN',
                message: TELUGU_NO_VOICE_MSG,
                edgeUrl: getEdgeLaunchUrl(),
                voiceStatus: getVoiceStatus('te-IN')
              }
            }));
          }
        } catch (e) {}
        emitStateEvent('missing-voice');
        stopAllSpeech(true, true);
        return;
      }
      missingVoiceMessage = '';
    }

    var spokenText = normalizeTeluguForTTS(text, effectiveLang);
    if (!spokenText) {
      speakNextChunk(idx + 1, token);
      return;
    }

    var utterance = new window.SpeechSynthesisUtterance(spokenText);
    window._activeUtterance = utterance;

    var bestVoice = getBestVoice(effectiveLang);
    if (bestVoice) {
      utterance.voice = bestVoice;
      utterance.lang = bestVoice.lang;
    } else if (effectiveLang) {
      utterance.lang = effectiveLang;
    }

    utterance.rate = selectedRate;
    utterance.pitch = 1.0;

    utterance.onend = function () {
      if (token === sessionToken && isPlayingQueue && !isPausedQueue) {
        var nextItem = ttsQueue[idx + 1];
        if (item && item.isSdmQuestion && nextItem && nextItem.el !== item.el) {
          startSdmCountdown(idx + 1, token, selectedDelaySec, item.el);
          return;
        }
        window.setTimeout(function () {
          speakNextChunk(idx + 1, token);
        }, 40);
      }
    };

    utterance.onerror = function (err) {
      var code = err && err.error ? err.error : '';
      if (code === 'not-allowed') {
        try {
          if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new window.CustomEvent('cs-tts-autoplay-blocked', {
              detail: { code: code, text: text }
            }));
          }
        } catch (e) {}
        return;
      }
      if (code !== 'interrupted' && code !== 'canceled') {
        if (token === sessionToken && isPlayingQueue && !isPausedQueue) {
          window.setTimeout(function () {
            speakNextChunk(idx + 1, token);
          }, 60);
        }
      }
    };

    synth.speak(utterance);
  }

  // ---------------------------------------------------------
  // 7. DOM EXTRACTION & AUTO-MOUNT
  // ---------------------------------------------------------
  function isInsideSdmAnswer(el) {
    return !!(el && el.closest && (
      el.closest('.sdm-a') ||
      el.closest('[hidden]') ||
      el.closest('[data-sdm-answer-hidden="1"]')
    ));
  }

  var SDM_PILL_SELECTOR = '[data-sdm-topic-btn], .sdm-topic-pill';

  function isInsideSdmChrome(el) {
    return !!(el && el.closest && (
      el.closest('.sdm-pager') ||
      el.closest('.sdm-countdown') ||
      el.closest('.sdm-reveal-btn') ||
      el.closest('[data-sdm-topic-btn]') ||
      el.closest('.sdm-topic-pill') ||
      el.closest('[data-sdm-nav]') ||
      el.closest('[data-sdm-reveal]')
    ));
  }

  function isSdmQuestionEl(el) {
    if (!el) return false;
    if (el.matches && el.matches('.sdm-q')) return true;
    return !!(el.closest && el.closest('.sdm-q'));
  }

  function normalizeClickTarget(node) {
    var cur = node || null;
    while (cur && cur.nodeType !== 1) {
      cur = cur.parentElement || cur.parentNode || null;
    }
    return cur;
  }

  function closestSafe(node, selector) {
    var el = normalizeClickTarget(node);
    if (!el || !selector) return null;
    if (typeof el.closest === 'function') {
      try {
        return el.closest(selector);
      } catch (e) {}
    }
    while (el && el.nodeType === 1) {
      if (typeof el.matches === 'function') {
        try {
          if (el.matches(selector)) return el;
        } catch (e) {}
      }
      el = el.parentElement || el.parentNode || null;
    }
    return null;
  }

  function getSdmBookEl(container) {
    if (!container || container.nodeType !== 1) return null;
    if (container.matches && container.matches('.sdm-book')) return container;
    return container.querySelector ? container.querySelector('.sdm-book') : null;
  }

  function getSdmMountOwner(container) {
    if (!container || container.nodeType !== 1) return null;
    if (container.matches && container.matches(MOUNT_SELECTOR)) return container;
    return closestSafe(container, MOUNT_SELECTOR);
  }

  function parseSdmIndexAttr(el, attrNames, fallbackIdx) {
    if (el && typeof el.getAttribute === 'function' && Array.isArray(attrNames)) {
      for (var i = 0; i < attrNames.length; i++) {
        var raw = el.getAttribute(attrNames[i]);
        if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
          var parsed = parseInt(String(raw).trim(), 10);
          if (!isNaN(parsed) && parsed >= 0) return parsed;
        }
      }
    }
    return (typeof fallbackIdx === 'number' && !isNaN(fallbackIdx) && fallbackIdx >= 0) ? fallbackIdx : -1;
  }

  function getSdmPages(container) {
    if (!container || !container.querySelectorAll) return [];
    var book = getSdmBookEl(container);
    var scope = book || container;
    var raw = Array.prototype.slice.call(scope.querySelectorAll('.sdm-page'));
    if (book) {
      return raw.filter(function (page) {
        var pageBook = closestSafe(page, '.sdm-book');
        return !pageBook || pageBook === book;
      });
    }
    var owner = getSdmMountOwner(container);
    return raw.filter(function (page) {
      if (owner) {
        var pageOwner = closestSafe(page, MOUNT_SELECTOR);
        if (pageOwner && pageOwner !== owner) return false;
      }
      return true;
    });
  }

  function findSdmPagePos(pages, targetIdx) {
    if (!pages || !pages.length) return -1;
    var numeric = parseInt(targetIdx, 10);
    if (isNaN(numeric)) return 0;
    return Math.max(0, Math.min(pages.length - 1, numeric));
  }

  function getSdmTopicIndexForPage(pages, pos) {
    if (!pages || !pages.length) return 0;
    var numeric = parseInt(pos, 10);
    if (isNaN(numeric)) return 0;
    return Math.max(0, Math.min(pages.length - 1, numeric));
  }

  function collectSdmScopedNodes(container, selector) {
    var result = [];
    var roots = [];
    var book = getSdmBookEl(container);
    var owner = getSdmMountOwner(container);
    if (book) roots.push(book);
    if (container && roots.indexOf(container) === -1) roots.push(container);
    if (owner && roots.indexOf(owner) === -1) roots.push(owner);
    for (var r = 0; r < roots.length; r++) {
      if (!roots[r] || !roots[r].querySelectorAll) continue;
      var found = roots[r].querySelectorAll(selector);
      for (var i = 0; i < found.length; i++) {
        if (result.indexOf(found[i]) === -1) {
          if (owner && !book) {
            var nodeOwner = closestSafe(found[i], MOUNT_SELECTOR);
            if (nodeOwner && nodeOwner !== owner) continue;
          }
          result.push(found[i]);
        }
      }
      if (result.length > 0 && roots[r] === book) break;
    }
    return result;
  }

  function readSdmTopicIndex(container) {
    if (!container) return 0;
    var pages = getSdmPages(container);
    // Prefer currently active .sdm-page DOM index first (.is-active, then .sdm-page-active), then fall back to data-sdm-topic
    for (var i = 0; i < pages.length; i++) {
      if (pages[i].classList && pages[i].classList.contains('is-active')) {
        return i;
      }
    }
    for (var j = 0; j < pages.length; j++) {
      if (pages[j].classList && pages[j].classList.contains('sdm-page-active')) {
        return j;
      }
    }
    var book = getSdmBookEl(container);
    var owner = getSdmMountOwner(container);
    var attrSources = [];
    if (book) attrSources.push(book);
    if (container && attrSources.indexOf(container) === -1) attrSources.push(container);
    if (owner && attrSources.indexOf(owner) === -1) attrSources.push(owner);

    for (var s = 0; s < attrSources.length; s++) {
      var parsed = parseSdmIndexAttr(attrSources[s], ['data-sdm-topic', 'data-topic-idx', 'data-sdm-page-index'], -1);
      if (parsed >= 0) {
        return pages.length ? Math.max(0, Math.min(pages.length - 1, parsed)) : parsed;
      }
    }
    return 0;
  }

  function getActiveSdmPage(container) {
    var pages = getSdmPages(container);
    if (!pages.length) return null;
    var curTopic = readSdmTopicIndex(container);
    var pos = findSdmPagePos(pages, curTopic);
    return (pos >= 0 && pos < pages.length) ? pages[pos] : pages[0];
  }

  function toggleSdmReveal(btn, explicitQaItem) {
    if (!btn) return false;
    var targetSel = btn.getAttribute ? btn.getAttribute('data-sdm-reveal') : '';
    var qaItem = explicitQaItem || closestSafe(btn, '.sdm-qa-item') || btn.parentNode;
    var ans = null;
    if (targetSel && (targetSel.charAt(0) === '#' || targetSel.charAt(0) === '.')) {
      ans = document.querySelector ? document.querySelector(targetSel) : null;
    }
    if (!ans && qaItem && qaItem.querySelector) {
      ans = qaItem.querySelector('.sdm-a');
    }
    if (!ans) return false;

    var currentlyHidden = (ans.hasAttribute && ans.hasAttribute('hidden')) ||
      ans.hidden === true ||
      (ans.classList && ans.classList.contains('sdm-a-hidden'));

    if (currentlyHidden) {
      if (typeof ans.removeAttribute === 'function') ans.removeAttribute('hidden');
      ans.hidden = false;
      if (ans.classList) ans.classList.remove('sdm-a-hidden');
      if (typeof ans.setAttribute === 'function') ans.setAttribute('aria-hidden', 'false');
      if (qaItem && qaItem.classList) qaItem.classList.add('sdm-revealed');
      if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', 'true');
      if (/show/i.test(btn.textContent || '')) {
        btn.textContent = btn.textContent.replace(/show/i, 'Hide');
      } else if (!btn.textContent || !String(btn.textContent).trim()) {
        btn.textContent = 'Hide Answer';
      }
      return true;
    }

    if (typeof ans.setAttribute === 'function') ans.setAttribute('hidden', '');
    ans.hidden = true;
    if (ans.classList) ans.classList.add('sdm-a-hidden');
    if (typeof ans.setAttribute === 'function') ans.setAttribute('aria-hidden', 'true');
    if (qaItem && qaItem.classList) qaItem.classList.remove('sdm-revealed');
    if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', 'false');
    if (/hide/i.test(btn.textContent || '')) {
      btn.textContent = btn.textContent.replace(/hide/i, 'Show');
    } else if (!btn.textContent || !String(btn.textContent).trim()) {
      btn.textContent = 'Show Answer';
    }
    return false;
  }

  function dedupeInlineTtsButtons(sectionEl) {
    if (!sectionEl || sectionEl.nodeType !== 1 || !sectionEl.querySelectorAll) return;
    // Remove duplicate .cs-tts-para-btn buttons inside the same parent block
    var paraBtns = Array.prototype.slice.call(sectionEl.querySelectorAll('.cs-tts-para-btn'));
    var seenParents = [];
    for (var i = 0; i < paraBtns.length; i++) {
      var btn = paraBtns[i];
      var parent = btn.parentNode;
      if (!parent) continue;
      if (seenParents.indexOf(parent) !== -1) {
        if (typeof parent.removeChild === 'function') parent.removeChild(btn);
        else if (typeof btn.remove === 'function') btn.remove();
      } else {
        seenParents.push(parent);
      }
    }
    // Remove stray duplicate .cs-tts-mount-bar elements inside the page
    var bars = Array.prototype.slice.call(sectionEl.querySelectorAll('.cs-tts-mount-bar'));
    for (var j = 1; j < bars.length; j++) {
      if (typeof bars[j].remove === 'function') bars[j].remove();
      else if (bars[j].parentNode && typeof bars[j].parentNode.removeChild === 'function') {
        bars[j].parentNode.removeChild(bars[j]);
      }
    }
  }

  function remountSdmSection(sectionEl, owner) {
    if (!sectionEl || sectionEl.nodeType !== 1 || !sectionEl.querySelectorAll) return;
    if (sectionEl.getAttribute && sectionEl.getAttribute('data-sdm-lazy-page') === '1') return;
    var mountTarget = owner || getSdmMountOwner(sectionEl) || sectionEl;
    dedupeInlineTtsButtons(sectionEl);
    var qaItems = sectionEl.querySelectorAll('.sdm-qa-item');
    for (var q = 0; q < qaItems.length; q++) {
      mountSdmQaItem(qaItems[q]);
    }
    mountParagraphButtons(mountTarget, sectionEl);
  }

  function getTopLevelSdmBooks(container) {
    if (!container || !container.querySelectorAll) return [];
    if (container.matches && container.matches('.sdm-book')) return [container];
    var allBooks = Array.prototype.slice.call(container.querySelectorAll('.sdm-book'));
    return allBooks.filter(function (b) {
      var p = b.parentNode;
      while (p && p !== container) {
        if (p.matches && p.matches('.sdm-book')) return false;
        p = p.parentNode;
      }
      return true;
    });
  }

  function insertAfterNode(parent, newNode, refNode) {
    if (!parent || !newNode) return;
    if (refNode && refNode.parentNode === parent && refNode.nextSibling && typeof parent.insertBefore === 'function') {
      parent.insertBefore(newNode, refNode.nextSibling);
    } else if (typeof parent.appendChild === 'function') {
      parent.appendChild(newNode);
    }
  }

  function normalizeSdmKey(str) {
    return String(str || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/🔊/g, ' ')
      .replace(/\blisten\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function getSdmPageTitleKey(page) {
    if (!page) return '';
    if (typeof page.getAttribute === 'function') {
      var attrTitle = page.getAttribute('data-topic-title') || page.getAttribute('data-title') || '';
      if (attrTitle && normalizeSdmKey(attrTitle)) return normalizeSdmKey(attrTitle);
    }
    if (page.querySelector) {
      var heading = page.querySelector('h1, h2, h3, h4, .sdm-topic-title, .topic-title, .sdm-heading');
      if (heading) {
        var hKey = normalizeSdmKey(heading.textContent || heading.innerText || '');
        if (hKey) return hKey;
      }
    }
    return '';
  }

  function getSdmPageBodyInfo(page) {
    if (!page) return { len: 0, head: '', tail: '', fp: '' };
    var rawText = '';
    if (typeof page.cloneNode === 'function') {
      var clone = page.cloneNode(true);
      if (clone.querySelectorAll) {
        clone.querySelectorAll('.cs-tts-mount-bar, .cs-tts-para-btn, .sdm-pager, .sdm-pills, .sdm-reveal-btn, .sdm-countdown, button, script, style').forEach(function (n) {
          if (typeof n.remove === 'function') n.remove();
          else if (n.parentNode && typeof n.parentNode.removeChild === 'function') n.parentNode.removeChild(n);
        });
      }
      rawText = clone.innerText || clone.textContent || '';
    } else {
      rawText = page.innerText || page.textContent || '';
    }
    var norm = normalizeSdmKey(rawText);
    var head = norm.slice(0, 160);
    var tail = norm.slice(-80);
    return { len: norm.length, head: head, tail: tail, fp: norm.length + ':' + head + '|' + tail };
  }

  function removeDomNode(node) {
    if (!node) return;
    if (typeof node.remove === 'function') node.remove();
    else if (node.parentNode && typeof node.parentNode.removeChild === 'function') node.parentNode.removeChild(node);
  }

  function dedupeSdmBookTopics(book, owner) {
    var summary = { removedPages: 0, removedPills: 0, totalPages: 0, totalPills: 0, activeIdx: 0 };
    if (!book || book.nodeType !== 1 || !book.querySelectorAll) return summary;

    var origPages = Array.prototype.slice.call(book.querySelectorAll('.sdm-page'));
    var origPills = Array.prototype.slice.call(book.querySelectorAll(SDM_PILL_SELECTOR));
    if (!origPages.length && !origPills.length) return summary;

    var aligned = (origPills.length === origPages.length && origPages.length > 0);
    var origActiveIdx = -1;
    for (var ai = 0; ai < origPages.length; ai++) {
      if (origPages[ai].classList && (origPages[ai].classList.contains('is-active') || origPages[ai].classList.contains('sdm-page-active'))) {
        origActiveIdx = ai;
        break;
      }
    }

    var seenIds = {};
    var seenBodyFps = {};
    var seenTitleHeads = {};
    var keptPages = [];
    var keptPills = [];
    var keptActiveIdx = -1;

    for (var i = 0; i < origPages.length; i++) {
      var pg = origPages[i];
      var isLazyPage = !!(pg.getAttribute && pg.getAttribute('data-sdm-lazy-page') === '1');
      var pid = (pg.id && String(pg.id).trim()) ? String(pg.id).trim() : '';
      var titleKey = getSdmPageTitleKey(pg);
      if (!titleKey && aligned && origPills[i]) {
        titleKey = normalizeSdmKey(origPills[i].textContent || origPills[i].innerText || '');
      }
      var body;
      if (isLazyPage) {
        var lazyFp = (pg.getAttribute && pg.getAttribute('data-sdm-fp')) || '';
        var lazyHead = (pg.getAttribute && pg.getAttribute('data-sdm-head')) || '';
        var lazyLen = parseInt((pg.getAttribute && pg.getAttribute('data-sdm-len')) || '0', 10) || 0;
        body = { fp: lazyFp, head: lazyHead, len: lazyLen };
      } else {
        body = getSdmPageBodyInfo(pg);
      }
      var head80 = body.head.slice(0, 80);
      var isDup = false;

      if (pid && seenIds[pid]) {
        isDup = true;
      } else if (body.fp && body.len >= 25 && seenBodyFps[body.fp]) {
        isDup = true;
      } else if (titleKey && titleKey.length >= 3 && seenTitleHeads[titleKey]) {
        var heads = seenTitleHeads[titleKey];
        if (!isLazyPage && (body.len < 25 || heads.indexOf(head80) !== -1)) {
          isDup = true;
        } else if (isLazyPage && (head80 ? heads.indexOf(head80) !== -1 : body.len === 0)) {
          isDup = true;
        }
      }

      if (isDup) {
        removeDomNode(pg);
        summary.removedPages++;
        if (aligned && origPills[i]) {
          removeDomNode(origPills[i]);
          summary.removedPills++;
        }
        continue;
      }

      if (pid) seenIds[pid] = true;
      if (body.len >= 25) seenBodyFps[body.fp] = true;
      if (titleKey && titleKey.length >= 3) {
        if (!seenTitleHeads[titleKey]) seenTitleHeads[titleKey] = [];
        seenTitleHeads[titleKey].push(head80);
      }

      if (i === origActiveIdx) keptActiveIdx = keptPages.length;
      keptPages.push(pg);
      if (aligned && origPills[i]) keptPills.push(origPills[i]);
    }

    if (!aligned) {
      var titleCounts = {};
      for (var tc = 0; tc < keptPages.length; tc++) {
        var tk = getSdmPageTitleKey(keptPages[tc]);
        if (tk) titleCounts[tk] = (titleCounts[tk] || 0) + 1;
      }
      var currentPills = Array.prototype.slice.call(book.querySelectorAll(SDM_PILL_SELECTOR));
      var seenPillIds = {};
      var seenPillCounts = {};
      for (var p = 0; p < currentPills.length; p++) {
        var pill = currentPills[p];
        var pillId = (pill.id && String(pill.id).trim()) ? String(pill.id).trim() : '';
        var pillLabel = normalizeSdmKey(pill.textContent || pill.innerText || '');
        var allowed = (pillLabel && titleCounts[pillLabel]) ? titleCounts[pillLabel] : 1;
        var seenCount = (pillLabel && seenPillCounts[pillLabel]) ? seenPillCounts[pillLabel] : 0;
        var dupPill = false;
        if (pillId && seenPillIds[pillId]) {
          dupPill = true;
        } else if (currentPills.length > keptPages.length && pillLabel && pillLabel.length >= 2 && seenCount >= allowed) {
          dupPill = true;
        }
        if (dupPill) {
          removeDomNode(pill);
          summary.removedPills++;
          continue;
        }
        if (pillId) seenPillIds[pillId] = true;
        if (pillLabel && pillLabel.length >= 2) seenPillCounts[pillLabel] = seenCount + 1;
        keptPills.push(pill);
      }
    }

    var activeIdx = 0;
    if (keptPages.length) {
      if (keptActiveIdx >= 0) {
        activeIdx = keptActiveIdx;
      } else {
        var attrActive = parseSdmIndexAttr(book, ['data-sdm-topic', 'data-topic-idx', 'data-sdm-page-index'], 0);
        activeIdx = Math.max(0, Math.min(keptPages.length - 1, attrActive >= 0 ? attrActive : 0));
      }
    }

    keptPills.forEach(function (btn, idx) {
      var isOn = (idx === activeIdx);
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('data-topic-idx', String(idx));
        if (btn.hasAttribute && btn.hasAttribute('data-sdm-topic-btn')) {
          btn.setAttribute('data-sdm-topic-btn', String(idx));
        }
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
        btn.setAttribute('aria-selected', isOn ? 'true' : 'false');
      }
      if (btn.classList) {
        if (typeof btn.classList.toggle === 'function') btn.classList.toggle('is-active', isOn);
        else if (isOn) btn.classList.add('is-active');
        else btn.classList.remove('is-active');
      }
    });

    keptPages.forEach(function (page, idx) {
      var isOn = (idx === activeIdx);
      if (typeof page.setAttribute === 'function') {
        page.setAttribute('data-topic-idx', String(idx));
        page.setAttribute('data-sdm-page-index', String(idx));
        page.setAttribute('aria-hidden', isOn ? 'false' : 'true');
      }
      if (page.classList) {
        if (typeof page.classList.toggle === 'function') {
          page.classList.toggle('is-active', isOn);
          page.classList.toggle('sdm-page-active', isOn);
        } else if (isOn) {
          page.classList.add('is-active');
          page.classList.add('sdm-page-active');
        } else {
          page.classList.remove('is-active');
          page.classList.remove('sdm-page-active');
        }
      }
      if (isOn) {
        if (typeof page.removeAttribute === 'function' && page.hasAttribute && page.hasAttribute('hidden')) page.removeAttribute('hidden');
        if (page.hidden === true) page.hidden = false;
        if (page.style && page.style.display === 'none') {
          var orig = (page.getAttribute && page.getAttribute('data-sdm-orig-display')) || '';
          page.style.display = orig || '';
        }
      }
    });

    var targets = [book];
    if (owner && owner !== book) targets.push(owner);
    targets.forEach(function (t) {
      if (t && typeof t.setAttribute === 'function') {
        t.setAttribute('data-sdm-topic', String(activeIdx));
        t.setAttribute('data-topic-idx', String(activeIdx));
        t.setAttribute('data-sdm-page-index', String(activeIdx));
        t.setAttribute('data-sdm-deduped', '1');
      }
    });

    Array.prototype.slice.call(book.querySelectorAll('.sdm-cur-topic')).forEach(function (n) {
      n.textContent = String(keptPages.length ? (activeIdx + 1) : 0);
    });
    Array.prototype.slice.call(book.querySelectorAll('.sdm-tot-topic')).forEach(function (n) {
      n.textContent = String(keptPages.length);
    });
    Array.prototype.slice.call(book.querySelectorAll('[data-sdm-nav]')).forEach(function (navBtn) {
      var navDir = String(navBtn.getAttribute('data-sdm-nav') || '').toLowerCase().trim();
      if (navDir === 'prev' || navDir === 'previous' || navDir === '-1' || navDir === 'first') {
        navBtn.disabled = (activeIdx === 0);
      } else if (navDir === 'next' || navDir === '+1' || navDir === '1' || navDir === 'last') {
        navBtn.disabled = (activeIdx >= keptPages.length - 1);
      }
    });

    summary.totalPages = keptPages.length;
    summary.totalPills = keptPills.length;
    summary.activeIdx = activeIdx;
    return summary;
  }

  function mergeDuplicateSdmBooks(container) {
    if (!container || container.nodeType !== 1 || !container.querySelectorAll) return null;
    if (container.matches && container.matches('.sdm-book')) {
      dedupeSdmBookTopics(container, getSdmMountOwner(container));
      return container;
    }
    var books = getTopLevelSdmBooks(container);
    if (!books.length) return null;
    var primary = books[0];
    if (books.length === 1) {
      dedupeSdmBookTopics(primary, container);
      return primary;
    }

    var primaryPills = Array.prototype.slice.call(primary.querySelectorAll(SDM_PILL_SELECTOR));
    var pillHost = (primaryPills.length && primaryPills[0].parentNode)
      ? primaryPills[0].parentNode
      : (primary.querySelector('.sdm-pills, .sdm-topic-pills, .sdm-topic-bar, .sdm-toc') || null);
    var pillInsertAfter = primaryPills.length ? primaryPills[primaryPills.length - 1] : null;

    var primaryPages = Array.prototype.slice.call(primary.querySelectorAll('.sdm-page'));
    var pageHost = (primaryPages.length && primaryPages[primaryPages.length - 1].parentNode)
      ? primaryPages[primaryPages.length - 1].parentNode
      : primary;
    var pageInsertAfter = primaryPages.length ? primaryPages[primaryPages.length - 1] : null;

    for (var bi = 1; bi < books.length; bi++) {
      var sec = books[bi];
      var secPills = Array.prototype.slice.call(sec.querySelectorAll(SDM_PILL_SELECTOR));
      if (secPills.length) {
        if (!pillHost && document.createElement) {
          pillHost = document.createElement('div');
          pillHost.className = 'sdm-pills';
          if (typeof primary.insertBefore === 'function' && primary.firstChild) {
            primary.insertBefore(pillHost, primary.firstChild);
          } else if (typeof primary.appendChild === 'function') {
            primary.appendChild(pillHost);
          }
        }
        for (var pi = 0; pi < secPills.length; pi++) {
          var pill = secPills[pi];
          insertAfterNode(pillHost, pill, pillInsertAfter);
          pillInsertAfter = pill;
        }
      }

      var secPages = Array.prototype.slice.call(sec.querySelectorAll('.sdm-page'));
      for (var pgi = 0; pgi < secPages.length; pgi++) {
        var pg = secPages[pgi];
        insertAfterNode(pageHost, pg, pageInsertAfter);
        pageInsertAfter = pg;
      }

      // Remove secondary .sdm-book wrapper so duplicate pills/pagers never render in two places
      removeDomNode(sec);
    }

    // Dedupe any extra .sdm-pager bars inside primary
    var pagers = Array.prototype.slice.call(primary.querySelectorAll('.sdm-pager'));
    for (var pr = 1; pr < pagers.length; pr++) {
      removeDomNode(pagers[pr]);
    }

    if (typeof primary.setAttribute === 'function') primary.setAttribute('data-sdm-merged', '1');
    if (typeof container.setAttribute === 'function') container.setAttribute('data-sdm-merged', '1');

    // Strip duplicate topic pills/pages, re-index 0..N-1, and sync .sdm-tot-topic to actual page count
    dedupeSdmBookTopics(primary, container);
    return primary;
  }

  function getActiveSdmPage(container) {
    if (!container || !container.querySelectorAll) return null;
    var pages = getSdmPages(container);
    if (!pages.length) return null;
    for (var i = 0; i < pages.length; i++) {
      if (pages[i].classList && pages[i].classList.contains('is-active')) {
        return pages[i];
      }
    }
    for (var j = 0; j < pages.length; j++) {
      if (pages[j].classList && pages[j].classList.contains('sdm-page-active')) {
        return pages[j];
      }
    }
    var idx = readSdmTopicIndex(container);
    var clamped = Math.max(0, Math.min(pages.length - 1, isNaN(idx) ? 0 : idx));
    return pages[clamped] || pages[0];
  }

  function isInsideInactiveSdmPage(node) {
    var pg = closestSafe(node, '.sdm-page');
    if (!pg) return false;
    if (pg.getAttribute && pg.getAttribute('data-sdm-lazy-page') === '1') return true;
    if (pg.classList && (pg.classList.contains('is-active') || pg.classList.contains('sdm-page-active'))) {
      return false;
    }
    var book = closestSafe(pg, '.sdm-book') || closestSafe(pg, MOUNT_SELECTOR);
    if (book && book.querySelectorAll) {
      var pages = getSdmPages(book);
      if (pages.length > 1) {
        return getActiveSdmPage(book) !== pg;
      }
    }
    if (pg.hasAttribute && pg.hasAttribute('hidden')) return true;
    if (pg.hidden === true) return true;
    if (pg.getAttribute && pg.getAttribute('aria-hidden') === 'true') return true;
    if (pg.style && pg.style.display === 'none') return true;
    return false;
  }

  function setSdmPage(container, pageIndex, opts) {
    var options = opts || {};
    if (!container || !container.querySelectorAll) return -1;
    var book = (container.matches && container.matches('.sdm-book'))
      ? container
      : (mergeDuplicateSdmBooks(container) || (container.querySelector ? container.querySelector('.sdm-book') : null));
    var scope = book || container;
    var owner = getSdmMountOwner(container);

    var pages = Array.prototype.slice.call(scope.querySelectorAll('.sdm-page'));
    if (!pages.length) return -1;
    var pills = Array.prototype.slice.call(scope.querySelectorAll(SDM_PILL_SELECTOR));
    if (!pills.length && !book && owner && owner !== scope && owner.querySelectorAll) {
      pills = Array.prototype.slice.call(owner.querySelectorAll(SDM_PILL_SELECTOR));
    }

    var parsed = parseInt(pageIndex, 10);
    var clamped = Math.max(0, Math.min(pages.length - 1, isNaN(parsed) ? 0 : parsed));

    // Explicitly loop EVERY page using numeric index (never attribute selectors)
    pages.forEach(function (p, i) {
      var active = (i === clamped);
      if (p.classList) {
        if (typeof p.classList.toggle === 'function') {
          p.classList.toggle('is-active', active);
          p.classList.toggle('sdm-page-active', active);
        } else if (active) {
          p.classList.add('is-active');
          p.classList.add('sdm-page-active');
        } else {
          p.classList.remove('is-active');
          p.classList.remove('sdm-page-active');
        }
      }
      if (active) {
        if (typeof p.removeAttribute === 'function' && p.hasAttribute && p.hasAttribute('hidden')) {
          p.removeAttribute('hidden');
        }
        if (p.hidden === true) p.hidden = false;
        if (p.style && p.style.display === 'none') {
          var origDisplay = (p.getAttribute && p.getAttribute('data-sdm-orig-display')) || '';
          p.style.display = origDisplay || '';
        }
      } else if (p.style && p.style.display && p.style.display !== 'none') {
        if (typeof p.setAttribute === 'function' && !(p.getAttribute && p.getAttribute('data-sdm-orig-display'))) {
          p.setAttribute('data-sdm-orig-display', p.style.display);
        }
        p.style.display = 'none';
      }
      if (typeof p.setAttribute === 'function') {
        p.setAttribute('aria-hidden', active ? 'false' : 'true');
      }
    });

    // Explicitly loop EVERY pill using numeric index (immune to Google Translate attribute mutation)
    pills.forEach(function (btn, i) {
      var pillActive = (i === clamped);
      if (btn.classList) {
        if (typeof btn.classList.toggle === 'function') {
          btn.classList.toggle('is-active', pillActive);
        } else if (pillActive) {
          btn.classList.add('is-active');
        } else {
          btn.classList.remove('is-active');
        }
      }
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('aria-pressed', pillActive ? 'true' : 'false');
        btn.setAttribute('aria-selected', pillActive ? 'true' : 'false');
      }
    });

    var attrTargets = [];
    if (book) attrTargets.push(book);
    if (container && attrTargets.indexOf(container) === -1) attrTargets.push(container);
    if (owner && attrTargets.indexOf(owner) === -1) attrTargets.push(owner);
    for (var t = 0; t < attrTargets.length; t++) {
      if (attrTargets[t] && typeof attrTargets[t].setAttribute === 'function') {
        attrTargets[t].setAttribute('data-sdm-topic', String(clamped));
        attrTargets[t].setAttribute('data-topic-idx', String(clamped));
        attrTargets[t].setAttribute('data-sdm-page-index', String(clamped));
      }
    }

    // Update .sdm-cur-topic (clamped + 1) and .sdm-tot-topic (pages.length)
    var curTopicEls = collectSdmScopedNodes(scope, '.sdm-cur-topic');
    for (var c = 0; c < curTopicEls.length; c++) {
      curTopicEls[c].textContent = String(clamped + 1);
    }
    var totTopicEls = collectSdmScopedNodes(scope, '.sdm-tot-topic');
    for (var tot = 0; tot < totTopicEls.length; tot++) {
      totTopicEls[tot].textContent = String(pages.length);
    }

    // Sync [data-sdm-nav="prev"] / [data-sdm-nav="next"] / [data-sdm-nav="-1"] / [data-sdm-nav="1"] disabled states
    var navBtns = collectSdmScopedNodes(scope, '[data-sdm-nav]');
    for (var n = 0; n < navBtns.length; n++) {
      var navDir = String(navBtns[n].getAttribute('data-sdm-nav') || '').toLowerCase().trim();
      if (navDir === 'prev' || navDir === 'previous' || navDir === '-1' || navDir === 'first') {
        navBtns[n].disabled = (clamped === 0);
      } else if (navDir === 'next' || navDir === '+1' || navDir === '1' || navDir === 'last') {
        navBtns[n].disabled = (clamped === pages.length - 1);
      }
    }

    var pagerScope = owner || scope;
    var pager = pagerScope && pagerScope.querySelector ? pagerScope.querySelector('.sdm-pager') : null;
    if (pager) {
      var info = pager.querySelector('.sdm-pager-info');
      if (info) info.textContent = 'Page ' + (clamped + 1) + ' of ' + pages.length;
      var prevBtn = pager.querySelector('.sdm-prev-btn');
      var nextBtn = pager.querySelector('.sdm-next-btn');
      if (prevBtn) prevBtn.disabled = (clamped === 0);
      if (nextBtn) nextBtn.disabled = (clamped === pages.length - 1);
    }

    var activePage = pages[clamped];
    if (!options.skipRemount && activePage) {
      remountSdmSection(activePage, owner || scope);
    }

    if (!options.silentEvent) {
      try {
        if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new window.CustomEvent('cs-sdm-page', {
            detail: {
              container: owner || scope,
              sdmBook: book || null,
              pageIndex: clamped,
              topicIdx: clamped,
              totalPages: pages.length,
              source: options.source || 'api'
            }
          }));
        }
      } catch (e) {}
    }
    return clamped;
  }

  function ensureSdmPageVisibleForElement(container, el) {
    if (!container || !el) return;
    var page = closestSafe(el, '.sdm-page');
    if (!page) return;
    var pages = getSdmPages(container);
    var pos = pages.indexOf(page);
    if (pos >= 0) {
      var pageTopicIdx = getSdmTopicIndexForPage(pages, pos);
      var cur = readSdmTopicIndex(container);
      if (cur !== pageTopicIdx || (page.classList && !page.classList.contains('sdm-page-active') && !page.classList.contains('is-active'))) {
        setSdmPage(container, pageTopicIdx, { silentEvent: true, skipRemount: true });
      }
    }
  }

  function mountSdmPager(container) {
    var pages = getSdmPages(container);
    if (!pages.length) return false;
    var existing = container.querySelector ? container.querySelector('.sdm-pager') : null;
    var hasCustomNav = collectSdmScopedNodes(container, '[data-sdm-topic-btn], [data-sdm-nav]').length > 0;
    if (container.getAttribute('data-sdm-pager-mounted') === '1' || existing) {
      var saved = readSdmTopicIndex(container);
      setSdmPage(container, saved, { silentEvent: true, skipRemount: true });
      return false;
    }

    if (hasCustomNav) {
      container.setAttribute('data-sdm-pager-mounted', '1');
      setSdmPage(container, readSdmTopicIndex(container), { silentEvent: true, skipRemount: true });
      return true;
    }

    container.setAttribute('data-sdm-pager-mounted', '1');
    var pager = document.createElement('div');
    pager.className = 'sdm-pager notranslate';
    pager.setAttribute('translate', 'no');
    pager.setAttribute('role', 'navigation');
    pager.setAttribute('aria-label', 'Card pagination');

    var prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'sdm-pager-btn sdm-prev-btn';
    prevBtn.textContent = '← Prev';
    prevBtn.setAttribute('aria-label', 'Previous page');

    var info = document.createElement('span');
    info.className = 'sdm-pager-info';
    info.setAttribute('aria-live', 'polite');

    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'sdm-pager-btn sdm-next-btn';
    nextBtn.textContent = 'Next →';
    nextBtn.setAttribute('aria-label', 'Next page');

    prevBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var cur = readSdmTopicIndex(container);
      setSdmPage(container, cur - 1, { source: 'pager' });
    });
    nextBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var cur = readSdmTopicIndex(container);
      setSdmPage(container, cur + 1, { source: 'pager' });
    });

    pager.appendChild(prevBtn);
    pager.appendChild(info);
    pager.appendChild(nextBtn);

    var firstPage = pages[0];
    if (firstPage && firstPage.parentNode && typeof firstPage.parentNode.insertBefore === 'function') {
      firstPage.parentNode.insertBefore(pager, firstPage);
    } else if (typeof container.appendChild === 'function') {
      container.appendChild(pager);
    }
    setSdmPage(container, 0, { silentEvent: true });
    return true;
  }

  function mountSdmQaItem(qaItem) {
    if (!qaItem || qaItem.nodeType !== 1) return false;
    var ans = qaItem.querySelector ? qaItem.querySelector('.sdm-a') : null;
    if (!ans) return false;

    var isRevealed = !!(qaItem.classList && qaItem.classList.contains('sdm-revealed'));
    if (qaItem.getAttribute('data-sdm-qa-mounted') !== '1') {
      qaItem.setAttribute('data-sdm-qa-mounted', '1');
      if (!isRevealed) {
        if (ans.classList) ans.classList.add('sdm-a-hidden');
        if (typeof ans.setAttribute === 'function') {
          ans.setAttribute('hidden', '');
          ans.setAttribute('aria-hidden', 'true');
        }
        ans.hidden = true;
      } else {
        if (ans.classList) ans.classList.remove('sdm-a-hidden');
        if (typeof ans.removeAttribute === 'function') ans.removeAttribute('hidden');
        if (typeof ans.setAttribute === 'function') ans.setAttribute('aria-hidden', 'false');
        ans.hidden = false;
      }
    }

    var btn = qaItem.querySelector ? (qaItem.querySelector('[data-sdm-reveal]') || qaItem.querySelector('.sdm-reveal-btn')) : null;
    var created = false;
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sdm-reveal-btn notranslate';
      btn.setAttribute('translate', 'no');
      btn.setAttribute('data-sdm-reveal', '');
      if (ans.parentNode && typeof ans.parentNode.insertBefore === 'function') {
        ans.parentNode.insertBefore(btn, ans);
      } else if (typeof qaItem.appendChild === 'function') {
        qaItem.appendChild(btn);
      }
      created = true;
    }

    if (!btn.textContent || !String(btn.textContent).trim()) {
      btn.textContent = isRevealed ? 'Hide Answer' : 'Show Answer';
    }
    btn.setAttribute('aria-expanded', isRevealed ? 'true' : 'false');

    // Only bind directly if it lacks [data-sdm-reveal] (delegated capture listener handles [data-sdm-reveal])
    if (!btn.hasAttribute || !btn.hasAttribute('data-sdm-reveal')) {
      if (btn.getAttribute('data-sdm-btn-bound') !== '1') {
        btn.setAttribute('data-sdm-btn-bound', '1');
        btn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          toggleSdmReveal(btn, qaItem);
        });
      }
    }
    return created;
  }

  function mountSdmControls(container) {
    if (!container || container.nodeType !== 1 || !container.querySelectorAll) return false;
    var pagerMounted = mountSdmPager(container);
    var owner = getSdmMountOwner(container) || container;
    var activePage = getActiveSdmPage(container);
    if (activePage && activePage.getAttribute && activePage.getAttribute('data-sdm-lazy-page') === '1') {
      return pagerMounted;
    }
    var qaScope = activePage || container;
    var qaItems = qaScope.querySelectorAll('.sdm-qa-item');
    var qaMountedCount = 0;
    for (var i = 0; i < qaItems.length; i++) {
      if (qaItems[i].closest && qaItems[i].closest(MOUNT_SELECTOR) !== owner) continue;
      if (isInsideInactiveSdmPage(qaItems[i])) continue;
      if (mountSdmQaItem(qaItems[i])) qaMountedCount++;
    }
    return pagerMounted || qaMountedCount > 0;
  }

  function getCleanBlockText(el) {
    if (!el || isInsideSdmAnswer(el)) return '';
    if (typeof el.cloneNode === 'function') {
      var clone = el.cloneNode(true);
      // Skip explanation panels that are closed (display:none).
      // A detached clone has no layout, so check visibility on the
      // original element and remove the matching nodes from the clone.
      // Open panels stay and are read along with the point.
      if (el.querySelectorAll && clone.querySelectorAll) {
        var origPanels = el.querySelectorAll('.journey-panel');
        var clonePanels = clone.querySelectorAll('.journey-panel');
        for (var pi = 0; pi < origPanels.length && pi < clonePanels.length; pi++) {
          var panelStyle = null;
          try { panelStyle = window.getComputedStyle(origPanels[pi]); } catch (e) {}
          if (!panelStyle || panelStyle.display === 'none' || panelStyle.visibility === 'hidden') {
            clonePanels[pi].remove();
          }
        }
      }
      if (clone.querySelectorAll) {
        clone.querySelectorAll('.cs-tts-mount-bar, .cs-tts-para-btn, .sdm-a, .sdm-a-hidden, [hidden], [data-sdm-answer-hidden="1"], .sdm-reveal-btn, .sdm-countdown, .sdm-pager, button, script, style').forEach(function (node) {
          node.remove();
        });
      }
      return (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
    }
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function extractBlocks(container, opts) {
    var options = opts || {};
    var queryRoot = container;
    if (options.pageEl) {
      queryRoot = options.pageEl;
    } else if (!options.allPages && getSdmPages(container).length) {
      var activePage = getActiveSdmPage(container);
      if (activePage) queryRoot = activePage;
    }
    if (!queryRoot || !queryRoot.querySelectorAll) return [];
    var owner = getSdmMountOwner(container) || container;
    var raw = Array.prototype.slice.call(queryRoot.querySelectorAll(BLOCK_SELECTOR));
    var blocks = raw.filter(function (el) {
      if (el.closest && (el.closest('.cs-tts-mount-bar') || el.closest('#floatingTtsBar'))) return false;
      if (isInsideSdmAnswer(el) || isInsideSdmChrome(el)) return false;
      if (owner && el.closest && el.closest(MOUNT_SELECTOR) && el.closest(MOUNT_SELECTOR) !== owner) return false;
      // If inside an .sdm-q card, read the .sdm-q container itself rather than its inner children
      var ownerQ = el.closest ? el.closest('.sdm-q') : null;
      if (ownerQ && ownerQ !== el) return false;
      // Avoid double-reading wrapper blocks whose child blocks are also matched (except .sdm-q itself)
      var isSelfSdmQ = el.matches && el.matches('.sdm-q');
      if (!isSelfSdmQ && el.querySelector && el.querySelector(BLOCK_SELECTOR)) {
        return false;
      }
      return getCleanBlockText(el).length > 0;
    });
    if (!blocks.length && !(queryRoot.querySelector && queryRoot.querySelector('.sdm-qa-item')) && getCleanBlockText(queryRoot).length > 0) {
      blocks = [queryRoot];
    }
    return blocks;
  }

  function resolveBlockIndex(container, targetEl, opts) {
    if (!container || !targetEl) return -1;
    var blockOpts = opts || {};
    if (!blockOpts.pageEl && !blockOpts.allPages) {
      var targetPage = closestSafe(targetEl, '.sdm-page');
      if (targetPage) blockOpts = { pageEl: targetPage };
    }
    var blocks = extractBlocks(container, blockOpts);
    if (targetEl === container) return blocks.length ? 0 : -1;
    for (var k = 0; k < blocks.length; k++) {
      if (blocks[k] === targetEl || (targetEl.contains && targetEl.contains(blocks[k]))) {
        return k;
      }
    }
    if (targetEl.matches && targetEl.matches(BLOCK_SELECTOR)) {
      return blocks.indexOf(targetEl);
    }
    if (targetEl.querySelector) {
      var inner = targetEl.querySelector(BLOCK_SELECTOR);
      if (inner) return blocks.indexOf(inner);
    }
    return -1;
  }

  function getParagraphIndex(container, block) {
    return resolveBlockIndex(container, block);
  }

  function getBlockAtIndex(container, index, opts) {
    if (!container || typeof index !== 'number' || index < 0) return null;
    var blocks = extractBlocks(container, opts);
    return (index < blocks.length) ? blocks[index] : null;
  }

  function findBlockByText(container, text, opts) {
    if (!container || !text) return -1;
    var needle = String(text).replace(/\s+/g, ' ').trim().toLowerCase();
    if (!needle) return -1;
    var sample = needle.slice(0, 60);
    var blocks = extractBlocks(container, opts);
    for (var i = 0; i < blocks.length; i++) {
      var hay = getCleanBlockText(blocks[i]).toLowerCase();
      if (hay && (hay === needle || hay.indexOf(sample) === 0 || hay.indexOf(sample) !== -1 || needle.indexOf(hay.slice(0, 60)) === 0)) {
        return i;
      }
    }
    return -1;
  }

  function highlightBlock(container, blockOrIndex) {
    if (!container) return null;
    var targetEl = null;
    var targetIdx = -1;
    if (typeof blockOrIndex === 'number') {
      var blocks = extractBlocks(container);
      targetIdx = blockOrIndex;
      targetEl = (blockOrIndex >= 0 && blockOrIndex < blocks.length) ? blocks[blockOrIndex] : null;
    } else if (blockOrIndex && blockOrIndex.nodeType === 1) {
      var blockPage = closestSafe(blockOrIndex, '.sdm-page');
      var scopedBlocks = extractBlocks(container, blockPage ? { pageEl: blockPage } : undefined);
      targetIdx = resolveBlockIndex(container, blockOrIndex, blockPage ? { pageEl: blockPage } : undefined);
      targetEl = (targetIdx >= 0 && targetIdx < scopedBlocks.length) ? scopedBlocks[targetIdx] : blockOrIndex;
    }
    if (!targetEl) return null;

    ensureSdmPageVisibleForElement(container, targetEl);
    container.classList.add('cs-tts-active-box');
    container.classList.add('tts-reading-now');
    container.querySelectorAll('.tts-hl').forEach(function (n) {
      n.classList.remove('tts-hl');
    });
    targetEl.classList.add('tts-hl');
    activeContainer = container;
    activeBlock = targetEl;
    activeParagraphIndex = targetIdx >= 0 ? targetIdx : 0;
    activeParagraphText = getCleanBlockText(targetEl);
    try {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {}
    return targetEl;
  }

  function playFromContainer(container, startEl) {
    if (!container) return;
    activeContainer = container;
    lastContainer = container;
    activeIframeDomId = null;
    activeIframeWindow = null;

    var sdmPages = getSdmPages(container);
    var targetPage = null;
    if (sdmPages.length) {
      if (startEl && startEl !== container) {
        targetPage = closestSafe(startEl, '.sdm-page');
      }
      if (!targetPage) {
        targetPage = getActiveSdmPage(container) || sdmPages[0];
      }
      if (targetPage) {
        var targetPagePos = sdmPages.indexOf(targetPage);
        var targetTopicIdx = getSdmTopicIndexForPage(sdmPages, targetPagePos);
        if (targetPagePos >= 0 && readSdmTopicIndex(container) !== targetTopicIdx) {
          setSdmPage(container, targetTopicIdx, { silentEvent: true, skipRemount: true });
        }
      }
    }

    var blocks = extractBlocks(container, targetPage ? { pageEl: targetPage } : undefined);

    var startIdx = 0;
    if (startEl && startEl !== container) {
      var foundIdx = blocks.indexOf(startEl);
      if (foundIdx < 0) {
        for (var bk = 0; bk < blocks.length; bk++) {
          if (startEl.contains && startEl.contains(blocks[bk])) {
            foundIdx = bk;
            break;
          }
        }
      }
      if (foundIdx >= 0) startIdx = foundIdx;
    }
    activeBlock = blocks[startIdx] || null;
    activeParagraphIndex = blocks.length ? startIdx : -1;
    activeParagraphText = activeBlock ? getCleanBlockText(activeBlock) : '';

    var chunks = [];
    for (var i = startIdx; i < blocks.length; i++) {
      var block = blocks[i];
      if (isInsideSdmAnswer(block)) continue;
      var text = getCleanBlockText(block);
      if (!text) continue;

      var isSdmQ = isSdmQuestionEl(block) || !!(block.closest && block.closest('.sdm-qa-item') && !isInsideSdmAnswer(block));
      var micro = splitIntoMicroChunks(text, getChunkLimitForLang(selectedLang, text));
      micro.forEach(function (mc) {
        chunks.push({
          text: mc,
          el: block,
          box: container,
          paragraphIndex: i,
          paragraphText: text,
          isSdmQuestion: isSdmQ
        });
      });
    }

    if (chunks.length) {
      container.classList.add('cs-tts-active-box');
      playTextQueue(chunks, 0);
    }
  }

  function mountParagraphButton(block, container) {
    if (!block || block.nodeType !== 1) return false;
    if (!block.matches || !block.matches(PARA_SELECTOR)) return false;
    if (block.getAttribute('data-tts-mounted') === '1') return false;
    if (block.closest && (block.closest('.cs-tts-mount-bar') || block.closest('#floatingTtsBar'))) return false;
    if (isInsideSdmAnswer(block) || isInsideSdmChrome(block) || isInsideInactiveSdmPage(block)) return false;
    var ownerQ = block.closest ? block.closest('.sdm-q') : null;
    if (ownerQ && ownerQ !== block) return false;
    var owner = container || (block.closest ? block.closest(MOUNT_SELECTOR) : null);
    if (!owner) return false;
    if (block.closest && block.closest(MOUNT_SELECTOR) !== owner) return false;
    if (findDirectParaButton(block)) {
      block.setAttribute('data-tts-mounted', '1');
      return false;
    }
    if (!getCleanBlockText(block)) return false;

    block.setAttribute('data-tts-mounted', '1');

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cs-tts-para-btn notranslate';
    btn.setAttribute('translate', 'no');
    btn.textContent = '🔊';
    btn.title = 'Listen from here';
    btn.setAttribute('aria-label', 'Listen from this paragraph');
    btn.setAttribute('aria-pressed', 'false');

    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var targetBox = owner || (block.closest ? block.closest(MOUNT_SELECTOR) : null);
      if (!targetBox) return;
      var sameBlockPlaying = isPlayingQueue && activeContainer === targetBox &&
        (activeBlock === block || (block.contains && activeBlock && block.contains(activeBlock)));
      if (sameBlockPlaying) {
        stopAllSpeech();
      } else {
        playFromContainer(targetBox, block);
      }
    });

    if (block.tagName === 'LI' && block.children && block.insertBefore) {
      var nestedList = null;
      for (var c = 0; c < block.children.length; c++) {
        var tag = block.children[c].tagName;
        if (tag === 'UL' || tag === 'OL') {
          nestedList = block.children[c];
          break;
        }
      }
      if (nestedList) {
        block.insertBefore(btn, nestedList);
        return true;
      }
    }

    block.appendChild(btn);
    return true;
  }

  function mountParagraphButtons(container, scopeEl) {
    var queryRoot = (scopeEl && scopeEl.querySelectorAll) ? scopeEl : container;
    if (!container || !queryRoot || !queryRoot.querySelectorAll) return 0;
    var count = 0;
    var blocks = queryRoot.querySelectorAll(PARA_SELECTOR);
    for (var i = 0; i < blocks.length; i++) {
      if (mountParagraphButton(blocks[i], container)) count++;
    }
    return count;
  }

  function mountContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    var isSelfBook = !!(el.matches && el.matches('.sdm-book'));
    var isMountTarget = !!(el.matches && el.matches(MOUNT_SELECTOR));
    if (!isMountTarget && !isSelfBook) return false;

    if (!isSelfBook) {
      mergeDuplicateSdmBooks(el);
    }

    var mountedHeader = false;
    if (isMountTarget && el.getAttribute('data-tts-mounted') !== '1') {
      el.setAttribute('data-tts-mounted', '1');

      var bar = document.createElement('div');
      bar.className = 'cs-tts-mount-bar notranslate';
      bar.setAttribute('translate', 'no');

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cs-tts-trigger-btn';
      btn.textContent = '🔊 Listen';
      btn.setAttribute('aria-label', 'Listen to this theory section');
      btn.setAttribute('aria-pressed', 'false');

      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (isPlayingQueue && activeContainer === el) {
          stopAllSpeech();
        } else {
          playFromContainer(el, el);
        }
      });

      bar.appendChild(btn);
      el.insertBefore(bar, el.firstChild);
      mountedHeader = true;
    }

    var sdmScope = isSelfBook ? el : (getSdmBookEl(el) || el);
    var mountedSdm = mountSdmControls(sdmScope);
    var owner = isMountTarget ? el : (getSdmMountOwner(el) || el);
    var activePage = getActiveSdmPage(sdmScope);
    var mountedParas = 0;
    if (activePage) {
      if (!(activePage.getAttribute && activePage.getAttribute('data-sdm-lazy-page') === '1')) {
        mountedParas = mountParagraphButtons(owner, activePage);
      }
    } else {
      mountedParas = mountParagraphButtons(owner, sdmScope);
    }
    return mountedHeader || mountedSdm || mountedParas > 0;
  }

  function mountAll(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var mountedCount = 0;

    if (root && root.nodeType === 1 && isInsideInactiveSdmPage(root)) {
      return 0;
    }

    if (root && root.nodeType === 1 && root.matches && root.matches(MOUNT_SELECTOR)) {
      if (mountContainer(root)) mountedCount++;
    }

    var targets = scope.querySelectorAll(MOUNT_SELECTOR);
    for (var i = 0; i < targets.length; i++) {
      if (mountContainer(targets[i])) mountedCount++;
    }

    // Also handle lazy-loaded paragraphs / Split Dual-Mode cards injected inside an already-mounted theory container
    if (root && root.nodeType === 1 && root.closest) {
      var owner = root.closest(MOUNT_SELECTOR);
      if (owner) {
        if (isInsideInactiveSdmPage(root)) return mountedCount;
        var hasSdmStructure = !!(
          (root.matches && root.matches('.sdm-book, .sdm-page, .sdm-qa-item')) ||
          (scope.querySelector && scope.querySelector('.sdm-book, .sdm-page, .sdm-qa-item'))
        );
        if (hasSdmStructure) {
          var sdmHost = getSdmBookEl(owner) || owner;
          if (mountSdmControls(sdmHost)) mountedCount++;
        }
        var activeSubPage = (scope.querySelectorAll && scope.querySelectorAll('.sdm-page').length)
          ? getActiveSdmPage(scope)
          : null;
        if (activeSubPage && activeSubPage.getAttribute && activeSubPage.getAttribute('data-sdm-lazy-page') === '1') {
          return mountedCount;
        }
        var paraScanRoot = activeSubPage || scope;
        if (root.matches && root.matches(PARA_SELECTOR) && !isInsideInactiveSdmPage(root)) {
          if (mountParagraphButton(root, owner)) mountedCount++;
        }
        var nestedParas = paraScanRoot.querySelectorAll(PARA_SELECTOR);
        for (var j = 0; j < nestedParas.length; j++) {
          if (mountParagraphButton(nestedParas[j], owner)) mountedCount++;
        }
      }
    }

    return mountedCount;
  }

  var observer = null;
  function startObserver() {
    if (observer || !document.body || typeof window.MutationObserver === 'undefined') return;

    observer = new window.MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var node = added[j];
          if (!node || node.nodeType !== 1) continue;
          if (node.id === 'floatingTtsBar') continue;
          if (node.classList && (
            node.classList.contains('cs-tts-mount-bar') ||
            node.classList.contains('cs-tts-para-btn') ||
            node.classList.contains('sdm-pager') ||
            node.classList.contains('sdm-reveal-btn') ||
            node.classList.contains('sdm-countdown')
          )) {
            continue;
          }
          if (node.getAttribute && node.getAttribute('data-sdm-lazy-page') === '1') continue;
          if (isInsideInactiveSdmPage(node)) continue;
          mountAll(node);
        }
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  // Global capture-phase delegated click handler for innerHTML-injected SDM controls
  // ([data-sdm-topic-btn], [data-sdm-nav], [data-sdm-reveal]) where inline <script> does not execute
  function resolveSdmHostFromTarget(node) {
    var el = normalizeClickTarget(node);
    if (!el) return null;
    return closestSafe(el, MOUNT_SELECTOR) || closestSafe(el, '.sdm-book') || (document.querySelector ? document.querySelector('.sdm-book') : null);
  }

  function resolveSdmNavTarget(navBtn, curIdx, totalPages) {
    var raw = String((navBtn && navBtn.getAttribute && navBtn.getAttribute('data-sdm-nav')) || '').toLowerCase().trim();
    var delta = 0;
    var nextIdx = curIdx;
    if (raw === 'prev' || raw === 'previous' || raw === '-1') {
      delta = -1;
      nextIdx = curIdx + delta;
    } else if (raw === 'next' || raw === '+1' || raw === '1') {
      delta = 1;
      nextIdx = curIdx + delta;
    } else if (raw === 'first') {
      nextIdx = 0;
      delta = nextIdx - curIdx;
    } else if (raw === 'last') {
      nextIdx = totalPages - 1;
      delta = nextIdx - curIdx;
    } else if (/^[+-]\d+$/.test(raw)) {
      delta = parseInt(raw, 10);
      nextIdx = curIdx + delta;
    } else if (/^\d+$/.test(raw)) {
      nextIdx = parseInt(raw, 10);
      delta = nextIdx - curIdx;
    } else {
      var label = String((navBtn && navBtn.textContent) || '').trim();
      if (/prev|back|←|‹|«/i.test(label)) {
        delta = -1;
        nextIdx = curIdx + delta;
      } else if (/next|forward|→|›|»/i.test(label)) {
        delta = 1;
        nextIdx = curIdx + delta;
      }
    }
    var clamped = Math.max(0, Math.min(totalPages - 1, nextIdx));
    return { dir: raw, curIdx: curIdx, delta: delta, nextIdx: clamped };
  }

  function handleSdmTopicSwitch(container, nextIdx, source) {
    if (!container) return;
    var book = getSdmBookEl(container) || container;
    var pages = getSdmPages(book);
    if (!pages.length) return;
    var clamped = Math.max(0, Math.min(pages.length - 1, parseInt(nextIdx, 10) || 0));
    stopAllSpeech(true);
    setSdmPage(book, clamped, { source: source || 'topic-btn' });
    var activePage = pages[clamped];
    if (activePage && typeof activePage.scrollIntoView === 'function') {
      try { activePage.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
    }
    try {
      if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new window.CustomEvent('cs-sdm-topic-select', {
          detail: {
            container: getSdmMountOwner(book) || book,
            sdmBook: book,
            topicIdx: clamped,
            pageIndex: clamped,
            totalPages: pages.length,
            chapterId: (container.getAttribute && container.getAttribute('data-chapter-id')) || activeChapterId || '',
            lang: selectedLang,
            rate: selectedRate,
            source: source || 'topic-btn'
          }
        }));
      }
    } catch (e) {}
  }

  function handleSdmDelegatedClick(e) {
    if (!e || e.__csSdmHandled) return;
    var target = normalizeClickTarget(e.target);
    if (!target) return;

    var revealBtn = closestSafe(target, '[data-sdm-reveal]');
    if (revealBtn) {
      e.__csSdmHandled = true;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      toggleSdmReveal(revealBtn);
      return;
    }

    var topicBtn = closestSafe(target, SDM_PILL_SELECTOR);
    if (topicBtn) {
      e.__csSdmHandled = true;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      var book = closestSafe(topicBtn, '.sdm-book');
      if (!book) {
        var host = resolveSdmHostFromTarget(topicBtn);
        book = host ? (getSdmBookEl(host) || host) : null;
      }
      if (!book) return;
      var allTopicBtns = Array.prototype.slice.call(book.querySelectorAll(SDM_PILL_SELECTOR));
      var idx = allTopicBtns.indexOf(topicBtn);
      if (idx < 0) idx = parseSdmIndexAttr(topicBtn, ['data-sdm-topic-btn', 'data-topic-idx', 'data-page-idx'], 0);
      handleSdmTopicSwitch(book, idx, 'topic-btn');
      return;
    }

    var navBtn = closestSafe(target, '[data-sdm-nav]');
    if (navBtn) {
      e.__csSdmHandled = true;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      var navBook = closestSafe(navBtn, '.sdm-book');
      if (!navBook) {
        var navHost = resolveSdmHostFromTarget(navBtn);
        navBook = navHost ? (getSdmBookEl(navHost) || navHost) : null;
      }
      if (!navBook) return;
      var pages = getSdmPages(navBook);
      if (!pages.length) return;
      var curIdx = readSdmTopicIndex(navBook);
      var navPlan = resolveSdmNavTarget(navBtn, curIdx, pages.length);
      if (typeof console !== 'undefined' && typeof console.debug === 'function') {
        console.debug('[SDM Nav]', { dir: navPlan.dir, curIdx: navPlan.curIdx, delta: navPlan.delta, nextIdx: navPlan.nextIdx, pagesLen: pages.length, source: 'cs-tts' });
      }
      handleSdmTopicSwitch(navBook, navPlan.nextIdx, 'nav');
    }
  }

  document.addEventListener('click', handleSdmDelegatedClick, true);

  // Click-to-read inside currently active theory container (never read .sdm-a!)
  document.addEventListener('click', function (e) {
    if (!activeContainer || !isPlayingQueue || (e && e.__csSdmHandled)) return;
    var target = normalizeClickTarget(e && e.target);
    if (!target) return;
    if (
      closestSafe(target, '#floatingTtsBar') ||
      closestSafe(target, '.cs-tts-mount-bar') ||
      closestSafe(target, '.cs-tts-para-btn') ||
      closestSafe(target, '.sdm-pager') ||
      closestSafe(target, '.sdm-reveal-btn') ||
      closestSafe(target, '.sdm-countdown') ||
      closestSafe(target, '.sdm-a') ||
      closestSafe(target, '[data-sdm-topic-btn]') ||
      closestSafe(target, '.sdm-topic-pill') ||
      closestSafe(target, '[data-sdm-nav]') ||
      closestSafe(target, '[data-sdm-reveal]') ||
      closestSafe(target, 'button, a, input, select, textarea')
    ) {
      return;
    }
    if (!activeContainer.contains(target)) return;
    var targetBlock = closestSafe(target, BLOCK_SELECTOR);
    if (targetBlock && !isInsideSdmAnswer(targetBlock)) {
      playFromContainer(activeContainer, targetBlock);
    }
  });

  window.addEventListener('message', handleParentMessage);

  function bindVoicesChanged() {
    if (!synth || voicesChangedBound) return;
    voicesChangedBound = true;
    var onChanged = function () {
      loadVoices(true);
    };
    var attached = false;
    if (typeof synth.addEventListener === 'function') {
      try {
        synth.addEventListener('voiceschanged', onChanged);
        attached = true;
      } catch (e) {}
    }
    if (!attached && 'onvoiceschanged' in synth) {
      var prev = synth.onvoiceschanged;
      synth.onvoiceschanged = function () {
        if (typeof prev === 'function') prev.apply(this, arguments);
        onChanged();
      };
    }
  }

  function scheduleVoiceRetries() {
    if (!synth || availableVoices.length > 0) return;
    voiceRetryTimers.forEach(function (t) { window.clearTimeout(t); });
    voiceRetryTimers = [];
    [250, 900, 2200].forEach(function (delay, idx, arr) {
      var tid = window.setTimeout(function () {
        if (availableVoices.length > 0) return;
        loadVoices(idx === arr.length - 1);
      }, delay);
      voiceRetryTimers.push(tid);
    });
  }

  function init() {
    loadVoices(false);
    bindVoicesChanged();
    scheduleVoiceRetries();
    ensureFloatingBar();
    mountAll(document);
    startObserver();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  function setLanguage(lang) {
    if (!lang) return;
    selectedVoiceURI = '';
    selectedLang = String(lang);
    writeStorage(STORAGE_VOICE_KEY, '');
    writeStorage(STORAGE_LANG_KEY, selectedLang);
    var voiceSelect = document.getElementById('csTtsVoiceSelect');
    if (voiceSelect) {
      populateVoiceSelect();
    }
    // Refresh warning text without aggressively popping up bar during initial load
    syncMissingVoiceWarning(false);
  }

  function setRate(rate) {
    var nextRate = parseFloat(rate);
    if (isNaN(nextRate) || nextRate < 0.5 || nextRate > 2.5) return;
    selectedRate = nextRate;
    writeStorage(STORAGE_RATE_KEY, selectedRate);
    var speedSelect = document.getElementById('csTtsSpeedSelect');
    if (speedSelect) {
      var matched = false;
      for (var i = 0; i < speedSelect.options.length; i++) {
        if (Math.abs(parseFloat(speedSelect.options[i].value) - selectedRate) < 0.01) {
          speedSelect.selectedIndex = i;
          matched = true;
          break;
        }
      }
      if (!matched) {
        var opt = document.createElement('option');
        opt.value = String(selectedRate);
        opt.textContent = selectedRate + 'x';
        speedSelect.appendChild(opt);
        speedSelect.value = String(selectedRate);
      }
    }
  }

  function setQuestionDelay(seconds) {
    var sec = parseInt(seconds, 10);
    if (SDM_DELAY_OPTIONS.indexOf(sec) === -1) return selectedDelaySec;
    selectedDelaySec = sec;
    writeStorage(STORAGE_DELAY_KEY, String(sec));
    var delaySelect = document.getElementById('csTtsDelaySelect');
    if (delaySelect && String(delaySelect.value) !== String(sec)) {
      delaySelect.value = String(sec);
    }
    return selectedDelaySec;
  }

  function getState() {
    var voiceStatus = getVoiceStatus(selectedLang);
    return {
      lang: selectedLang,
      rate: selectedRate,
      questionDelaySec: selectedDelaySec,
      isCountingDown: isCountingDown,
      countdownRemaining: countdownRemaining,
      voiceURI: selectedVoiceURI,
      hasVoice: voiceStatus.hasVoice,
      voiceStatus: voiceStatus,
      missingVoiceMessage: missingVoiceMessage,
      isPlaying: isPlayingQueue,
      isPaused: isPausedQueue,
      activeContainer: activeContainer,
      activeBlock: activeBlock,
      paragraphIndex: activeParagraphIndex,
      paragraphText: activeParagraphText,
      chapterId: activeChapterId,
      iframeDomId: activeIframeDomId
    };
  }

  function playContainer(container, opts) {
    if (opts && opts.lang) setLanguage(opts.lang);
    if (opts && opts.rate !== undefined) setRate(opts.rate);
    if (opts && opts.questionDelaySec !== undefined) setQuestionDelay(opts.questionDelaySec);
    if (container) {
      if (opts && typeof opts.topicIdx === 'number' && !isNaN(opts.topicIdx) && opts.topicIdx >= 0 && getSdmPages(container).length) {
        setSdmPage(container, opts.topicIdx, { silentEvent: true, skipRemount: true });
      }
      var activePage = getSdmPages(container).length ? getActiveSdmPage(container) : null;
      var blockOpts = activePage ? { pageEl: activePage } : undefined;
      var startEl = (opts && opts.startEl) ? opts.startEl : null;
      if (!startEl && opts) {
        if (typeof opts.paragraphIndex === 'number' && opts.paragraphIndex >= 0) {
          startEl = getBlockAtIndex(container, opts.paragraphIndex, blockOpts);
        }
        if (!startEl && opts.paragraphText) {
          var matchedIdx = findBlockByText(container, opts.paragraphText, blockOpts);
          if (matchedIdx >= 0) startEl = getBlockAtIndex(container, matchedIdx, blockOpts);
        }
      }
      playFromContainer(container, startEl || activePage || container);
    }
  }

  // ---------------------------------------------------------
  // 8. PUBLIC API EXPORTS
  // ---------------------------------------------------------
  var api = {
    loadVoices: loadVoices,
    hasVoiceForLang: hasVoiceForLang,
    hasTeluguVoice: hasTeluguVoice,
    waitForTeluguVoice: waitForTeluguVoice,
    getVoiceStatus: getVoiceStatus,
    getEdgeLaunchUrl: getEdgeLaunchUrl,
    showTeluguMissingVoiceBanner: showTeluguMissingVoiceBanner,
    getBestVoice: getBestVoice,
    splitIntoMicroChunks: splitIntoMicroChunks,
    normalizeForTTS: normalizeForTTS,
    normalizeTeluguForTTS: normalizeTeluguForTTS,
    requestWakeLock: requestWakeLock,
    releaseWakeLock: releaseWakeLock,
    playTextQueue: playTextQueue,
    speakNextChunk: speakNextChunk,
    pauseSpeech: pauseSpeech,
    resumeSpeech: resumeSpeech,
    pauseResumeSpeech: pauseResumeSpeech,
    stopAllSpeech: stopAllSpeech,
    setLanguage: setLanguage,
    setRate: setRate,
    setQuestionDelay: setQuestionDelay,
    setSdmPage: setSdmPage,
    getActiveSdmPage: getActiveSdmPage,
    remountSdmSection: remountSdmSection,
    mergeDuplicateSdmBooks: mergeDuplicateSdmBooks,
    dedupeSdmBookTopics: dedupeSdmBookTopics,
    mountSdmControls: mountSdmControls,
    getState: getState,
    extractBlocks: extractBlocks,
    getParagraphIndex: getParagraphIndex,
    getBlockAtIndex: getBlockAtIndex,
    findBlockByText: findBlockByText,
    highlightBlock: highlightBlock,
    playContainer: playContainer,
    playFromContainer: playFromContainer,
    mountContainer: mountContainer,
    mountParagraphButton: mountParagraphButton,
    mountParagraphButtons: mountParagraphButtons,
    mountAll: mountAll,
    setActiveIframe: setActiveIframe,
    sendMessageToIframe: sendMessageToIframe
  };

  window.CSTTS = api;

  // Expose required core function names globally without clobbering existing page functions
  Object.keys(api).forEach(function (name) {
    if (typeof window[name] !== 'function') {
      window[name] = api[name];
    }
  });
})(window, document);
