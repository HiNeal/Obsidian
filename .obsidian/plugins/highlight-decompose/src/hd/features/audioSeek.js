const { setIcon } = require("obsidian");

function seekAudio(audio, seconds) {
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + seconds));
}
class AudioSeekMethods {
  setupAudioSeek() {
    let lastAudio = null;
    let lastSource = null;
    let lastContainer = null;
    let lastAudioParent = null;
    let wantsPlayback = false;
    let recoveringAudio = false;
    let lastPosition = 0;
    let audioKeyboardActive = false;
    const POS_STORAGE_KEY = 'hd-audio-positions-v1';
    const RATE_STORAGE_KEY = 'hd-audio-rate-v1';
    const RATES = [0.8, 0.9, 1.0, 1.1, 1.2, 1.5];
    const loadPositions = () => {
      try { const raw = localStorage.getItem(POS_STORAGE_KEY); return raw ? JSON.parse(raw) : {}; } catch (_) { return {}; }
    };
    const positions = loadPositions();
    let lastSaveAt = 0;
    const restoredAudios = new WeakSet();
    let playbackRate = (() => {
      try {
        const v = Number(localStorage.getItem(RATE_STORAGE_KEY));
        return RATES.includes(v) ? v : 1.0;
      } catch (_) { return 1.0; }
    })();
    const savePosition = (audio, container, force = false) => {
      const key = this.notePathForContainer?.(container) || audio?.getAttribute('src') || '';
      if (!key || !audio) return;
      const now = Date.now();
      if (!force && now - lastSaveAt < 2000) return;
      lastSaveAt = now;
      const t = audio.currentTime || 0;
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      if (audio.ended || (dur > 5 && t >= dur - 2) || t < 2) delete positions[key];
      else positions[key] = Math.round(t * 10) / 10;
      const keys = Object.keys(positions);
      if (keys.length > 200) delete positions[keys[0]];
      try { localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(positions)); } catch (_) {}
    };
    const restorePosition = (audio, container) => {
      if (!audio || restoredAudios.has(audio)) return;
      restoredAudios.add(audio);
      audio.playbackRate = playbackRate;
      const key = this.notePathForContainer?.(container) || audio.getAttribute('src') || '';
      const saved = key ? Number(positions[key]) : 0;
      if (!Number.isFinite(saved) || saved < 2 || audio.currentTime > 1) return;
      const apply = () => {
        if (audio.currentTime > 1) return;
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        if (dur > 0 && saved >= dur - 2) return;
        audio.currentTime = dur > 0 ? Math.min(saved, dur) : saved;
        lastPosition = audio.currentTime;
        renderFloating();
        void this.handleAudioSyncTimeUpdate?.(audio, container);
      };
      if (audio.readyState >= 1) apply();
      else audio.addEventListener('loadedmetadata', apply, { once: true });
    };
    const setPlaybackRate = next => {
      playbackRate = next;
      try { localStorage.setItem(RATE_STORAGE_KEY, String(next)); } catch (_) {}
      const audio = targetAudio();
      if (audio) audio.playbackRate = next;
      return next;
    };
    const audioDock = document.createElement('div');
    audioDock.hidden = true;
    document.body.appendChild(audioDock);
    this.audioControlDiagnostics = {};
    this.audioControlTarget = () => targetAudio();
    let audioObserver = null;
    let observedAudioRoot = null;
    const syncAudioObserver = () => {
      if (!audioObserver) return;
      if (lastAudio && lastContainer?.isConnected) {
        if (observedAudioRoot !== lastContainer) {
          audioObserver.disconnect();
          audioObserver.observe(lastContainer, { childList: true, subtree: true });
          observedAudioRoot = lastContainer;
        }
      } else if (observedAudioRoot) {
        audioObserver.disconnect();
        observedAudioRoot = null;
      }
    };
    const isNoteAudio = audio => audio?.matches?.('.workspace-leaf-content audio[controls]');
    const pauseOtherAudios = except => {
      if (lastAudio && lastAudio !== except && !lastAudio.paused) lastAudio.pause();
      for (const a of document.querySelectorAll('audio')) {
        if (a !== except && !a.paused) a.pause();
      }
      for (const a of audioDock.querySelectorAll('audio')) {
        if (a !== except) { a.pause(); a.remove(); }
      }
    };
    const remember = audio => {
      if (audio === lastAudio) { syncAudioObserver(); return audio; }
      pauseOtherAudios(audio);
      if (lastAudio?.parentElement === audioDock) {
        lastAudio.pause();
        lastAudio.remove();
      }
      wantsPlayback = !audio.paused && !audio.ended;
      lastPosition = audio.currentTime || 0;
      lastAudio = audio;
      lastAudioParent = audio.parentElement;
      lastSource = audio.getAttribute('src');
      lastContainer = audio.closest('.workspace-leaf-content');
      watchAudio(audio);
      restorePosition(audio, lastContainer);
      syncAudioObserver();
      return audio;
    };
    const targetAudio = () => {
      if (lastAudio && !lastAudio.paused && !lastAudio.ended) return lastAudio;
      const all = [...document.querySelectorAll('.workspace-leaf-content audio[controls]')];
      const playing = all.filter(a => !a.paused && !a.ended);
      if (playing.length) return remember(playing.includes(lastAudio) ? lastAudio : playing[0]);
      if (lastAudio?.isConnected) return lastAudio;
      const replacement = all.find(a => a.getAttribute('src') === lastSource && a.closest('.workspace-leaf-content') === lastContainer);
      if (replacement) {
        // CodeMirror 重建播放器时保留暂停位置, 不把进度重置到开头。
        if (lastAudio && replacement !== lastAudio && lastAudio.currentTime > 0 && replacement.currentTime === 0) {
          const position = lastAudio.currentTime;
          if (replacement.readyState >= 1) replacement.currentTime = position;
          else replacement.addEventListener('loadedmetadata', () => {
            if (replacement.currentTime === 0) replacement.currentTime = Math.min(position, replacement.duration || position);
          }, { once: true });
        }
        return remember(replacement);
      }
      // 实时预览编辑/滚动会卸载媒体 DOM, 音频对象仍可正常播放与定位。
      if (lastAudio?.getAttribute('src')) return lastAudio;
      const active = this.app.workspace.getMostRecentLeaf?.()?.view?.containerEl;
      const audio = active?.querySelector('audio[controls]');
      return audio ? remember(audio) : null;
    };
    const play = () => targetAudio()?.play().catch(error => console.error('[HighlightDecompose] Audio playback failed', error));
    const pause = () => { wantsPlayback = false; targetAudio()?.pause(); };
    const togglePlayback = () => {
      const audio = targetAudio();
      if (audio) audio.paused ? play() : pause();
    };
    const seek = seconds => { const audio = targetAudio(); if (audio) { seekAudio(audio, seconds); syncSession(audio); } };
    const floating = document.createElement('div');
    floating.className = 'hd-floating-audio';
    floating.setAttribute('role', 'region');
    floating.setAttribute('aria-label', '悬浮音频播放器');
    floating.hidden = true;
    const POS_KEY = 'hd-floating-audio-pos';
    const applySavedPos = () => {
      try {
        const raw = localStorage.getItem(POS_KEY);
        if (!raw) return;
        const pos = JSON.parse(raw);
        if (typeof pos?.top === 'number') {
          floating.style.top = `${pos.top}px`;
          floating.style.bottom = 'auto';
        }
      } catch {}
    };
    const resetPos = () => {
      floating.style.top = '';
      floating.style.bottom = '';
      floating.style.transform = '';
      try { localStorage.removeItem(POS_KEY); } catch {}
      positionFloating();
    };
    applySavedPos();
    let dragState = null;
    this.registerDomEvent(floating, 'pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, input, select, .hd-floating-audio-rate-menu, .hd-floating-audio-rate-opt')) return;
      const parent = floating.parentElement;
      if (!parent) return;
      const pRect = parent.getBoundingClientRect();
      const fRect = floating.getBoundingClientRect();
      dragState = {
        id: e.pointerId,
        startY: e.clientY,
        origTop: fRect.top - pRect.top,
        maxTop: Math.max(0, window.innerHeight - fRect.height),
      };
      floating.style.top = `${dragState.origTop}px`;
      floating.style.bottom = 'auto';
      floating.classList.add('is-dragging');
      floating.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    this.registerDomEvent(floating, 'pointermove', (e) => {
      if (!dragState || e.pointerId !== dragState.id) return;
      const top = Math.min(dragState.maxTop, Math.max(0, dragState.origTop + e.clientY - dragState.startY));
      floating.style.top = `${Math.round(top)}px`;
    });
    const endDrag = (e) => {
      if (!dragState || (e.pointerId != null && e.pointerId !== dragState.id)) return;
      const top = parseFloat(floating.style.top);
      floating.classList.remove('is-dragging');
      floating.releasePointerCapture?.(dragState.id);
      dragState = null;
      if (Number.isFinite(top)) {
        try { localStorage.setItem(POS_KEY, JSON.stringify({ top: Math.round(top) })); } catch {}
      }
    };
    this.registerDomEvent(floating, 'pointerup', endDrag);
    this.registerDomEvent(floating, 'pointercancel', endDrag);
    this.registerDomEvent(floating, 'dblclick', (e) => {
      if (e.target.closest('button, input, select, .hd-floating-audio-rate-menu')) return;
      resetPos();
    });
    const button = (label, icon, action) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.setAttribute('aria-label', label);
      el.title = label;
      setIcon(el, icon);
      this.registerDomEvent(el, 'click', () => { el.blur(); action(); renderFloating(); });
      floating.appendChild(el);
      return el;
    };
    const handle = document.createElement('span');
    handle.className = 'hd-floating-audio-handle';
    handle.setAttribute('aria-hidden', 'true');
    handle.title = '拖动移动（双击重置位置）';
    handle.innerHTML = '<svg viewBox="0 0 8 16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="3" r="1.3"/><circle cx="4" cy="8" r="1.3"/><circle cx="4" cy="13" r="1.3"/></svg>';
    floating.appendChild(handle);
    const prevSentBtn = button('上一句', 'skip-back', () => { void this.audioSyncStep?.(lastContainer, -1); });
    prevSentBtn.classList.add('hd-floating-audio-sync');
    const toggle = button('播放', 'play', togglePlayback);
    toggle.classList.add('hd-floating-audio-toggle');
    const nextSentBtn = button('下一句', 'skip-forward', () => { void this.audioSyncStep?.(lastContainer, 1); });
    nextSentBtn.classList.add('hd-floating-audio-sync');
    const locateBtn = button('定位当前句', 'locate-fixed', () => { void this.audioSyncLocate?.(lastContainer); });
    locateBtn.classList.add('hd-floating-audio-sync', 'hd-floating-audio-locate');
    locateBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="2.2" x2="12" y2="5.2"/><line x1="12" y1="18.8" x2="12" y2="21.8"/><line x1="2.2" y1="12" x2="5.2" y2="12"/><line x1="18.8" y1="12" x2="21.8" y2="12"/><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/></svg>';
    const REPEAT_COUNTS = [1, 2, 3, 5];
    const repeatWrap = document.createElement('div');
    repeatWrap.className = 'hd-floating-audio-rate-wrap hd-floating-audio-sync';
    const repeatBtn = document.createElement('button');
    repeatBtn.type = 'button';
    repeatBtn.className = 'hd-floating-audio-pill';
    repeatBtn.textContent = '1遍';
    repeatBtn.setAttribute('aria-label', '每句朗读次数');
    repeatBtn.setAttribute('aria-haspopup', 'listbox');
    repeatBtn.setAttribute('aria-expanded', 'false');
    repeatBtn.title = '选择每句朗读次数';
    const repeatMenu = document.createElement('div');
    repeatMenu.className = 'hd-floating-audio-rate-menu';
    repeatMenu.setAttribute('role', 'listbox');
    const closeRepeatMenu = () => {
      repeatMenu.classList.remove('is-open');
      repeatBtn.setAttribute('aria-expanded', 'false');
    };
    const repeatOptions = REPEAT_COUNTS.map(n => {
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'hd-floating-audio-rate-opt';
      opt.setAttribute('role', 'option');
      opt.dataset.repeat = String(n);
      opt.textContent = `${n}遍`;
      this.registerDomEvent(opt, 'click', event => {
        event.stopPropagation();
        this.audioSyncSetRepeat?.(n);
        closeRepeatMenu();
        renderFloating();
      });
      repeatMenu.appendChild(opt);
      return opt;
    });
    repeatWrap.appendChild(repeatBtn);
    repeatWrap.appendChild(repeatMenu);
    floating.appendChild(repeatWrap);
    const rateWrap = document.createElement('div');
    rateWrap.className = 'hd-floating-audio-rate-wrap';
    const rateBtn = document.createElement('button');
    rateBtn.type = 'button';
    rateBtn.className = 'hd-floating-audio-pill';
    rateBtn.textContent = `${playbackRate.toFixed(1)}×`;
    rateBtn.setAttribute('aria-label', '播放倍速');
    rateBtn.setAttribute('aria-haspopup', 'listbox');
    rateBtn.setAttribute('aria-expanded', 'false');
    rateBtn.title = '选择播放倍速';
    const rateMenu = document.createElement('div');
    rateMenu.className = 'hd-floating-audio-rate-menu';
    rateMenu.setAttribute('role', 'listbox');
    const closeRateMenu = () => {
      rateMenu.classList.remove('is-open');
      rateBtn.setAttribute('aria-expanded', 'false');
    };
    const rateOptions = RATES.map(r => {
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'hd-floating-audio-rate-opt';
      opt.setAttribute('role', 'option');
      opt.dataset.rate = String(r);
      opt.textContent = `${r.toFixed(1)}×`;
      this.registerDomEvent(opt, 'click', event => {
        event.stopPropagation();
        setPlaybackRate(r);
        closeRateMenu();
        renderFloating();
      });
      rateMenu.appendChild(opt);
      return opt;
    });
    const updateMenuDirection = (btn, menu) => {
      const rect = btn.getBoundingClientRect();
      const parentRect = lastContainer?.isConnected ? lastContainer.getBoundingClientRect() : null;
      const topLimit = parentRect ? Math.max(0, parentRect.top) : 0;
      const bottomLimit = parentRect ? Math.min(window.innerHeight, parentRect.bottom) : window.innerHeight;
      const spaceAbove = rect.top - topLimit;
      const spaceBelow = bottomLimit - rect.bottom;
      const openDown = spaceAbove < 200 && spaceBelow > spaceAbove;
      menu.classList.toggle('is-down', openDown);
    };
    this.registerDomEvent(repeatBtn, 'click', event => {
      event.stopPropagation();
      closeRateMenu();
      const open = !repeatMenu.classList.contains('is-open');
      if (open) updateMenuDirection(repeatBtn, repeatMenu);
      repeatMenu.classList.toggle('is-open', open);
      repeatBtn.setAttribute('aria-expanded', String(open));
    });
    this.registerDomEvent(rateBtn, 'click', event => {
      event.stopPropagation();
      closeRepeatMenu();
      const open = !rateMenu.classList.contains('is-open');
      if (open) updateMenuDirection(rateBtn, rateMenu);
      rateMenu.classList.toggle('is-open', open);
      rateBtn.setAttribute('aria-expanded', String(open));
    });
    this.registerDomEvent(document, 'click', event => {
      if (rateMenu.classList.contains('is-open') && !rateWrap.contains(event.target)) closeRateMenu();
      if (repeatMenu.classList.contains('is-open') && !repeatWrap.contains(event.target)) closeRepeatMenu();
    });
    this.registerDomEvent(window, 'keydown', event => {
      if (event.key === 'Escape') { closeRateMenu(); closeRepeatMenu(); }
    });
    rateWrap.appendChild(rateBtn);
    rateWrap.appendChild(rateMenu);
    floating.appendChild(rateWrap);
    const progress = document.createElement('input');
    progress.type = 'range';
    progress.min = '0';
    progress.step = '0.1';
    floating.appendChild(progress);
    const time = document.createElement('span');
    time.className = 'hd-floating-audio-time';
    floating.appendChild(time);
    const formatTime = value => {
      const seconds = Math.floor(Number.isFinite(value) ? value : 0);
      return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    };
    const syncMultiAudioClass = () => {
      for (const leaf of document.querySelectorAll('.workspace-leaf-content')) {
        const srcs = new Set(
          [...leaf.querySelectorAll('audio[controls]')].map(a => a.getAttribute('src') || '')
        );
        leaf.classList.toggle('hd-multi-audio', srcs.size > 1);
      }
    };
    const positionFloating = () => {
      if (!lastContainer?.isConnected) return;
      // 挂载到 document.body 以突破窗格 stacking context, 确保始终在状态栏之上。
      if (floating.parentElement !== document.body) document.body.appendChild(floating);
      const rect = lastContainer.getBoundingClientRect();
      if (rect.width > 0) {
        floating.style.left = `${Math.round(rect.left)}px`;
        floating.style.width = `${Math.round(rect.width)}px`;
        floating.style.right = 'auto';
      }
      if (floating.style.top) {
        const maxTop = Math.max(0, window.innerHeight - floating.offsetHeight);
        const curTop = parseFloat(floating.style.top);
        if (Number.isFinite(curTop) && curTop > maxTop) {
          floating.style.top = '';
          floating.style.bottom = '';
        }
      }
    };
    const paneObserver = new ResizeObserver(positionFloating);
    let observedPane = null;
    const renderFloating = () => {
      syncMultiAudioClass();
      const audio = lastAudio;
      floating.hidden = !audio || !lastContainer?.isConnected;
      if (floating.hidden) return;
      if (observedPane !== lastContainer) {
        paneObserver.disconnect();
        paneObserver.observe(lastContainer);
        observedPane = lastContainer;
      }
      positionFloating();
      const playing = !audio.paused && !audio.ended;
      const icon = playing ? 'pause' : 'play';
      if (toggle.dataset.icon !== icon) {
        setIcon(toggle, icon);
        toggle.dataset.icon = icon;
      }
      const hasSync = Boolean(this.hasAudioSyncForContainer?.(lastContainer));
      prevSentBtn.hidden = !hasSync;
      nextSentBtn.hidden = !hasSync;
      locateBtn.hidden = !hasSync;
      repeatWrap.hidden = !hasSync;
      const repeatCount = this.audioSyncRepeatCount || 1;
      repeatBtn.textContent = `${repeatCount}遍`;
      repeatBtn.classList.toggle('is-active', repeatCount > 1);
      repeatBtn.title = `每句朗读 ${repeatCount} 遍（点击选择）`;
      for (const opt of repeatOptions) {
        const active = Number(opt.dataset.repeat) === repeatCount;
        opt.classList.toggle('is-selected', active);
        opt.setAttribute('aria-selected', String(active));
      }
      rateBtn.textContent = `${playbackRate.toFixed(1)}×`;
      rateBtn.classList.toggle('is-active', playbackRate !== 1.0);
      rateBtn.title = `当前倍速 ${playbackRate.toFixed(1)}×（点击选择）`;
      for (const opt of rateOptions) {
        const active = Number(opt.dataset.rate) === playbackRate;
        opt.classList.toggle('is-selected', active);
        opt.setAttribute('aria-selected', String(active));
      }
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      progress.disabled = duration <= 0;
      progress.max = String(duration || 1);
      progress.value = String(audio.currentTime || 0);
      time.textContent = `${formatTime(audio.currentTime)} / ${formatTime(duration)}`;
    };
    this.registerDomEvent(progress, 'input', () => {
      const audio = targetAudio();
      if (audio && Number.isFinite(audio.duration)) {
        audio.currentTime = Math.max(0, Math.min(audio.duration, Number(progress.value)));
        syncSession(audio);
        renderFloating();
      }
    });
    document.body.appendChild(floating);
    this.registerDomEvent(window, 'resize', positionFloating);
    this.registerEvent(this.app.workspace.on('layout-change', () => { syncAudioObserver(); positionFloating(); }));
    this.registerEvent(this.app.workspace.on('resize', positionFloating));
    for (const [id, name, run] of [
      ['audio-rewind-5s', '音频后退 5 秒', () => seek(-5)],
      ['audio-toggle-playback', '音频暂停 / 继续', togglePlayback],
      ['audio-forward-5s', '音频前进 5 秒', () => seek(5)],
    ]) this.addCommand({ id, name, checkCallback: checking => {
      if (!targetAudio()) return false;
      if (!checking) run();
      return true;
    } });
    const isEditableTarget = el => {
      if (!(el instanceof Element)) return false;
      return Boolean(el.closest('input:not([type="range"]), textarea, select, [contenteditable="true"], .cm-editor, .modal-container, .prompt, .suggestion-container'));
    };
    const isActiveAudioLeaf = () => {
      if (!lastContainer?.isConnected) return false;
      const activeEl = this.app.workspace.getMostRecentLeaf?.()?.view?.containerEl;
      return !activeEl || activeEl === lastContainer || activeEl.contains(lastContainer) || lastContainer.contains(activeEl);
    };
    // 使用单一键盘入口, 不再同时注册默认快捷键, 避免一次触发两遍。
    this.registerDomEvent(window, 'keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
      const key = ({ MediaTrackPrevious: 'F7', MediaTrackNext: 'F9', MediaPlayPause: 'F8', AudioTrackPrevious: 'F7', AudioTrackNext: 'F9' })[event.key] || event.key;
      const localKey = [' ', 'ArrowLeft', 'ArrowRight'].includes(key);
      if (localKey) {
        if (!lastContainer?.isConnected || floating.hidden) return;
        if (!audioKeyboardActive && !isActiveAudioLeaf()) return;
        if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
      } else if (!['F7', 'F8', 'F9'].includes(key)) {
        return;
      }
      if (!targetAudio()) return;
      this.audioControlDiagnostics.lastKey = event.key;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === 'F8' || key === ' ') { if (!event.repeat) togglePlayback(); }
      else if (this.hasAudioSyncForContainer?.(lastContainer)) { void this.audioSyncStep?.(lastContainer, key === 'F7' || key === 'ArrowLeft' ? -1 : 1); }
      else seek(key === 'F7' || key === 'ArrowLeft' ? -5 : 5);
    }, true);
    // Mac 媒体键通过系统媒体会话接入, 不要求焦点位于播放器。
    const session = navigator.mediaSession;
    const handlers = { previoustrack: () => seek(-5), nexttrack: () => seek(5),
      seekbackward: () => seek(-5), seekforward: () => seek(5), play, pause,
      seekto: detail => { const audio = targetAudio(); if (audio && Number.isFinite(detail.seekTime)) { audio.currentTime = Math.max(0, Math.min(audio.duration, detail.seekTime)); syncSession(audio); } } };
    let bound = false;
    const bind = () => {
      if (!session) return;
      for (const [action, handler] of Object.entries(handlers)) {
        try { session.setActionHandler(action, detail => { this.audioControlDiagnostics.lastAction = action; handler(detail); }); } catch (_) {}
      }
      bound = true;
    };
    const watched = new Set();
    const syncSession = audio => {
      renderFloating();
      if (!session || !audio) return;
      session.playbackState = audio.paused ? 'paused' : 'playing';
      if (!session.metadata && typeof MediaMetadata !== 'undefined') {
        session.metadata = new MediaMetadata({ title: 'Obsidian 音频' });
      }
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        try { session.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate || 1, position: Math.max(0, Math.min(audio.duration, audio.currentTime)) }); } catch (_) {}
      }
    };
    const onAudioState = event => {
      if (event.target !== lastAudio) return;
      if (event.type === 'play') { pauseOtherAudios(event.target); wantsPlayback = true; event.target.playbackRate = playbackRate; }
      if (event.type === 'pause' && event.target.isConnected && !recoveringAudio) { wantsPlayback = false; savePosition(event.target, lastContainer, true); }
      if (event.type === 'ended') { wantsPlayback = false; savePosition(event.target, lastContainer, true); }
      if (event.type === 'seeked') savePosition(event.target, lastContainer, true);
      if (event.type === 'timeupdate') savePosition(event.target, lastContainer, false);
      if (event.target.currentTime > 0) lastPosition = event.target.currentTime;
      syncSession(event.target);
      void this.handleAudioSyncTimeUpdate?.(event.target, lastContainer);
      // 原生播放器及宿主可能在播放事件中重设媒体会话, 在其后恢复控制入口。
      if (event.type === 'play') { bind(); queueMicrotask(bind); }
    };
    const watchAudio = audio => {
      if (watched.has(audio)) return;
      watched.add(audio);
      for (const type of ['play', 'pause', 'ended', 'timeupdate', 'seeked', 'loadedmetadata', 'durationchange']) audio.addEventListener(type, onAudioState);
    };
    this.registerDomEvent(document, 'play', event => {
      if (isNoteAudio(event.target)) { pauseOtherAudios(event.target); remember(event.target); syncSession(event.target); bind(); queueMicrotask(bind); }
    }, true);
    for (const type of ['pointerdown', 'focusin']) this.registerDomEvent(document, type, event => {
      const audio = event.composedPath().find(isNoteAudio);
      // 点击播放器后接管按键; 回到文章或其他区域立即交还原有快捷键。
      audioKeyboardActive = !!audio || event.composedPath().includes(floating);
      if (audio) { remember(audio); bind(); renderFloating(); }
    }, true);
    const discoverActiveAudio = () => {
      syncMultiAudioClass();
      const active = this.app.workspace.getMostRecentLeaf?.()?.view?.containerEl;
      const audio = active?.querySelector('audio[controls]');
      if (audio) {
        if (audio !== lastAudio) remember(audio);
        bind();
        syncSession(audio);
        syncAudioObserver();
      } else {
        renderFloating();
      }
    };
    let discoverTimers = [];
    const scheduleDiscoverAudio = () => {
      for (const t of discoverTimers) clearTimeout(t);
      discoverTimers = [];
      discoverActiveAudio();
      for (const delay of [120, 400, 900]) {
        discoverTimers.push(setTimeout(discoverActiveAudio, delay));
      }
    };
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => { audioKeyboardActive = false; scheduleDiscoverAudio(); }));
    this.registerEvent(this.app.workspace.on('layout-change', () => { syncAudioObserver(); positionFloating(); scheduleDiscoverAudio(); }));
    // 实时预览滚动会卸载播放器。将同一个媒体节点暂存到页面外的隐藏容器,
    // 回滚时再交还给新建的播放器位置, 进度与原生控件共用同一音频对象。
    const keepAudioAlive = () => {
      if (!lastAudio || !lastContainer?.isConnected) return;
      if (lastAudio.parentElement !== audioDock && lastAudio.parentElement) lastAudioParent = lastAudio.parentElement;
      if (!lastAudio.isConnected) {
        recoveringAudio = true;
        audioDock.appendChild(lastAudio);
        if (!lastAudio.getAttribute('src') && lastSource) lastAudio.setAttribute('src', lastSource);
        if (lastAudio.currentTime === 0 && lastPosition > 0) {
          const restore = () => { lastAudio.currentTime = Math.min(lastPosition, lastAudio.duration || lastPosition); };
          if (lastAudio.readyState >= 1) restore();
          else lastAudio.addEventListener('loadedmetadata', restore, { once: true });
        }
        if (wantsPlayback && lastAudio.paused && !lastAudio.ended) {
          lastAudio.play().catch(error => console.error('[HighlightDecompose] Audio recovery failed', error))
            .finally(() => { recoveringAudio = false; });
        } else recoveringAudio = false;
      }
      if (lastAudio.parentElement === audioDock && lastAudioParent?.isConnected) {
        lastAudioParent.appendChild(lastAudio);
      }
      if (lastAudio.parentElement === audioDock) {
        const replacement = [...lastContainer.querySelectorAll('audio[controls]')]
          .find(audio => audio !== lastAudio && audio.getAttribute('src') === lastSource);
        if (replacement) { replacement.pause(); lastAudioParent = replacement.parentElement; replacement.replaceWith(lastAudio); }
      }
    };
    audioObserver = new MutationObserver(records => {
      if (!lastAudio) { syncAudioObserver(); return; }
      if (records.every(record => floating.contains(record.target))) return;
      keepAudioAlive();
      // 仅在显隐改变时刷新, 避免时间文字触发观察器循环。
      const hidden = !lastAudio || !lastContainer?.isConnected;
      if (floating.hidden !== hidden) renderFloating();
      syncAudioObserver();
    });
    const initialAudio = targetAudio();
    if (initialAudio) { bind(); syncSession(initialAudio); }
    syncAudioObserver();
    scheduleDiscoverAudio();
    this.register(() => {
      for (const t of discoverTimers) clearTimeout(t);
      discoverTimers = [];
      for (const leaf of document.querySelectorAll('.workspace-leaf-content.hd-multi-audio')) {
        leaf.classList.remove('hd-multi-audio');
      }
      if (lastAudio) savePosition(lastAudio, lastContainer, true);
      audioObserver.disconnect();
      paneObserver.disconnect();
      floating.remove();
      if (lastAudio?.parentElement === audioDock) {
        lastAudio.pause();
        // 重载时还原宿主持有的嵌入节点, 包括暂时被编辑器卸载的容器。
        if (lastAudioParent) lastAudioParent.appendChild(lastAudio);
      }
      audioDock.remove();
      for (const audio of watched) for (const type of ['play', 'pause', 'ended', 'timeupdate', 'seeked', 'loadedmetadata', 'durationchange']) audio.removeEventListener(type, onAudioState);
      if (!bound) return;
      for (const action of Object.keys(handlers)) {
        try { session.setActionHandler(action, null); } catch (_) {}
      }
    });
  }
}
module.exports = { AudioSeekMethods, seekAudio };
