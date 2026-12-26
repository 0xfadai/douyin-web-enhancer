/**
 * 抖音网页版增强助手 - 自动切换最高画质模块（v3 完整支持 8K/4K/2K/1080P 严格最高画质）
 */
(() => {
  const EXACT_QUALITY_RE =
    /^(?:8k|4320p?|4k|2160p?|2k|1440p?|1080p?|720p?|540p?|480p?|360p?|蓝光|原画|超高清|超清|高清|标清|流畅|极速|臻彩|智能|自动)(?:\s*(?:60帧|60fps|高帧率?|hdr|臻彩|原画|蓝光|4k|2k|1080p?|720p?|540p?|480p?|360p?))*$/i;

  const QUALITY_KEYWORDS_RE =
    /(8k|4320p?|4k|2160p?|2k|1440p?|1080p?|720p?|540p?|480p?|360p?|蓝光|原画|超高清|超清|高清|标清|流畅|极速|臻彩|智能|自动)/i;

  const DEFINITION_SELECTORS = [
    '.xgplayer-definition',
    'xg-icon.xgplayer-definition',
    '[data-e2e="video-play-clarity"]',
    '[data-e2e*="clarity"]',
    '[class*="clarity"]',
    '[class*="definition"]',
    '[class*="gear"]'
  ];

  let enabled = true;
  let showToast = true;
  let observer = null;
  let scanTimer = null;
  let periodicTimer = null;
  let toastEl = null;
  let toastTimer = null;
  let isSwitching = false;

  // 记录每个视频已切换到的最高分（若后续出现更高画质如 4K 延迟加载，仍会自动升级）
  const switchedScoreByKey = new Map();
  // 用户手动切换过清晰度的视频标识（当前视频尊重用户手动选择）
  const manualOverrideKeys = new Set();
  // 记录每个视频的最近尝试时间，防止短时间高频重试
  const lastAttemptByKey = new Map();

  function cleanLabel(text) {
    return (text || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  }

  /**
   * 给清晰度文案打分：严格按分辨率从高到低
   * 8K(8000) > 4K(4000) > 2K(2000) > 1080P(1080) > 720P(720) > 540P(540) > 480P(480) > 360P(360) > 智能(0)
   */
  function scoreQualityLabel(rawText) {
    if (!rawText) return -1;
    const text = rawText.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    if (!text || text.length > 32) return -1;

    // 排除明显不是清晰度选项的长句或无关功能文案
    if (
      /评论|弹幕|倍速|音量|全屏|画中画|清屏|连播|收藏|点赞|分享|关注/.test(text) &&
      !/8k|4k|2k|2160|1440|1080|720|540|480|360/.test(text)
    ) {
      return -1;
    }

    if (/^(智能|自动|auto|adaptive)$/.test(text) || /^智能/.test(text)) return 0;

    let base = -1;
    if (/8k|4320/.test(text)) base = 8000;
    else if (/4k|2160/.test(text)) base = 4000;
    else if (/2k|1440/.test(text)) base = 2000;
    else if (/1080/.test(text)) base = 1080;
    else if (/720/.test(text)) base = 720;
    else if (/540/.test(text)) base = 540;
    else if (/480/.test(text)) base = 480;
    else if (/360/.test(text)) base = 360;
    else if (/超高清/.test(text)) base = 2000;
    else if (/原画/.test(text)) base = 1100;
    else if (/蓝光/.test(text)) base = 1080;
    else if (/超清/.test(text)) base = 720;
    else if (/高清/.test(text)) base = 540;
    else if (/标清/.test(text)) base = 480;
    else if (/流畅|极速/.test(text)) base = 360;

    if (base < 0) return -1;

    let bonus = 0;
    if (/60帧|60fps|高帧/.test(text)) bonus += 60;
    if (/hdr|臻彩|原画/.test(text)) bonus += 30;
    if (/蓝光/.test(text)) bonus += 20;

    return base + bonus;
  }

  function showQualityNotice(label) {
    if (!showToast || !label) return;
    if (!toastEl || !document.body.contains(toastEl)) {
      toastEl = document.createElement('div');
      toastEl.className = 'dy-helper-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = `已自动切换最高画质：${label}`;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.classList.remove('show');
    }, 2200);
  }

  function findPlayerRootFromVideo(video) {
    if (!video) return null;
    const bySelector =
      video.closest('.xgplayer') ||
      video.closest('[data-e2e="feed-active-video"]') ||
      video.closest('[data-e2e="video-player"]');
    if (bySelector) return bySelector;

    let cur = video.parentElement;
    for (let i = 0; i < 7 && cur && cur !== document.body; i++) {
      if (
        cur.querySelector('xg-controls') ||
        cur.querySelector('.xgplayer-controls') ||
        cur.querySelector('[class*="controls"]')
      ) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return video.parentElement;
  }

  function getVideoKey(video) {
    if (!video) return '';
    const src = video.currentSrc || video.src || '';
    if (src) return src;
    const dur = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
    const root = findPlayerRootFromVideo(video);
    const id = root ? root.getAttribute('data-e2e-vid') || root.id || '' : '';
    return `${location.pathname}#${id}#${dur}`;
  }

  /**
   * 定位当前视口中最活跃的 <video>
   */
  function findActiveVideo() {
    const videos = Array.from(document.querySelectorAll('video')).filter((v) => {
      if (!v.isConnected) return false;
      const rect = v.getBoundingClientRect();
      return rect.width >= 150 && rect.height >= 150;
    });
    if (videos.length === 0) return null;

    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;

    let bestVideo = null;
    let bestScore = -1;

    videos.forEach((v) => {
      const rect = v.getBoundingClientRect();
      const visibleW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
      const visibleH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      const visibleArea = visibleW * visibleH;
      if (visibleArea <= 0) return;

      const centerY = rect.top + rect.height / 2;
      const inCenter = centerY >= 0 && centerY <= vh;
      let score = visibleArea;
      if (!v.paused && v.readyState >= 1) score += 1e9;
      if (inCenter) score += 5e8;

      if (score > bestScore) {
        bestScore = score;
        bestVideo = v;
      }
    });

    return bestVideo;
  }

  /**
   * 仅过滤真正不可点击/禁用的选项，避免误杀 4K/2K 带角标选项
   */
  function isOptionDisabled(el) {
    if (!el) return true;
    const cls = (el.className || '').toString().toLowerCase();
    if (/\bdisabled\b|unclickable|forbidden/.test(cls)) return true;
    if (el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled')) return true;
    const style = window.getComputedStyle(el);
    if (style.pointerEvents === 'none' || style.cursor === 'not-allowed') return true;
    return false;
  }

  function isOptionSelected(el) {
    const cls = (el.className || '').toString().toLowerCase();
    if (
      /\b(selected|active|current|checked)\b/.test(cls) ||
      cls.includes('selected') ||
      cls.includes('active') ||
      el.getAttribute('aria-selected') === 'true'
    ) {
      return true;
    }
    return !!el.querySelector('[class*="selected"], [class*="active"]');
  }

  function dispatchHover(el, enter) {
    if (!el || !el.isConnected) return;
    const rect = el.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    };
    const types = enter
      ? ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']
      : ['pointerout', 'pointerleave', 'mouseout', 'mouseleave'];
    types.forEach((type) => {
      try {
        const Ctor = type.startsWith('pointer') && typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
        el.dispatchEvent(new Ctor(type, init));
      } catch (_) {
        // ignore
      }
    });
  }

  function simulateRealClick(el) {
    if (!el || !el.isConnected) return;
    const rect = el.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      buttons: 1,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    };
    const events = [
      ['pointerdown', true],
      ['mousedown', false],
      ['pointerup', true],
      ['mouseup', false],
      ['click', false]
    ];
    events.forEach(([type, isPointer]) => {
      try {
        const Ctor = isPointer && typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
        el.dispatchEvent(new Ctor(type, init));
      } catch (_) {
        // ignore
      }
    });
  }

  /**
   * 统计单个容器内包含的所有“原子级清晰度选项”（解决 4K 外层包 Tooltip / 内嵌角标被漏掉的问题）
   */
  function extractAtomicOptionsFromMenu(menuContainer) {
    if (!menuContainer || !menuContainer.isConnected) return [];

    const allNodes = Array.from(menuContainer.querySelectorAll('div, li, span, button, p, a'));
    const scoredNodes = [];

    allNodes.forEach((el) => {
      if (el.closest('.dy-helper-comment-bar') || el.closest('[data-e2e="comment-list"]')) return;
      const text = cleanLabel(el.textContent);
      if (!text || text.length > 32) return;
      if (!QUALITY_KEYWORDS_RE.test(text)) return;

      // 排除仅作为当前按钮标题的节点（不与菜单选项混在一起）
      const cls = (el.className || '').toString().toLowerCase();
      if (/btn-text|icon-title|current-label/.test(cls)) return;

      const score = scoreQualityLabel(text);
      if (score < 0) return;

      scoredNodes.push({ el, text, score });
    });

    // 过滤掉同时包含多个不同画质子项的“大父容器”，只保留单个选项节点
    const atomic = scoredNodes.filter((item) => {
      const childDistinctScores = new Set();
      scoredNodes.forEach((other) => {
        if (other.el !== item.el && item.el.contains(other.el)) {
          childDistinctScores.add(other.score);
        }
      });
      // 如果它内部包含 2 种以上不同画质，说明它是菜单容器本身而非单个选项
      if (childDistinctScores.size >= 2) return false;

      // 如果它的某个祖先也在 atomic 候选里且代表同一个画质项（如 .item 包着 <span>4K</span>），
      // 优先保留外层的 .item / li / button 可点击项，避免重复
      const betterAncestor = scoredNodes.find((other) => {
        if (other.el === item.el || !other.el.contains(item.el)) return false;
        // 确认该祖先只包含同一种画质（即单选项容器）
        const ancestorScores = new Set();
        scoredNodes.forEach((sub) => {
          if (sub.el !== other.el && other.el.contains(sub.el)) {
            ancestorScores.add(sub.score);
          }
        });
        return ancestorScores.size <= 1 && other.score >= item.score;
      });
      if (betterAncestor) return false;

      return true;
    });

    // 同分/同文本去重，保留最高分代表项
    const byKey = new Map();
    atomic.forEach((item) => {
      const key = `${item.score}|${item.text}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          el: item.el,
          text: item.text,
          score: item.score,
          selected: isOptionSelected(item.el),
          disabled: isOptionDisabled(item.el)
        });
      }
    });

    return Array.from(byKey.values());
  }

  /**
   * 在给定根作用域内，查找包含至少 2 个不同清晰度选项的完整清晰度菜单
   */
  function findQualityOptionGroup(scopeRoot) {
    if (!scopeRoot || !scopeRoot.isConnected) return [];

    // 1. 先检查已知的清晰度菜单容器，直接提取其内部所有原子选项（最精准，不会漏掉被 Tooltip 包裹的 4K）
    const knownContainers = [];
    DEFINITION_SELECTORS.forEach((sel) => {
      try {
        scopeRoot.querySelectorAll(sel).forEach((el) => knownContainers.push(el));
      } catch (_) {
        // ignore
      }
    });

    let bestOptions = [];
    let bestTopScore = -1;

    knownContainers.forEach((container) => {
      const opts = extractAtomicOptionsFromMenu(container);
      const distinctScores = new Set(opts.map((o) => o.score));
      const topScore = opts.reduce((m, o) => Math.max(m, o.score), -1);
      if (distinctScores.size >= 2 && topScore > 0) {
        if (opts.length > bestOptions.length || (opts.length === bestOptions.length && topScore > bestTopScore)) {
          bestOptions = opts;
          bestTopScore = topScore;
        }
      }
    });

    if (bestOptions.length >= 2) {
      return bestOptions;
    }

    // 2. 兜底：通过短文本清晰度节点向上找最小公共菜单容器（最多向上 3 层，兼容 Tooltip 包裹和 Portal 浮层）
    const nodes = scopeRoot.querySelectorAll('div, li, span, button, p');
    const candidateMenus = new Map();

    nodes.forEach((el) => {
      if (el.closest('.dy-helper-comment-bar') || el.closest('[data-e2e="comment-list"]')) return;
      if (el.childElementCount > 4) return;
      const text = cleanLabel(el.textContent);
      if (!text || text.length > 28 || !QUALITY_KEYWORDS_RE.test(text)) return;
      const score = scoreQualityLabel(text);
      if (score < 0) return;

      // 向上最多标记 3 层祖先作为潜在菜单容器
      let anc = el.parentElement;
      for (let depth = 0; depth < 3 && anc && anc !== scopeRoot && anc !== document.body; depth++) {
        if (anc.textContent && anc.textContent.length <= 240) {
          candidateMenus.set(anc, (candidateMenus.get(anc) || 0) + 1);
        }
        anc = anc.parentElement;
      }
    });

    candidateMenus.forEach((hits, container) => {
      if (hits < 2) return;
      const opts = extractAtomicOptionsFromMenu(container);
      const distinctScores = new Set(opts.map((o) => o.score));
      const topScore = opts.reduce((m, o) => Math.max(m, o.score), -1);
      if (distinctScores.size >= 2 && topScore > 0) {
        if (
          topScore > bestTopScore ||
          (topScore === bestTopScore && opts.length > bestOptions.length)
        ) {
          bestOptions = opts;
          bestTopScore = topScore;
        }
      }
    });

    return bestOptions;
  }

  /**
   * 在播放器容器内定位清晰度触发按钮
   */
  function findQualityTrigger(playerRoot) {
    if (!playerRoot) return null;

    for (const sel of DEFINITION_SELECTORS) {
      try {
        const list = playerRoot.querySelectorAll(sel);
        for (const el of list) {
          const text = cleanLabel(el.textContent);
          if (text && QUALITY_KEYWORDS_RE.test(text)) {
            return el;
          }
        }
      } catch (_) {
        // ignore
      }
    }

    const controlScope =
      playerRoot.querySelector('xg-controls') ||
      playerRoot.querySelector('.xgplayer-controls') ||
      playerRoot.querySelector('[class*="controls"]') ||
      playerRoot;

    const playerRect = playerRoot.getBoundingClientRect();
    const candidates = controlScope.querySelectorAll('xg-icon, button, div, span');

    for (const el of candidates) {
      if (el.childElementCount > 2) continue;
      const text = cleanLabel(el.textContent);
      if (!text || text.length > 16) continue;
      if (!EXACT_QUALITY_RE.test(text)) continue;

      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.top >= playerRect.top + playerRect.height * 0.45) {
        return el.closest('xg-icon') || el.parentElement || el;
      }
    }

    return null;
  }

  /**
   * 从清晰度选项组中严格选出最高可用画质并执行点击
   */
  function selectBestFromOptions(options, videoKey) {
    if (!options || options.length < 2) return { status: 'none' };

    const valid = options.filter((o) => !o.disabled && o.score > 0);
    if (valid.length === 0) return { status: 'none' };

    valid.sort((a, b) => b.score - a.score);
    const best = valid[0];

    const prevSwitchedScore = switchedScoreByKey.get(videoKey) || 0;
    if (best.selected && best.score >= prevSwitchedScore) {
      switchedScoreByKey.set(videoKey, best.score);
      return { status: 'already-best', label: best.text, score: best.score };
    }

    // 如果已经切到过同分或更高画质，且当前选中项已经是最高分，则不重复点击
    if (prevSwitchedScore >= best.score) {
      return { status: 'already-best', label: best.text, score: best.score };
    }

    const clickTarget = best.el.closest('.item, li, button, [role="menuitem"]') || best.el;
    simulateRealClick(clickTarget);
    switchedScoreByKey.set(videoKey, best.score);
    return { status: 'switched', label: best.text, score: best.score };
  }

  function trySwitchForActiveVideo() {
    if (!enabled || isSwitching || document.hidden) return;

    const video = findActiveVideo();
    if (!video) return;

    const videoKey = getVideoKey(video);
    if (!videoKey || manualOverrideKeys.has(videoKey)) return;

    const now = Date.now();
    const lastAttempt = lastAttemptByKey.get(videoKey) || 0;
    if (now - lastAttempt < 1200) return;
    lastAttemptByKey.set(videoKey, now);

    const playerRoot = findPlayerRootFromVideo(video);
    if (!playerRoot) return;

    // 路径 1：菜单项已挂载在播放器 DOM 内
    const immediateOptions = findQualityOptionGroup(playerRoot);
    if (immediateOptions.length >= 2) {
      const res = selectBestFromOptions(immediateOptions, videoKey);
      if (res.status === 'switched') {
        showQualityNotice(res.label);
        return;
      }
      if (res.status === 'already-best') {
        return;
      }
    }

    // 路径 2：hover 唤醒懒渲染菜单（同时兼容播放器内菜单与 body 浮层 Portal）
    const trigger = findQualityTrigger(playerRoot);
    if (!trigger) return;

    isSwitching = true;

    try {
      playerRoot.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, view: window }));
    } catch (_) {
      // ignore
    }
    dispatchHover(trigger, true);

    setTimeout(() => {
      if (!enabled || !playerRoot.isConnected) {
        isSwitching = false;
        return;
      }

      let options = findQualityOptionGroup(playerRoot);
      if (options.length < 2) {
        options = findQualityOptionGroup(document.body);
      }

      if (options.length >= 2) {
        const res = selectBestFromOptions(options, videoKey);
        if (res.status === 'switched') {
          showQualityNotice(res.label);
        }
        setTimeout(() => {
          dispatchHover(trigger, false);
          isSwitching = false;
        }, 100);
        return;
      }

      // 路径 3：点击展开菜单兜底
      simulateRealClick(trigger);
      setTimeout(() => {
        if (enabled && playerRoot.isConnected) {
          let clickedOptions = findQualityOptionGroup(playerRoot);
          if (clickedOptions.length < 2) {
            clickedOptions = findQualityOptionGroup(document.body);
          }
          if (clickedOptions.length >= 2) {
            const res = selectBestFromOptions(clickedOptions, videoKey);
            if (res.status === 'switched') {
              showQualityNotice(res.label);
            }
          }
        }
        dispatchHover(trigger, false);
        isSwitching = false;
      }, 200);
    }, 180);
  }

  function scheduleScan(delay = 280) {
    if (!enabled) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(trySwitchForActiveVideo, delay);
  }

  function handleUserManualClick(e) {
    if (!e.isTrusted) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest('.dy-helper-comment-bar') || target.closest('[data-e2e="comment-list"]')) return;

    const text = cleanLabel(target.textContent);
    if (!text || text.length > 26 || !EXACT_QUALITY_RE.test(text)) return;

    const video = findActiveVideo();
    if (video) {
      const key = getVideoKey(video);
      if (key) {
        manualOverrideKeys.add(key);
      }
    }
  }

  function onVideoEvent() {
    scheduleScan(320);
  }

  function start() {
    if (observer) return;

    document.addEventListener('play', onVideoEvent, true);
    document.addEventListener('playing', onVideoEvent, true);
    document.addEventListener('loadedmetadata', onVideoEvent, true);
    document.addEventListener('mousedown', handleUserManualClick, true);

    observer = new MutationObserver(() => {
      scheduleScan(350);
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });

    periodicTimer = setInterval(() => {
      if (enabled && !document.hidden) {
        trySwitchForActiveVideo();
      }
    }, 1800);

    scheduleScan(600);
  }

  function setConfig(cfg) {
    const prevEnabled = enabled;
    enabled = !!cfg.autoMaxQuality;
    showToast = cfg.showQualityToast !== false;
    if (enabled && !prevEnabled) {
      switchedScoreByKey.clear();
      scheduleScan(150);
    }
  }

  window.DYHelperQuality = {
    start,
    setConfig,
    scanAndSwitch: trySwitchForActiveVideo
  };
})();
