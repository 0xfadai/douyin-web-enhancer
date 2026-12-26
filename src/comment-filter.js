/**
 * 抖音网页版增强助手 - 评论区 IP 属地快捷筛选 & 只显示主评论 & 智能自动补页模块
 */
(() => {
  const {
    QUICK_PICK_REGIONS,
    normalizeRegion,
    parseRegionInput,
    matchRegions,
    saveSettings
  } = window.DYHelperCommon;

  const COMMENT_LIST_SELECTORS = [
    '[data-e2e="comment-list"]',
    '#merge-all-comment-container [data-e2e="comment-list"]'
  ];

  // 自动补页默认参数（可由用户在弹窗或快捷栏自定义覆盖）
  const AUTO_LOAD_MAX_NO_GROWTH = 2; // 连续无新增评论的最大轮数

  // 排除常见评论操作词，防止误识别为地区
  const NON_REGION_WORDS = new Set([
    '回复', '点赞', '分享', '作者', '置顶', '展开', '收起', '翻译',
    '举报', '删除', '编辑', '刚刚', '昨天', '前天', '热评', '神评',
    '作者赞过', '作者回复过', '查看更多', '加载更多', '全部评论', '大家都在搜'
  ]);

  const TIME_AND_REGION_RE =
    /(?:\d+\s*(?:秒|分钟|小时|天|周|个月|月|年)前|刚刚|昨天(?:\s*\d{1,2}:\d{2})?|前天(?:\s*\d{1,2}:\d{2})?|\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2})\s*[·•・|｜\-]\s*([\u4e00-\u9fa5A-Za-z·]{2,16})/;

  const DOT_REGION_RE = /^[·•・]\s*([\u4e00-\u9fa5A-Za-z]{2,12})$/;
  const IP_PREFIX_RE = /IP\s*属地[:：\s]*([\u4e00-\u9fa5A-Za-z]{2,12})/i;
  const EXPAND_REPLY_TEXT_RE = /^(?:展开\s*\d*\s*条?更多?回复|展开更多回复|查看\s*\d*\s*条回复|收起)$/;
  const NO_MORE_COMMENTS_RE = /(?:暂时没有更多评论|没有更多评论|已加载全部评论|没有更多了|暂无更多评论)/;
  const CLICK_LOAD_MORE_RE = /^(?:加载更多评论|点击加载更多|查看更多评论)$/;

  let config = {
    enableCommentFilter: true,
    selectedRegions: [],
    onlyMainComments: false,
    autoLoadMore: false,
    autoLoadMaxRounds: 8,
    autoLoadTargetVisible: 10,
    autoLoadIntervalSec: 1.0
  };

  function getMaxRounds() {
    return Math.max(1, Math.min(50, Math.round(Number(config.autoLoadMaxRounds) || 8)));
  }

  function getTargetVisible() {
    return Math.max(1, Math.min(200, Math.round(Number(config.autoLoadTargetVisible) || 10)));
  }

  function getIntervalMs() {
    const sec = Number(config.autoLoadIntervalSec);
    const clamped = Number.isFinite(sec) ? Math.max(0.3, Math.min(15, sec)) : 1.0;
    return Math.round(clamped * 1000);
  }

  let observer = null;
  let refreshTimer = null;

  // 每个 commentList 对应的 UI 引用与自动补页状态
  const listBars = new WeakMap();
  const listLoaders = new WeakMap();
  const listStats = new WeakMap();

  // 面向悬浮采集面板的实时快照与订阅者
  const subscribers = new Set();
  let lastSnapshotSig = '';
  let activeCollectorList = null;
  let latestCollectedComments = [];
  let latestDetectedRegionCounts = new Map();

  // 来自只读评论接口响应的头像缓存（解决原网页视口外头像懒加载为空问题）
  const avatarCacheBySecUid = new Map();
  const avatarCacheByName = new Map();

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.type !== 'DY_HELPER_AVATAR_CACHE') return;
    const items = Array.isArray(e.data.items) ? e.data.items : [];
    let updated = false;
    items.forEach((it) => {
      if (!it || !it.avatar) return;
      if (it.secUid && avatarCacheBySecUid.get(it.secUid) !== it.avatar) {
        avatarCacheBySecUid.set(it.secUid, it.avatar);
        updated = true;
      }
      if (it.nickname && avatarCacheByName.get(it.nickname) !== it.avatar) {
        avatarCacheByName.set(it.nickname, it.avatar);
        updated = true;
      }
    });
    if (updated) {
      scheduleRefresh(120);
    }
  });

  function cleanText(str) {
    return (str || '').replace(/\s+/g, ' ').trim();
  }

  function getLoaderState(commentList) {
    let state = listLoaders.get(commentList);
    if (!state) {
      state = {
        running: false,
        timer: null,
        rounds: 0,
        targetVisible: getTargetVisible(),
        noGrowthRounds: 0,
        lastTotal: 0,
        reachedEnd: false,
        batchFinished: false,
        userStopped: false,
        lastRegionKey: ''
      };
      listLoaders.set(commentList, state);
    }
    return state;
  }

  function stopLoader(commentList, byUser = false) {
    const state = getLoaderState(commentList);
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.running = false;
    if (byUser) {
      state.userStopped = true;
    }
  }

  function isValidRegionCandidate(raw) {
    if (!raw) return false;
    const text = raw.trim();
    if (text.length < 2 || text.length > 12) return false;
    if (NON_REGION_WORDS.has(text)) return false;
    if (/^\d+$/.test(text)) return false;
    if (/回复|点赞|展开|收起|赞过|小时|分钟|秒前|天前|周前|年前/.test(text)) return false;
    return true;
  }

  /**
   * 仅从指定评论元素自身（排除嵌套的子评论）提取 IP 属地
   */
  function extractIpRegion(commentEl, excludeNodes = []) {
    if (!commentEl) return '';

    const excludeSet = new Set(excludeNodes);
    const isExcluded = (node) => {
      let cur = node;
      while (cur && cur !== commentEl) {
        if (excludeSet.has(cur)) return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const walker = document.createTreeWalker(commentEl, NodeFilter.SHOW_ELEMENT);
    let node = commentEl;
    const shortTexts = [];

    while (node) {
      if (node !== commentEl && isExcluded(node)) {
        node = walker.nextNode();
        continue;
      }

      if (node.childElementCount <= 3) {
        const text = cleanText(node.textContent);
        if (text && text.length <= 40) {
          const m1 = text.match(TIME_AND_REGION_RE);
          if (m1 && isValidRegionCandidate(m1[1])) {
            return normalizeRegion(m1[1]);
          }
          const m2 = text.match(IP_PREFIX_RE);
          if (m2 && isValidRegionCandidate(m2[1])) {
            return normalizeRegion(m2[1]);
          }
          const m3 = text.match(DOT_REGION_RE);
          if (m3 && isValidRegionCandidate(m3[1])) {
            return normalizeRegion(m3[1]);
          }
          shortTexts.push(text);
        }
      }

      node = walker.nextNode();
    }

    for (let i = 0; i < shortTexts.length - 1; i++) {
      const cur = shortTexts[i];
      if (/(?:\d+\s*(?:秒|分钟|小时|天|周|月|年)前|刚刚|昨天|前天|\d{1,2}-\d{1,2})/.test(cur)) {
        const next = shortTexts[i + 1].replace(/^[·•・\s]+/, '');
        if (isValidRegionCandidate(next)) {
          return normalizeRegion(next);
        }
      }
    }

    return '';
  }

  /**
   * 识别评论列表中的所有一级主评论块
   */
  function getTopLevelCommentBlocks(commentList) {
    const children = Array.from(commentList.children).filter((el) => {
      if (el.classList.contains('dy-helper-comment-bar')) return false;
      if (el.getAttribute('data-dy-helper-bar') === '1') return false;
      if (el.matches('[data-e2e="comment-item"]')) return true;
      return !!el.querySelector('[data-e2e="comment-item"]');
    });

    if (children.length > 0) {
      return children;
    }

    const allItems = Array.from(commentList.querySelectorAll('[data-e2e="comment-item"]'));
    return allItems.filter((item) => {
      const parentItem = item.parentElement && item.parentElement.closest('[data-e2e="comment-item"]');
      return !parentItem || !commentList.contains(parentItem);
    });
  }

  /**
   * 检测评论列表底部是否已出现“没有更多评论”提示
   */
  function hasReachedCommentEnd(commentList) {
    const tailCandidates = Array.from(commentList.children).slice(-3);
    if (commentList.nextElementSibling) {
      tailCandidates.push(commentList.nextElementSibling);
    }

    for (const el of tailCandidates) {
      if (!el || el.matches('[data-e2e="comment-item"]')) continue;
      if (el.querySelector && el.querySelector('[data-e2e="comment-item"]')) continue;
      const text = cleanText(el.textContent);
      if (text && text.length <= 30 && NO_MORE_COMMENTS_RE.test(text)) {
        return true;
      }
    }
    return false;
  }

  /**
   * 寻找评论区所属的可滚动容器
   */
  function findScrollContainer(commentList) {
    let cur = commentList;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const style = window.getComputedStyle(cur);
      const oy = style.overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && cur.clientHeight > 120) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  /**
   * 触发一次评论区向下翻页加载（兼容滚底监听、IntersectionObserver 哨兵和加载按钮）
   */
  function triggerOneLoadStep(commentList) {
    if (!commentList || !commentList.isConnected) return;

    // 1. 若存在显式的“加载更多评论”按钮，直接点击
    const tailNodes = Array.from(commentList.children).slice(-3);
    for (const node of tailNodes) {
      if (node.querySelector && node.querySelector('[data-e2e="comment-item"]')) continue;
      const text = cleanText(node.textContent);
      if (text && text.length <= 16 && CLICK_LOAD_MORE_RE.test(text)) {
        node.click();
        return;
      }
    }

    // 2. 定位滚动容器并触发滚底 + scroll 事件
    const scrollEl = findScrollContainer(commentList);
    const isPageScroll =
      scrollEl === document.documentElement ||
      scrollEl === document.body ||
      scrollEl === document.scrollingElement;

    if (!isPageScroll) {
      const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      if (maxTop > 0) {
        // 先微调再触底，确保 scroll 事件和 IntersectionObserver 都能被唤醒
        scrollEl.scrollTop = Math.max(0, maxTop - 30);
        scrollEl.scrollTop = scrollEl.scrollHeight;
      }
      scrollEl.dispatchEvent(new Event('scroll', { bubbles: true }));
      scrollEl.dispatchEvent(
        new WheelEvent('wheel', { deltaY: 360, bubbles: true, cancelable: true })
      );
    } else {
      // 整页滚动场景：将评论列表底部温和滚入视口
      const tailEl = commentList.lastElementChild;
      if (tailEl) {
        tailEl.scrollIntoView({ block: 'end', behavior: 'auto' });
      }
      window.dispatchEvent(new Event('scroll'));
    }

    // 3. 对末尾的哨兵元素（非 comment-item 的 loading 容器）执行一次 scrollIntoView
    const lastChild = commentList.lastElementChild;
    if (
      lastChild &&
      !lastChild.classList.contains('dy-helper-hidden') &&
      !lastChild.matches('[data-e2e="comment-item"]')
    ) {
      try {
        lastChild.scrollIntoView({ block: 'end', behavior: 'auto' });
      } catch (_) {
        // ignore
      }
    }
  }

  /**
   * 启动一批自动补页加载
   */
  function startBatchLoad(commentList, targetVisible) {
    const state = getLoaderState(commentList);
    if (state.running) return;

    const currentStats = listStats.get(commentList) || { total: 0, visible: 0, hidden: 0 };
    state.running = true;
    state.rounds = 0;
    state.noGrowthRounds = 0;
    state.lastTotal = currentStats.total;
    state.targetVisible = targetVisible;
    state.batchFinished = false;
    state.userStopped = false;

    const step = () => {
      if (!commentList.isConnected || !config.enableCommentFilter) {
        stopLoader(commentList, false);
        return;
      }

      const s = getLoaderState(commentList);
      if (!s.running) return;

      // 先刷新一次最新评论与计数
      processCommentList(commentList, true);
      const latest = listStats.get(commentList) || { total: 0, visible: 0, hidden: 0 };

      if (s.rounds > 0) {
        if (latest.total > s.lastTotal) {
          s.noGrowthRounds = 0;
          s.lastTotal = latest.total;
        } else {
          s.noGrowthRounds += 1;
        }
      }

      const reachedEnd = hasReachedCommentEnd(commentList);
      if (reachedEnd) {
        s.reachedEnd = true;
        s.batchFinished = true;
        stopLoader(commentList, false);
        processCommentList(commentList, true);
        return;
      }

      const hasRegionFilter = (config.selectedRegions || []).length > 0;
      const maxRounds = getMaxRounds();
      const reachedTarget = hasRegionFilter && latest.visible >= s.targetVisible;
      const reachedRoundLimit = s.rounds >= maxRounds;
      const stalled = s.noGrowthRounds >= AUTO_LOAD_MAX_NO_GROWTH;

      if (reachedTarget || reachedRoundLimit || stalled) {
        s.batchFinished = true;
        stopLoader(commentList, false);
        processCommentList(commentList, true);
        return;
      }

      s.rounds += 1;
      triggerOneLoadStep(commentList);
      processCommentList(commentList, true);

      s.timer = setTimeout(step, getIntervalMs());
    };

    step();
  }

  /**
   * 在一个一级主评论块中，分离出主评论、二级回复及回复区域
   */
  function inspectCommentBlock(block) {
    const items = Array.from(block.querySelectorAll('[data-e2e="comment-item"]'));
    const mainItem = block.matches('[data-e2e="comment-item"]') ? block : items[0] || block;
    const subItems = items.filter((item) => item !== mainItem);

    const replyAreas = new Set();

    block
      .querySelectorAll(
        '[class*="replyContainer"], [class*="reply-list"], [class*="replyList"], [class*="sub-comment"], [data-e2e="reply-list"]'
      )
      .forEach((el) => {
        if (el !== block && el !== mainItem) {
          replyAreas.add(el);
        }
      });

    subItems.forEach((sub) => {
      replyAreas.add(sub);
    });

    const allElements = block.querySelectorAll('button, span, div');
    allElements.forEach((el) => {
      if (el === block || el === mainItem) return;
      if (el.childElementCount > 2) return;
      const text = cleanText(el.textContent);
      if (text && text.length <= 20 && EXPAND_REPLY_TEXT_RE.test(text)) {
        let target = el;
        if (
          target.parentElement &&
          target.parentElement !== block &&
          target.parentElement !== mainItem &&
          !target.parentElement.contains(mainItem) &&
          cleanText(target.parentElement.textContent).length <= 28
        ) {
          target = target.parentElement;
        }
        replyAreas.add(target);
      }
    });

    return {
      mainItem,
      subItems,
      replyAreas: Array.from(replyAreas)
    };
  }

  /**
   * 创建挂载在评论区上方的快捷筛选栏
   */
  function createFilterBar(commentList) {
    const bar = document.createElement('div');
    bar.className = 'dy-helper-comment-bar';
    bar.setAttribute('data-dy-helper-bar', '1');

    bar.innerHTML = `
      <div class="dy-helper-bar-top">
        <div class="dy-helper-input-wrap">
          <input type="text" class="dy-helper-region-input" placeholder="输入IP地区筛选，如：广东 浙江" />
        </div>
        <button type="button" class="dy-helper-btn dy-helper-btn-primary" data-action="add">筛选</button>
        <button type="button" class="dy-helper-btn" data-action="toggle-dropdown">地区 ▾</button>
        <button type="button" class="dy-helper-btn" data-action="clear">清空</button>
      </div>
      <div class="dy-helper-selected-tags"></div>
      <div class="dy-helper-bar-controls">
        <div class="dy-helper-controls-left">
          <label class="dy-helper-checkbox-label" title="隐藏二级回复与展开按钮，仅保留一级主评论">
            <input type="checkbox" class="dy-helper-only-main" />
            <span>只显示主评论</span>
          </label>
          <label class="dy-helper-checkbox-label" title="筛选后命中评论不足 10 条时，自动安全下拉加载后续评论">
            <input type="checkbox" class="dy-helper-auto-load" />
            <span>自动补页</span>
          </label>
        </div>
        <div class="dy-helper-controls-right">
          <span class="dy-helper-stats">全部评论</span>
          <button type="button" class="dy-helper-btn dy-helper-btn-mini" data-action="toggle-params" title="设置补页页数、命中停止条数、间隔时间">⚙</button>
          <button type="button" class="dy-helper-btn dy-helper-btn-mini" data-action="load-more">继续加载</button>
        </div>
      </div>
      <div class="dy-helper-autoload-panel dy-helper-hidden">
        <label class="dy-helper-param-item">
          <span>补页</span>
          <input type="number" class="dy-helper-param-input" data-param="rounds" min="1" max="50" step="1" />
          <span>页</span>
        </label>
        <label class="dy-helper-param-item">
          <span>命中</span>
          <input type="number" class="dy-helper-param-input" data-param="target" min="1" max="200" step="1" />
          <span>条停</span>
        </label>
        <label class="dy-helper-param-item">
          <span>间隔</span>
          <input type="number" class="dy-helper-param-input" data-param="interval" min="0.3" max="15" step="0.1" />
          <span>秒</span>
        </label>
      </div>
      <div class="dy-helper-dropdown dy-helper-hidden">
        <div class="dy-helper-dropdown-section" data-section="detected">
          <div class="dy-helper-dropdown-title">当前评论区已出现的地区（点击切换）</div>
          <div class="dy-helper-chip-grid" data-grid="detected"></div>
        </div>
        <div class="dy-helper-dropdown-section">
          <div class="dy-helper-dropdown-title">常用地区快选（支持多选）</div>
          <div class="dy-helper-chip-grid" data-grid="preset"></div>
        </div>
      </div>
    `;

    const refs = {
      bar,
      input: bar.querySelector('.dy-helper-region-input'),
      addBtn: bar.querySelector('[data-action="add"]'),
      toggleBtn: bar.querySelector('[data-action="toggle-dropdown"]'),
      clearBtn: bar.querySelector('[data-action="clear"]'),
      toggleParamsBtn: bar.querySelector('[data-action="toggle-params"]'),
      loadMoreBtn: bar.querySelector('[data-action="load-more"]'),
      paramsPanel: bar.querySelector('.dy-helper-autoload-panel'),
      paramRoundsInput: bar.querySelector('[data-param="rounds"]'),
      paramTargetInput: bar.querySelector('[data-param="target"]'),
      paramIntervalInput: bar.querySelector('[data-param="interval"]'),
      tagsWrap: bar.querySelector('.dy-helper-selected-tags'),
      onlyMainCheckbox: bar.querySelector('.dy-helper-only-main'),
      autoLoadCheckbox: bar.querySelector('.dy-helper-auto-load'),
      statsEl: bar.querySelector('.dy-helper-stats'),
      dropdown: bar.querySelector('.dy-helper-dropdown'),
      detectedSection: bar.querySelector('[data-section="detected"]'),
      detectedGrid: bar.querySelector('[data-grid="detected"]'),
      presetGrid: bar.querySelector('[data-grid="preset"]')
    };

    const commitRegions = (nextRegions) => {
      const unique = Array.from(new Set(nextRegions.map(normalizeRegion).filter(Boolean)));
      config.selectedRegions = unique;
      saveSettings({ selectedRegions: unique });
      applyAllLists();
    };

    const handleAdd = () => {
      const parsed = parseRegionInput(refs.input.value);
      if (parsed.length === 0) return;
      refs.input.value = '';
      commitRegions([...config.selectedRegions, ...parsed]);
    };

    refs.addBtn.addEventListener('click', handleAdd);
    refs.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        handleAdd();
      }
    });
    ['keydown', 'keyup', 'keypress'].forEach((evtName) => {
      refs.input.addEventListener(evtName, (e) => e.stopPropagation());
    });

    refs.toggleBtn.addEventListener('click', () => {
      const isHidden = refs.dropdown.classList.toggle('dy-helper-hidden');
      refs.toggleBtn.textContent = isHidden ? '地区 ▾' : '地区 ▴';
    });

    refs.clearBtn.addEventListener('click', () => {
      refs.input.value = '';
      stopLoader(commentList, false);
      commitRegions([]);
    });

    refs.onlyMainCheckbox.addEventListener('change', () => {
      config.onlyMainComments = refs.onlyMainCheckbox.checked;
      saveSettings({ onlyMainComments: config.onlyMainComments });
      applyAllLists();
    });

    refs.autoLoadCheckbox.addEventListener('change', () => {
      config.autoLoadMore = refs.autoLoadCheckbox.checked;
      if (!config.autoLoadMore) {
        stopLoader(commentList, true);
      } else {
        const state = getLoaderState(commentList);
        state.userStopped = false;
        state.batchFinished = false;
      }
      saveSettings({ autoLoadMore: config.autoLoadMore });
      applyAllLists();
    });

    refs.toggleParamsBtn.addEventListener('click', () => {
      refs.paramsPanel.classList.toggle('dy-helper-hidden');
    });

    [refs.paramRoundsInput, refs.paramTargetInput, refs.paramIntervalInput].forEach((inp) => {
      ['keydown', 'keyup', 'keypress'].forEach((evtName) => {
        inp.addEventListener(evtName, (e) => e.stopPropagation());
      });
    });

    refs.paramRoundsInput.addEventListener('change', () => {
      saveSettings({ autoLoadMaxRounds: refs.paramRoundsInput.value });
    });

    refs.paramTargetInput.addEventListener('change', () => {
      saveSettings({ autoLoadTargetVisible: refs.paramTargetInput.value });
    });

    refs.paramIntervalInput.addEventListener('change', () => {
      saveSettings({ autoLoadIntervalSec: refs.paramIntervalInput.value });
    });

    refs.loadMoreBtn.addEventListener('click', () => {
      const state = getLoaderState(commentList);
      if (state.running) {
        stopLoader(commentList, true);
        processCommentList(commentList, true);
      } else {
        const cur = listStats.get(commentList) || { total: 0, visible: 0, hidden: 0 };
        state.reachedEnd = false;
        state.batchFinished = false;
        state.userStopped = false;
        startBatchLoad(commentList, cur.visible + getTargetVisible());
      }
    });

    if (commentList.parentElement) {
      commentList.parentElement.insertBefore(bar, commentList);
    } else {
      commentList.prepend(bar);
    }

    listBars.set(commentList, refs);
    return refs;
  }

  function renderBarUI(commentList, refs, detectedCounts, stats) {
    const selected = config.selectedRegions || [];
    const loader = getLoaderState(commentList);

    refs.onlyMainCheckbox.checked = !!config.onlyMainComments;
    refs.autoLoadCheckbox.checked = !!config.autoLoadMore;

    if (document.activeElement !== refs.paramRoundsInput) {
      refs.paramRoundsInput.value = getMaxRounds();
    }
    if (document.activeElement !== refs.paramTargetInput) {
      refs.paramTargetInput.value = getTargetVisible();
    }
    if (document.activeElement !== refs.paramIntervalInput) {
      refs.paramIntervalInput.value = (getIntervalMs() / 1000).toFixed(1).replace(/\.0$/, '');
    }

    // 渲染已选地区标签
    refs.tagsWrap.innerHTML = '';
    selected.forEach((region) => {
      const tag = document.createElement('span');
      tag.className = 'dy-helper-tag';
      tag.textContent = region;

      const rm = document.createElement('span');
      rm.className = 'dy-helper-tag-remove';
      rm.textContent = '×';
      rm.title = `移除 ${region}`;
      rm.addEventListener('click', () => {
        const next = selected.filter((r) => r !== region);
        config.selectedRegions = next;
        saveSettings({ selectedRegions: next });
        applyAllLists();
      });

      tag.appendChild(rm);
      refs.tagsWrap.appendChild(tag);
    });

    // 渲染当前评论区检测到的地区
    const detectedEntries = Array.from(detectedCounts.entries()).sort((a, b) => b[1] - a[1]);
    refs.detectedGrid.innerHTML = '';
    if (detectedEntries.length === 0) {
      refs.detectedSection.classList.add('dy-helper-hidden');
    } else {
      refs.detectedSection.classList.remove('dy-helper-hidden');
      detectedEntries.forEach(([region, count]) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        const isActive = selected.includes(region);
        chip.className = 'dy-helper-chip' + (isActive ? ' active' : '');
        chip.textContent = `${region} (${count})`;
        chip.addEventListener('click', () => {
          const next = isActive
            ? selected.filter((r) => r !== region)
            : [...selected, region];
          config.selectedRegions = next;
          saveSettings({ selectedRegions: next });
          applyAllLists();
        });
        refs.detectedGrid.appendChild(chip);
      });
    }

    // 渲染预设常用地区
    refs.presetGrid.innerHTML = '';
    QUICK_PICK_REGIONS.forEach((region) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      const isActive = selected.includes(region);
      chip.className = 'dy-helper-chip' + (isActive ? ' active' : '');
      chip.textContent = region;
      chip.addEventListener('click', () => {
        const next = isActive
          ? selected.filter((r) => r !== region)
          : [...selected, region];
        config.selectedRegions = next;
        saveSettings({ selectedRegions: next });
        applyAllLists();
      });
      refs.presetGrid.appendChild(chip);
    });

    // 更新“继续加载 / 停止”按钮状态
    if (loader.running) {
      refs.loadMoreBtn.textContent = '停止';
      refs.loadMoreBtn.classList.add('dy-helper-btn-loading');
      refs.loadMoreBtn.disabled = false;
    } else if (loader.reachedEnd) {
      refs.loadMoreBtn.textContent = '已到底';
      refs.loadMoreBtn.classList.remove('dy-helper-btn-loading');
      refs.loadMoreBtn.disabled = true;
    } else {
      refs.loadMoreBtn.textContent = '继续加载';
      refs.loadMoreBtn.classList.remove('dy-helper-btn-loading');
      refs.loadMoreBtn.disabled = false;
    }

    // 渲染实时扫描/命中统计信息
    const hasRegionFilter = selected.length > 0;
    const maxRounds = getMaxRounds();
    if (loader.running) {
      refs.statsEl.innerHTML = hasRegionFilter
        ? `已扫 ${stats.total} · 命中 <strong>${stats.visible}</strong>（补页 ${loader.rounds}/${maxRounds}…）`
        : `已加载 <strong>${stats.total}</strong> 条（加载中 ${loader.rounds}/${maxRounds}…）`;
    } else if (!hasRegionFilter && !config.onlyMainComments) {
      refs.statsEl.innerHTML = `已加载 <strong>${stats.total}</strong> 条主评论`;
    } else if (hasRegionFilter) {
      const suffix = loader.reachedEnd ? ' · 已到底' : '';
      refs.statsEl.innerHTML = `已扫 ${stats.total} · 命中 <strong>${stats.visible}</strong>${suffix}`;
    } else {
      refs.statsEl.innerHTML = `仅主评论：<strong>${stats.visible}</strong> 条`;
    }
  }

  /**
   * 对单个评论列表应用筛选逻辑
   */
  function processCommentList(commentList, skipAutoTrigger = false) {
    if (!commentList || !commentList.isConnected) return;

    let refs = listBars.get(commentList);

    if (!config.enableCommentFilter) {
      stopLoader(commentList, false);
      if (refs && refs.bar.isConnected) {
        refs.bar.classList.add('dy-helper-hidden');
      }
      commentList.querySelectorAll('.dy-helper-hidden').forEach((el) => {
        el.classList.remove('dy-helper-hidden');
      });
      return;
    }

    if (!refs || !refs.bar.isConnected) {
      refs = createFilterBar(commentList);
    } else {
      refs.bar.classList.remove('dy-helper-hidden');
    }

    const selectedRegions = config.selectedRegions || [];
    const hasRegionFilter = selectedRegions.length > 0;
    const regionKey = selectedRegions.slice().sort().join('|');
    const loader = getLoaderState(commentList);

    // 切换了筛选地区时，重置自动补页批次状态
    if (loader.lastRegionKey !== regionKey) {
      stopLoader(commentList, false);
      loader.lastRegionKey = regionKey;
      loader.rounds = 0;
      loader.noGrowthRounds = 0;
      loader.batchFinished = false;
      loader.userStopped = false;
      loader.reachedEnd = hasReachedCommentEnd(commentList);
    }

    const blocks = getTopLevelCommentBlocks(commentList);
    const detectedCounts = new Map();

    let visible = 0;
    let hidden = 0;

    blocks.forEach((block) => {
      const { mainItem, subItems, replyAreas } = inspectCommentBlock(block);
      const mainRegion = extractIpRegion(mainItem, replyAreas);

      if (mainRegion) {
        detectedCounts.set(mainRegion, (detectedCounts.get(mainRegion) || 0) + 1);
      }

      const mainMatched = !hasRegionFilter || matchRegions(mainRegion, selectedRegions);

      if (mainMatched) {
        block.classList.remove('dy-helper-hidden');
        visible += 1;

        if (config.onlyMainComments) {
          replyAreas.forEach((area) => area.classList.add('dy-helper-hidden'));
        } else {
          replyAreas.forEach((area) => area.classList.remove('dy-helper-hidden'));
          if (hasRegionFilter && subItems.length > 0) {
            subItems.forEach((sub) => {
              const subRegion = extractIpRegion(sub);
              const subMatched = matchRegions(subRegion, selectedRegions);
              if (subMatched) {
                sub.classList.remove('dy-helper-hidden');
              } else {
                sub.classList.add('dy-helper-hidden');
              }
            });
          }
        }
      } else {
        block.classList.add('dy-helper-hidden');
        hidden += 1;
      }
    });

    const stats = {
      total: blocks.length,
      visible,
      hidden
    };
    listStats.set(commentList, stats);

    if (hasReachedCommentEnd(commentList)) {
      loader.reachedEnd = true;
    }

    renderBarUI(commentList, refs, detectedCounts, stats);

    // 满足条件时自动触发智能补页（命中不足目标条数且未到底、未暂停）
    const targetVisible = getTargetVisible();
    if (
      !skipAutoTrigger &&
      hasRegionFilter &&
      !!config.autoLoadMore &&
      blocks.length > 0 &&
      visible < targetVisible &&
      !loader.running &&
      !loader.batchFinished &&
      !loader.userStopped &&
      !loader.reachedEnd
    ) {
      startBatchLoad(commentList, targetVisible);
    }
  }

  function findCommentLists() {
    const found = new Set();
    COMMENT_LIST_SELECTORS.forEach((sel) => {
      try {
        document.querySelectorAll(sel).forEach((el) => found.add(el));
      } catch (_) {
        // ignore
      }
    });
    return Array.from(found);
  }

  const TIME_ONLY_RE =
    /((?:\d+\s*(?:秒|分钟|小时|天|周|个月|月|年)前|刚刚|昨天(?:\s*\d{1,2}:\d{2})?|前天(?:\s*\d{1,2}:\d{2})?|\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}))/;

  /**
   * 提取单条抖音评论的采集字段（头像、昵称、主页链接、时间、IP、正文）
   */
  function extractCommentRecord(itemEl, isSub, excludeNodes = [], index = 0) {
    const excludeSet = new Set(excludeNodes);
    const isExcluded = (node) => {
      let cur = node;
      while (cur && cur !== itemEl) {
        if (excludeSet.has(cur)) return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const links = Array.from(itemEl.querySelectorAll('a[href*="/user/"]')).filter((a) => !isExcluded(a));
    let profileUrl = '';
    let nickname = '';
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      if (href && !profileUrl) {
        try {
          profileUrl = new URL(href, location.origin).href;
        } catch (_) {
          profileUrl = href;
        }
      }
      const txt = cleanText(a.textContent);
      if (txt && txt.length <= 32 && !nickname) {
        nickname = txt.replace(/\s*作者\s*$/, '').trim();
      }
    }
    if (!nickname) nickname = '抖音用户';

    let avatar = '';
    const isUsableImgUrl = (url) => {
      if (!url || typeof url !== 'string') return false;
      const u = url.trim();
      if (!u || u.startsWith('data:image/')) return false;
      return /^https?:\/\/|^\/\//.test(u);
    };
    const pickImgUrl = (img) => {
      const candidates = [
        img.currentSrc,
        img.getAttribute('src'),
        img.src,
        img.getAttribute('data-src'),
        img.getAttribute('data-original'),
        img.getAttribute('data-lazy-src')
      ];
      const srcset = img.getAttribute('srcset');
      if (srcset) {
        const first = srcset.split(',')[0]?.trim().split(/\s+/)[0];
        if (first) candidates.push(first);
      }
      for (const c of candidates) {
        if (isUsableImgUrl(c)) return c.startsWith('//') ? `${location.protocol}${c}` : c;
      }
      return '';
    };

    const imgs = Array.from(itemEl.querySelectorAll('img')).filter((img) => !isExcluded(img));
    for (const img of imgs) {
      const url = pickImgUrl(img);
      if (!url) continue;
      const rect = img.getBoundingClientRect();
      if (img.closest('a[href*="/user/"]') || (rect.width >= 16 && rect.width <= 80 && rect.height >= 16 && rect.height <= 80)) {
        avatar = url;
        break;
      }
      if (!avatar) avatar = url;
    }
    // 兜底：检查用户链接内使用 CSS background-image 渲染的头像
    if (!avatar) {
      for (const a of links) {
        const bg = window.getComputedStyle(a).backgroundImage || '';
        const m = bg.match(/url\(["']?([^"')]+)["']?\)/);
        if (m && isUsableImgUrl(m[1])) {
          avatar = m[1];
          break;
        }
      }
    }
    // 核心补齐：若原网页视口外头像尚未懒加载，直接从评论接口缓存按 sec_uid / 昵称补齐
    if (!avatar && profileUrl) {
      const mUid = profileUrl.match(/\/user\/([^/?#]+)/);
      if (mUid && avatarCacheBySecUid.has(mUid[1])) {
        avatar = avatarCacheBySecUid.get(mUid[1]);
      }
    }
    if (!avatar && nickname && avatarCacheByName.has(nickname)) {
      avatar = avatarCacheByName.get(nickname);
    }

    const region = extractIpRegion(itemEl, excludeNodes);
    let timeText = '';
    const shortNodes = Array.from(itemEl.querySelectorAll('span, div, p')).filter(
      (n) => !isExcluded(n) && n.childElementCount <= 2
    );
    for (const n of shortNodes) {
      const t = cleanText(n.textContent);
      if (t && t.length <= 36) {
        const m = t.match(TIME_ONLY_RE);
        if (m) {
          timeText = m[1];
          break;
        }
      }
    }

    let content = '';
    const contentCandidates = Array.from(itemEl.querySelectorAll('span, p, div')).filter((n) => {
      if (isExcluded(n)) return false;
      if (n.closest('a[href*="/user/"]')) return false;
      if (n.childElementCount > 3) return false;
      const t = cleanText(n.textContent);
      if (!t || t === nickname || t === region || t === timeText) return false;
      if (NON_REGION_WORDS.has(t) || EXPAND_REPLY_TEXT_RE.test(t)) return false;
      if (TIME_AND_REGION_RE.test(t) && t.length <= 32) return false;
      if (/^\d+(?:\.\d+)?[万w]?$/.test(t)) return false;
      return true;
    });

    for (const n of contentCandidates) {
      const t = cleanText(n.textContent);
      if (t.includes(nickname) && timeText && t.includes(timeText)) continue;
      if (t.length > content.length && t.length <= 600) {
        content = t;
      }
    }

    const key = `${profileUrl || nickname}|${timeText}|${content.slice(0, 28)}|${isSub ? 's' : 'm'}|${index}`;
    return {
      key,
      isSub,
      nickname,
      avatar,
      profileUrl,
      region,
      timeText,
      content
    };
  }

  function findActiveCommentList() {
    const lists = findCommentLists().filter((el) => {
      if (!el.isConnected) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 100 && rect.height > 40;
    });
    if (lists.length === 0) return null;
    return lists[lists.length - 1];
  }

  function getCollectorSnapshot() {
    const list = activeCollectorList && activeCollectorList.isConnected ? activeCollectorList : findActiveCommentList();
    const ld = list ? getLoaderState(list) : null;
    return {
      hasCommentList: !!list,
      comments: latestCollectedComments,
      detectedRegionCounts: latestDetectedRegionCounts,
      loader: {
        running: !!(ld && ld.running),
        rounds: ld ? ld.rounds : 0,
        maxRounds: getMaxRounds(),
        reachedEnd: !!(ld && ld.reachedEnd)
      }
    };
  }

  function notifyCollectorSubscribers(force = false) {
    if (subscribers.size === 0) return;
    const snap = getCollectorSnapshot();
    const ld = snap.loader;
    const head = `${snap.hasCommentList ? 1 : 0}|${ld.running ? 1 : 0}|${ld.rounds}|${ld.maxRounds}|${ld.reachedEnd ? 1 : 0}|${snap.comments.length}`;
    const body = snap.comments
      .map((c) => `${c.key}\u0001${c.nickname}\u0001${c.avatar}\u0001${c.region}\u0001${c.content}\u0001${c.isSub ? 1 : 0}`)
      .join('\u0002');
    const sig = `${head}\u0003${body}`;
    if (!force && sig === lastSnapshotSig) return;
    lastSnapshotSig = sig;
    subscribers.forEach((fn) => {
      try {
        fn(snap);
      } catch (_) {
        // ignore
      }
    });
  }

  function applyAllLists() {
    const lists = findCommentLists();
    lists.forEach((list) => processCommentList(list, false));

    const active = findActiveCommentList();
    activeCollectorList = active;
    if (!active) {
      latestCollectedComments = [];
      latestDetectedRegionCounts = new Map();
      notifyCollectorSubscribers(false);
      return;
    }

    const blocks = getTopLevelCommentBlocks(active);
    const collected = [];
    const counts = new Map();

    blocks.forEach((block) => {
      const { mainItem, subItems, replyAreas } = inspectCommentBlock(block);
      const mainRec = extractCommentRecord(mainItem, false, replyAreas, collected.length);
      collected.push(mainRec);
      if (mainRec.region) {
        counts.set(mainRec.region, (counts.get(mainRec.region) || 0) + 1);
      }

      subItems.forEach((sub) => {
        const subRec = extractCommentRecord(sub, true, [], collected.length);
        collected.push(subRec);
        if (!config.onlyMainComments && subRec.region) {
          counts.set(subRec.region, (counts.get(subRec.region) || 0) + 1);
        }
      });
    });

    latestCollectedComments = collected;
    latestDetectedRegionCounts = counts;
    notifyCollectorSubscribers(false);
  }

  function scheduleRefresh(delay = 180) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(applyAllLists, delay);
  }

  function start() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      const onlyInternal = mutations.every(
        (m) =>
          m.target instanceof Element &&
          (m.target.closest('.dy-helper-comment-bar') || m.target.closest('#dy-helper-collector-root'))
      );
      if (onlyInternal) return;
      scheduleRefresh(180);
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'data-src']
    });

    // 原评论区懒加载头像加载完成后自动触发一次刷新补齐
    document.addEventListener(
      'load',
      (e) => {
        const target = e.target;
        if (
          target instanceof HTMLImageElement &&
          target.closest('[data-e2e="comment-list"]') &&
          !target.closest('#dy-helper-collector-root')
        ) {
          scheduleRefresh(150);
        }
      },
      true
    );

    scheduleRefresh(400);
  }

  function setConfig(nextConfig) {
    config = {
      enableCommentFilter: !!nextConfig.enableCommentFilter,
      selectedRegions: Array.isArray(nextConfig.selectedRegions) ? nextConfig.selectedRegions : [],
      onlyMainComments: !!nextConfig.onlyMainComments,
      autoLoadMore: !!nextConfig.autoLoadMore,
      autoLoadMaxRounds: nextConfig.autoLoadMaxRounds,
      autoLoadTargetVisible: nextConfig.autoLoadTargetVisible,
      autoLoadIntervalSec: nextConfig.autoLoadIntervalSec
    };
    applyAllLists();
  }

  function triggerLoadMoreActive() {
    const list = activeCollectorList && activeCollectorList.isConnected ? activeCollectorList : findActiveCommentList();
    if (!list) return;
    const state = getLoaderState(list);
    if (state.running) {
      stopLoader(list, true);
      processCommentList(list, true);
      notifyCollectorSubscribers(true);
    } else {
      const cur = listStats.get(list) || { total: 0, visible: 0, hidden: 0 };
      state.reachedEnd = false;
      state.batchFinished = false;
      state.userStopped = false;
      startBatchLoad(list, cur.visible + getTargetVisible());
      notifyCollectorSubscribers(true);
    }
  }

  function stopActiveLoader() {
    const list = activeCollectorList && activeCollectorList.isConnected ? activeCollectorList : findActiveCommentList();
    if (!list) return;
    stopLoader(list, true);
    notifyCollectorSubscribers(true);
  }

  function subscribe(fn) {
    if (typeof fn === 'function') {
      subscribers.add(fn);
    }
  }

  window.DYHelperComments = {
    start,
    setConfig,
    applyAllLists,
    getCollectorSnapshot,
    triggerLoadMoreActive,
    stopActiveLoader,
    subscribe
  };
})();
