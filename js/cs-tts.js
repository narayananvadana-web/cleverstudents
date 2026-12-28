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
  var BLOCK_SELECTOR = 'h1, h2, h3, h4, p, li, blockquote, .concept-rule, .deep-explanation, .execution-tag';
  var PARA_SELECTOR = 'p, li, h1, h2, h3, h4, .concept-rule, .deep-explanation';
  var STORAGE_LANG_KEY = 'cs_tts_lang';
  var STORAGE_VOICE_KEY = 'cs_tts_voice';
  var STORAGE_RATE_KEY = 'cs_tts_rate';

  var DEFAULT_RATES = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0];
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

  window._activeUtterance = window._activeUtterance || null;

  var availableVoices = [];
  var ttsQueue = [];
  var currentChunkIdx = 0;
  var isPlayingQueue = false;
  var isPausedQueue = false;
  var wakeLock = null;
  var sessionToken = 0;

  var activeContainer = null;
  var activeBlock = null;
  var lastContainer = null;
  var activeIframeDomId = null;
  var activeIframeWindow = null;
  var ownsFloatingBar = false;
  var selectedLang = readStorage(STORAGE_LANG_KEY) || 'en-IN';
  var selectedVoiceURI = readStorage(STORAGE_VOICE_KEY) || '';
  var selectedRate = parseFloat(readStorage(STORAGE_RATE_KEY)) || 1.0;
  if (isNaN(selectedRate) || selectedRate < 0.5 || selectedRate > 2.5) {
    selectedRate = 1.0;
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

  // ---------------------------------------------------------
  // 1. VOICE LOADING & SELECTION (en, te, hi, ta, ml, kn + fallbacks)
  // ---------------------------------------------------------
  function loadVoices() {
    if (!synth || typeof synth.getVoices !== 'function') {
      availableVoices = [];
      return availableVoices;
    }
    try {
      availableVoices = synth.getVoices() || [];
    } catch (e) {
      availableVoices = [];
    }
    populateVoiceSelect();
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
    }

    if (/natural|online|neural/i.test(vName)) score += 5;
    if (/google/i.test(vName)) score += 3;
    if (vLang.indexOf('-in') !== -1) score += 2;
    if (voice.default) score += 1;

    return score;
  }

  function getBestVoice(langCode) {
    if (!availableVoices.length && synth && typeof synth.getVoices === 'function') {
      availableVoices = synth.getVoices() || [];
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

    var rawLang = normalizeLocale(langCode || selectedLang || 'en-IN');
    var target = SUPPORTED_LANG_MAP[rawLang] || rawLang || 'en-in';
    var base = target.split('-')[0];

    // 1. Exact locale or base language match (supports en, te, hi, ta, ml, kn & regional tags)
    var matching = availableVoices.filter(function (v) {
      var vl = normalizeLocale(v.lang);
      return vl === target || vl.indexOf(base + '-') === 0 || vl === base;
    });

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
    var limit = (typeof maxLen === 'number' && maxLen > 20) ? maxLen : 120;
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];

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

    bar.innerHTML =
      '<span class="cs-tts-status" id="csTtsStatus">🎧 Listen Mode Ready</span>' +
      '<div class="cs-tts-controls">' +
        '<button type="button" class="cs-tts-btn cs-tts-play" id="csTtsPlayBtn" title="Play">▶ Play</button>' +
        '<button type="button" class="cs-tts-btn" id="csTtsPauseBtn" title="Pause or Resume" style="display:none;">⏸ Pause</button>' +
        '<button type="button" class="cs-tts-btn cs-tts-stop" id="csTtsStopBtn" title="Stop" style="display:none;">⏹ Stop</button>' +
        '<select class="cs-tts-select" id="csTtsSpeedSelect" aria-label="Speech speed" title="Speech speed">' +
          speedOptionsHtml +
        '</select>' +
        '<select class="cs-tts-select" id="csTtsVoiceSelect" aria-label="Language and voice" title="Language / Voice"></select>' +
        '<button type="button" class="cs-tts-btn cs-tts-close" id="csTtsCloseBtn" aria-label="Close TTS bar" title="Close">✕</button>' +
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
      el.textContent = opt.label;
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
    var voiceSelect = bar.querySelector('#csTtsVoiceSelect');
    var closeBtn = bar.querySelector('#csTtsCloseBtn');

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
        if (isPlayingQueue && !isPausedQueue) {
          speakNextChunk(currentChunkIdx, sessionToken);
        }
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        stopAllSpeech();
        bar.classList.remove('show');
      });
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

    if (forceShow || isPlayingQueue || activeContainer) {
      bar.classList.add('show');
    }

    if (!synth || !hasUtterance) {
      if (statusEl) statusEl.textContent = '⚠ TTS not supported';
      if (playBtn) playBtn.disabled = true;
      if (pauseBtn) pauseBtn.style.display = 'none';
      if (stopBtn) stopBtn.style.display = 'none';
      return;
    }

    if (isPlayingQueue) {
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
      if (statusEl) {
        statusEl.textContent = '🎧 Listen Mode Ready';
      }
    }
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

  function handleParentMessage(e) {
    if (!e || !e.data || typeof e.data !== 'object') return;
    // Avoid double-speaking if a page ships its own non-cs-tts #floatingTtsBar handler
    var existingBar = document.getElementById('floatingTtsBar');
    if (existingBar && existingBar.getAttribute('data-cs-tts') !== '1') return;

    var data = e.data;
    if (data.type === 'speakQueue') {
      activeContainer = null;
      activeIframeDomId = data.domId || null;
      activeIframeWindow = e.source || null;
      var safeQueue = [];
      (Array.isArray(data.queue) ? data.queue : []).forEach(function (item) {
        if (!item) return;
        var text = (typeof item === 'string') ? item : item.text;
        if (!text) return;
        var subParts = splitIntoMicroChunks(text, 120);
        subParts.forEach(function (sp) {
          safeQueue.push({
            text: sp,
            blockIndex: (typeof item === 'object') ? item.blockIndex : undefined
          });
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
        window.dispatchEvent(new window.CustomEvent('cs-tts-state', {
          detail: {
            action: action,
            lang: selectedLang,
            rate: selectedRate,
            container: activeContainer,
            block: activeBlock
          }
        }));
      }
    } catch (e) {}
  }

  function pauseSpeech() {
    if (!isPlayingQueue || isPausedQueue || !synth) return;
    isPausedQueue = true;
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

  function stopAllSpeech(silent) {
    var wasPlaying = isPlayingQueue;
    sessionToken++;
    isPlayingQueue = false;
    isPausedQueue = false;
    ttsQueue = [];
    currentChunkIdx = 0;
    activeBlock = null;
    window._activeUtterance = null;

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

    updateFloatingBarUI();
    if (!silent && wasPlaying) {
      emitStateEvent('stop');
    }
  }

  function playTextQueue(chunks, startIndex) {
    if (!synth || !hasUtterance) {
      updateFloatingBarUI('', true);
      return;
    }

    var savedIframeId = activeIframeDomId;
    var savedIframeWin = activeIframeWindow;
    var savedContainer = activeContainer;
    var savedBlock = activeBlock;

    stopAllSpeech(true);

    activeIframeDomId = savedIframeId;
    activeIframeWindow = savedIframeWin;
    activeContainer = savedContainer;
    activeBlock = savedBlock;

    var list = Array.isArray(chunks) ? chunks : [];
    var offset = (typeof startIndex === 'number' && startIndex > 0) ? startIndex : 0;
    ttsQueue = list.slice(offset);
    if (!ttsQueue.length) return;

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

  function speakNextChunk(idx, token) {
    if (token !== sessionToken || !isPlayingQueue || isPausedQueue) return;
    if (!synth || !hasUtterance) {
      stopAllSpeech();
      return;
    }
    if (idx >= ttsQueue.length) {
      stopAllSpeech();
      return;
    }

    currentChunkIdx = idx;
    var item = ttsQueue[idx];
    var text = (typeof item === 'string') ? item : (item && item.text ? item.text : '');
    if (!String(text).trim()) {
      speakNextChunk(idx + 1, token);
      return;
    }

    updateFloatingBarUI(text, true);

    if (item && item.el && item.box) {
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
      sendMessageToIframe(activeIframeDomId, { action: 'highlightBlock', index: item.blockIndex });
    }

    // Cancel any leftover queued utterance to avoid overlap on rate/voice switch
    try {
      if (synth.speaking || synth.pending) {
        synth.cancel();
      }
    } catch (e) {}

    var utterance = new window.SpeechSynthesisUtterance(text);
    window._activeUtterance = utterance;

    var preferredLang = (item && item.lang) ? item.lang : selectedLang;
    var bestVoice = getBestVoice(preferredLang);
    if (bestVoice) {
      utterance.voice = bestVoice;
      utterance.lang = bestVoice.lang;
    } else if (preferredLang) {
      utterance.lang = preferredLang;
    }

    utterance.rate = selectedRate;
    utterance.pitch = 1.0;

    utterance.onend = function () {
      if (token === sessionToken && isPlayingQueue && !isPausedQueue) {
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
  function getCleanBlockText(el) {
    if (!el) return '';
    if (typeof el.cloneNode === 'function') {
      var clone = el.cloneNode(true);
      if (clone.querySelectorAll) {
        clone.querySelectorAll('.cs-tts-mount-bar, .cs-tts-para-btn, button, script, style').forEach(function (node) {
          node.remove();
        });
      }
      return (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
    }
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function extractBlocks(container) {
    var raw = Array.prototype.slice.call(container.querySelectorAll(BLOCK_SELECTOR));
    var blocks = raw.filter(function (el) {
      if (el.closest && (el.closest('.cs-tts-mount-bar') || el.closest('#floatingTtsBar'))) return false;
      if (el.closest && el.closest(MOUNT_SELECTOR) !== container) return false;
      // Avoid double-reading wrapper blocks whose child blocks are also matched
      if (el.querySelector && el.querySelector(BLOCK_SELECTOR)) {
        return false;
      }
      return getCleanBlockText(el).length > 0;
    });
    if (!blocks.length && getCleanBlockText(container).length > 0) {
      blocks = [container];
    }
    return blocks;
  }

  function playFromContainer(container, startEl) {
    if (!container) return;
    activeContainer = container;
    lastContainer = container;
    activeIframeDomId = null;
    activeIframeWindow = null;

    var blocks = extractBlocks(container);
    var firstBlock = null;
    if (startEl && startEl !== container) {
      for (var k = 0; k < blocks.length; k++) {
        if (blocks[k] === startEl || (startEl.contains && startEl.contains(blocks[k]))) {
          firstBlock = blocks[k];
          break;
        }
      }
      if (!firstBlock && startEl.matches && startEl.matches(BLOCK_SELECTOR)) {
        firstBlock = startEl;
      } else if (!firstBlock && startEl.querySelector) {
        firstBlock = startEl.querySelector(BLOCK_SELECTOR);
      }
    }
    var startIdx = firstBlock ? Math.max(0, blocks.indexOf(firstBlock)) : 0;
    activeBlock = blocks[startIdx] || firstBlock || null;

    var chunks = [];
    for (var i = startIdx; i < blocks.length; i++) {
      var block = blocks[i];
      var text = getCleanBlockText(block);
      if (!text) continue;

      var micro = splitIntoMicroChunks(text, 120);
      micro.forEach(function (mc) {
        chunks.push({ text: mc, el: block, box: container });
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

  function mountParagraphButtons(container) {
    if (!container || !container.querySelectorAll) return 0;
    var count = 0;
    var blocks = container.querySelectorAll(PARA_SELECTOR);
    for (var i = 0; i < blocks.length; i++) {
      if (mountParagraphButton(blocks[i], container)) count++;
    }
    return count;
  }

  function mountContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    if (!el.matches || !el.matches(MOUNT_SELECTOR)) return false;

    var mountedHeader = false;
    if (el.getAttribute('data-tts-mounted') !== '1') {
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

    var mountedParas = mountParagraphButtons(el);
    return mountedHeader || mountedParas > 0;
  }

  function mountAll(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var mountedCount = 0;

    if (root && root.nodeType === 1 && root.matches && root.matches(MOUNT_SELECTOR)) {
      if (mountContainer(root)) mountedCount++;
    }

    var targets = scope.querySelectorAll(MOUNT_SELECTOR);
    for (var i = 0; i < targets.length; i++) {
      if (mountContainer(targets[i])) mountedCount++;
    }

    // Also handle lazy-loaded paragraphs injected inside an already-mounted theory container
    if (root && root.nodeType === 1 && root.closest) {
      var owner = root.closest(MOUNT_SELECTOR);
      if (owner) {
        if (root.matches && root.matches(PARA_SELECTOR)) {
          if (mountParagraphButton(root, owner)) mountedCount++;
        }
        var nestedParas = scope.querySelectorAll(PARA_SELECTOR);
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
          if (node.classList && (node.classList.contains('cs-tts-mount-bar') || node.classList.contains('cs-tts-para-btn'))) {
            continue;
          }
          mountAll(node);
        }
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  // Click-to-read inside currently active theory container
  document.addEventListener('click', function (e) {
    if (!activeContainer || !isPlayingQueue) return;
    if (e.target.closest('#floatingTtsBar') || e.target.closest('.cs-tts-mount-bar') || e.target.closest('.cs-tts-para-btn') || e.target.closest('button, a, input, select, textarea')) {
      return;
    }
    if (!activeContainer.contains(e.target)) return;
    var targetBlock = e.target.closest(BLOCK_SELECTOR);
    if (targetBlock) {
      playFromContainer(activeContainer, targetBlock);
    }
  });

  window.addEventListener('message', handleParentMessage);

  function init() {
    loadVoices();
    if (synth) {
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', loadVoices);
      } else if (typeof synth.onvoiceschanged !== 'undefined') {
        var prev = synth.onvoiceschanged;
        synth.onvoiceschanged = function () {
          if (typeof prev === 'function') prev.apply(this, arguments);
          loadVoices();
        };
      }
    }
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

  function getState() {
    return {
      lang: selectedLang,
      rate: selectedRate,
      voiceURI: selectedVoiceURI,
      isPlaying: isPlayingQueue,
      isPaused: isPausedQueue,
      activeContainer: activeContainer,
      activeBlock: activeBlock
    };
  }

  function playContainer(container, opts) {
    if (opts && opts.lang) setLanguage(opts.lang);
    if (opts && opts.rate !== undefined) setRate(opts.rate);
    if (container) {
      playFromContainer(container, (opts && opts.startEl) ? opts.startEl : container);
    }
  }

  // ---------------------------------------------------------
  // 8. PUBLIC API EXPORTS
  // ---------------------------------------------------------
  var api = {
    loadVoices: loadVoices,
    getBestVoice: getBestVoice,
    splitIntoMicroChunks: splitIntoMicroChunks,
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
    getState: getState,
    playContainer: playContainer,
    playFromContainer: playFromContainer,
    mountContainer: mountContainer,
    mountParagraphButton: mountParagraphButton,
    mountParagraphButtons: mountParagraphButtons,
    mountAll: mountAll,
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
