/**
 * 抖音网页版增强助手 - 右侧悬浮按钮 & 评论采集抽屉面板（带防频闪 DOM 复用）
 */
(() => {
  const {
    QUICK_PICK_REGIONS,
    normalizeRegion,
    parseRegionInput,
    matchRegions,
    saveSettings,
    exportCommentsCsv
  } = window.DYHelperCommon;

  let settings = {};
  let latestSnapshot = null;
  let isDrawerOpen = false;
  let searchKeyword = '';
  let refs = null;
  let lastControlsSig = '';
  let lastListSig = '';
  const renderedCardsByKey = new Map();

  function stopKeyPropagation(el) {
    ['keydown', 'keyup', 'keypress'].forEach((evt) => {
      el.addEventListener(evt, (e) => e.stopPropagation());
    });
  }

  function makeFabDraggable(fab) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    fab.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      moved = false;
      const rect = fab.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      fab.style.transition = 'none';
      fab.style.transform = 'none';
      fab.style.right = 'auto';
      fab.style.left = `${startLeft}px`;
      fab.style.top = `${startTop}px`;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      const maxLeft = Math.max(8, window.innerWidth - fab.offsetWidth - 8);
      const maxTop = Math.max(8, window.innerHeight - fab.offsetHeight - 8);
      const nextLeft = Math.max(8, Math.min(maxLeft, startLeft + dx));
      const nextTop = Math.max(8, Math.min(maxTop, startTop + dy));
      fab.style.left = `${nextLeft}px`;
      fab.style.top = `${nextTop}px`;
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      fab.style.transition = '';
    });

    fab.addEventListener('click', () => {
      if (moved) {
        moved = false;
        return;
      }
      toggleDrawer(true);
    });
  }

  function makeDrawerDraggable(drawer, handle) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest('button, a, input')) return;
      dragging = true;
      const rect = drawer.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      drawer.style.transform = 'none';
      drawer.style.right = 'auto';
      drawer.style.left = `${startLeft}px`;
      drawer.style.top = `${startTop}px`;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const maxLeft = Math.max(8, window.innerWidth - drawer.offsetWidth - 8);
      const maxTop = Math.max(8, window.innerHeight - 60);
      const nextLeft = Math.max(8, Math.min(maxLeft, startLeft + dx));
      const nextTop = Math.max(8, Math.min(maxTop, startTop + dy));
      drawer.style.left = `${nextLeft}px`;
      drawer.style.top = `${nextTop}px`;
    });

    window.addEventListener('mouseup', () => {
      dragging = false;
    });
  }

  function getFilteredItems() {
    const snap = latestSnapshot || (window.DYHelperComments && window.DYHelperComments.getCollectorSnapshot());
    if (!snap || !Array.isArray(snap.comments)) return [];
    const selected = settings.selectedRegions || [];
    const kw = (searchKeyword || '').trim().toLowerCase();

    return snap.comments.filter((item) => {
      if (settings.onlyMainComments && item.isSub) return false;
      if (selected.length > 0 && !matchRegions(item.region, selected)) return false;
      if (kw) {
        const hay = `${item.nickname} ${item.content} ${item.region}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }

  function mountUI() {
    if (document.getElementById('dy-helper-collector-root')) return;

    const root = document.createElement('div');
    root.id = 'dy-helper-collector-root';

    root.innerHTML = `
      <div class="dy-helper-fab" title="打开抖音评论 IP 筛选与采集窗口（可自由拖动到任意位置）">
        <span class="dy-helper-fab-title">IP采集</span>
        <span class="dy-helper-fab-badge">0</span>
      </div>

      <div class="dy-helper-drawer dy-helper-hidden">
        <div class="dy-helper-drawer-header" title="按住标题栏可拖动窗口">
          <div class="dy-helper-drawer-title-wrap">
            <span class="dy-helper-drawer-dot"></span>
            <span class="dy-helper-drawer-title">抖音评论 IP 筛选采集</span>
          </div>
          <div class="dy-helper-drawer-actions">
            <button type="button" class="dy-helper-btn dy-helper-btn-mini" data-action="export">导出CSV</button>
            <button type="button" class="dy-helper-drawer-close" data-action="close" title="收起">×</button>
          </div>
        </div>

        <div class="dy-helper-drawer-filters">
          <div class="dy-helper-drawer-row">
            <input type="text" class="dy-helper-region-input" data-field="region" placeholder="输入IP地区，如：广东 浙江（回车生效）" />
            <button type="button" class="dy-helper-btn dy-helper-btn-primary" data-action="add-region">筛选</button>
            <button type="button" class="dy-helper-btn" data-action="toggle-regions">地区 ▾</button>
            <button type="button" class="dy-helper-btn" data-action="clear-regions">清空</button>
          </div>

          <div class="dy-helper-selected-tags"></div>

          <div class="dy-helper-dropdown dy-helper-hidden">
            <div class="dy-helper-dropdown-section" data-sec="detected">
              <div class="dy-helper-dropdown-title">当前评论区已出现的地区（点击切换多选）</div>
              <div class="dy-helper-chip-grid" data-grid="detected"></div>
            </div>
            <div class="dy-helper-dropdown-section">
              <div class="dy-helper-dropdown-title">常用地区快选</div>
              <div class="dy-helper-chip-grid" data-grid="preset"></div>
            </div>
          </div>

          <div class="dy-helper-drawer-row" style="margin-top: 7px;">
            <input type="text" class="dy-helper-region-input" data-field="keyword" placeholder="搜索昵称或评论关键词…" />
            <button type="button" class="dy-helper-btn" data-action="refresh">刷新</button>
          </div>

          <div class="dy-helper-bar-controls">
            <div class="dy-helper-controls-left">
              <label class="dy-helper-checkbox-label">
                <input type="checkbox" data-check="onlyMain" />
                <span>只显示主评论</span>
              </label>
              <label class="dy-helper-checkbox-label" title="默认关闭；勾选后命中不足时自动下拉加载更多评论">
                <input type="checkbox" data-check="autoLoad" />
                <span>自动补页</span>
              </label>
            </div>
            <div class="dy-helper-controls-right">
              <span class="dy-helper-stats">等待打开评论区…</span>
              <button type="button" class="dy-helper-btn dy-helper-btn-mini" data-action="toggle-params" title="设置自动补页页数、命中停止条数、间隔">⚙</button>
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
        </div>

        <div class="dy-helper-drawer-list"></div>
      </div>
    `;

    document.body.appendChild(root);

    refs = {
      root,
      fab: root.querySelector('.dy-helper-fab'),
      fabBadge: root.querySelector('.dy-helper-fab-badge'),
      drawer: root.querySelector('.dy-helper-drawer'),
      closeBtn: root.querySelector('[data-action="close"]'),
      exportBtn: root.querySelector('[data-action="export"]'),
      regionInput: root.querySelector('[data-field="region"]'),
      keywordInput: root.querySelector('[data-field="keyword"]'),
      addRegionBtn: root.querySelector('[data-action="add-region"]'),
      toggleRegionsBtn: root.querySelector('[data-action="toggle-regions"]'),
      clearRegionsBtn: root.querySelector('[data-action="clear-regions"]'),
      refreshBtn: root.querySelector('[data-action="refresh"]'),
      toggleParamsBtn: root.querySelector('[data-action="toggle-params"]'),
      loadMoreBtn: root.querySelector('[data-action="load-more"]'),
      tagsWrap: root.querySelector('.dy-helper-selected-tags'),
      dropdown: root.querySelector('.dy-helper-dropdown'),
      detectedSec: root.querySelector('[data-sec="detected"]'),
      detectedGrid: root.querySelector('[data-grid="detected"]'),
      presetGrid: root.querySelector('[data-grid="preset"]'),
      onlyMainCheck: root.querySelector('[data-check="onlyMain"]'),
      autoLoadCheck: root.querySelector('[data-check="autoLoad"]'),
      statsEl: root.querySelector('.dy-helper-stats'),
      paramsPanel: root.querySelector('.dy-helper-autoload-panel'),
      paramRounds: root.querySelector('[data-param="rounds"]'),
      paramTarget: root.querySelector('[data-param="target"]'),
      paramInterval: root.querySelector('[data-param="interval"]'),
      listEl: root.querySelector('.dy-helper-drawer-list')
    };

    makeFabDraggable(refs.fab);
    makeDrawerDraggable(refs.drawer, root.querySelector('.dy-helper-drawer-header'));
    refs.closeBtn.addEventListener('click', () => toggleDrawer(false));

    const commitRegions = (nextRegions) => {
      const unique = Array.from(new Set(nextRegions.map(normalizeRegion).filter(Boolean)));
      saveSettings({ selectedRegions: unique });
    };

    const handleAddRegion = () => {
      const parsed = parseRegionInput(refs.regionInput.value);
      if (parsed.length === 0) return;
      refs.regionInput.value = '';
      commitRegions([...(settings.selectedRegions || []), ...parsed]);
    };

    refs.addRegionBtn.addEventListener('click', handleAddRegion);
    refs.regionInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAddRegion();
      }
    });

    [refs.regionInput, refs.keywordInput, refs.paramRounds, refs.paramTarget, refs.paramInterval].forEach(
      stopKeyPropagation
    );

    refs.keywordInput.addEventListener('input', () => {
      searchKeyword = refs.keywordInput.value;
      renderList();
    });

    refs.toggleRegionsBtn.addEventListener('click', () => {
      const hidden = refs.dropdown.classList.toggle('dy-helper-hidden');
      refs.toggleRegionsBtn.textContent = hidden ? '地区 ▾' : '地区 ▴';
    });

    refs.clearRegionsBtn.addEventListener('click', () => {
      refs.regionInput.value = '';
      if (window.DYHelperComments) window.DYHelperComments.stopActiveLoader();
      commitRegions([]);
    });

    refs.refreshBtn.addEventListener('click', () => {
      if (window.DYHelperComments) window.DYHelperComments.applyAllLists();
    });

    refs.onlyMainCheck.addEventListener('change', () => {
      saveSettings({ onlyMainComments: refs.onlyMainCheck.checked });
    });

    refs.autoLoadCheck.addEventListener('change', () => {
      saveSettings({ autoLoadMore: refs.autoLoadCheck.checked });
    });

    refs.toggleParamsBtn.addEventListener('click', () => {
      refs.paramsPanel.classList.toggle('dy-helper-hidden');
    });

    refs.paramRounds.addEventListener('change', () => {
      saveSettings({ autoLoadMaxRounds: refs.paramRounds.value });
    });
    refs.paramTarget.addEventListener('change', () => {
      saveSettings({ autoLoadTargetVisible: refs.paramTarget.value });
    });
    refs.paramInterval.addEventListener('change', () => {
      saveSettings({ autoLoadIntervalSec: refs.paramInterval.value });
    });

    refs.loadMoreBtn.addEventListener('click', () => {
      if (window.DYHelperComments) window.DYHelperComments.triggerLoadMoreActive();
    });

    refs.exportBtn.addEventListener('click', () => {
      const items = getFilteredItems();
      if (items.length === 0) return;
      exportCommentsCsv(items, '抖音评论采集');
    });
  }

  function toggleDrawer(open) {
    if (!refs) return;
    isDrawerOpen = typeof open === 'boolean' ? open : !isDrawerOpen;
    if (isDrawerOpen) {
      refs.drawer.classList.remove('dy-helper-hidden');
      refs.fab.classList.add('dy-helper-hidden');
      if (window.DYHelperComments) window.DYHelperComments.applyAllLists();
    } else {
      refs.drawer.classList.add('dy-helper-hidden');
      if (settings.showFloatingButton !== false) {
        refs.fab.classList.remove('dy-helper-hidden');
      }
    }
  }

  function renderControls() {
    if (!refs) return;

    const showFab = settings.showFloatingButton !== false;
    if (!isDrawerOpen) {
      refs.fab.classList.toggle('dy-helper-hidden', !showFab);
    }

    refs.onlyMainCheck.checked = !!settings.onlyMainComments;
    refs.autoLoadCheck.checked = !!settings.autoLoadMore;

    if (document.activeElement !== refs.paramRounds) {
      refs.paramRounds.value = settings.autoLoadMaxRounds || 8;
    }
    if (document.activeElement !== refs.paramTarget) {
      refs.paramTarget.value = settings.autoLoadTargetVisible || 10;
    }
    if (document.activeElement !== refs.paramInterval) {
      refs.paramInterval.value = settings.autoLoadIntervalSec || 1.0;
    }

    const selected = settings.selectedRegions || [];
    const detectedMap = (latestSnapshot && latestSnapshot.detectedRegionCounts) || new Map();
    const detectedEntries = Array.from(detectedMap.entries()).sort((a, b) => b[1] - a[1]);

    const controlsSig = `${selected.join(',')}|${detectedEntries.map(([r, c]) => `${r}:${c}`).join(',')}`;
    if (controlsSig === lastControlsSig) return;
    lastControlsSig = controlsSig;

    refs.tagsWrap.innerHTML = '';
    selected.forEach((region) => {
      const tag = document.createElement('span');
      tag.className = 'dy-helper-tag';
      tag.textContent = region;
      const rm = document.createElement('span');
      rm.className = 'dy-helper-tag-remove';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        saveSettings({ selectedRegions: selected.filter((r) => r !== region) });
      });
      tag.appendChild(rm);
      refs.tagsWrap.appendChild(tag);
    });

    refs.detectedGrid.innerHTML = '';
    if (detectedEntries.length === 0) {
      refs.detectedSec.classList.add('dy-helper-hidden');
    } else {
      refs.detectedSec.classList.remove('dy-helper-hidden');
      detectedEntries.forEach(([region, count]) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        const active = selected.includes(region);
        chip.className = 'dy-helper-chip' + (active ? ' active' : '');
        chip.textContent = `${region} (${count})`;
        chip.addEventListener('click', () => {
          const next = active ? selected.filter((r) => r !== region) : [...selected, region];
          saveSettings({ selectedRegions: next });
        });
        refs.detectedGrid.appendChild(chip);
      });
    }

    refs.presetGrid.innerHTML = '';
    QUICK_PICK_REGIONS.forEach((region) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      const active = selected.includes(region);
      chip.className = 'dy-helper-chip' + (active ? ' active' : '');
      chip.textContent = region;
      chip.addEventListener('click', () => {
        const next = active ? selected.filter((r) => r !== region) : [...selected, region];
        saveSettings({ selectedRegions: next });
      });
      refs.presetGrid.appendChild(chip);
    });
  }

  function createCommentCard(item) {
    const card = document.createElement('div');
    card.className = 'dy-helper-card';

    const href = item.profileUrl || 'javascript:void(0)';
    const hasLink = !!item.profileUrl;

    const avatarLink = document.createElement('a');
    avatarLink.className = 'dy-helper-avatar-link';
    avatarLink.href = href;
    if (hasLink) {
      avatarLink.target = '_blank';
      avatarLink.rel = 'noopener noreferrer';
      avatarLink.title = `前往 ${item.nickname} 的主页`;
    }

    if (item.avatar) {
      const img = document.createElement('img');
      img.className = 'dy-helper-avatar';
      img.src = item.avatar;
      img.alt = item.nickname;
      img.loading = 'eager';
      img.decoding = 'async';
      img.addEventListener('error', () => {
        avatarLink.innerHTML = `<div class="dy-helper-avatar-fallback">${(item.nickname || '抖').slice(0, 1)}</div>`;
      });
      avatarLink.appendChild(img);
    } else {
      avatarLink.innerHTML = `<div class="dy-helper-avatar-fallback">${(item.nickname || '抖').slice(0, 1)}</div>`;
    }

    const body = document.createElement('div');
    body.className = 'dy-helper-card-body';

    const top = document.createElement('div');
    top.className = 'dy-helper-card-top';

    const userWrap = document.createElement('div');
    userWrap.className = 'dy-helper-user-wrap';

    const nameLink = document.createElement('a');
    nameLink.className = 'dy-helper-nickname';
    nameLink.textContent = item.nickname;
    nameLink.href = href;
    if (hasLink) {
      nameLink.target = '_blank';
      nameLink.rel = 'noopener noreferrer';
      nameLink.title = `点击跳转 ${item.nickname} 的抖音主页`;
    }
    userWrap.appendChild(nameLink);

    const ipBadge = document.createElement('span');
    ipBadge.className = 'dy-helper-ip-badge';
    ipBadge.textContent = item.region || '未知IP';
    userWrap.appendChild(ipBadge);

    if (item.isSub) {
      const subBadge = document.createElement('span');
      subBadge.className = 'dy-helper-sub-badge';
      subBadge.textContent = '回复';
      userWrap.appendChild(subBadge);
    }

    top.appendChild(userWrap);

    if (hasLink) {
      const profileBtn = document.createElement('a');
      profileBtn.className = 'dy-helper-profile-btn';
      profileBtn.href = href;
      profileBtn.target = '_blank';
      profileBtn.rel = 'noopener noreferrer';
      profileBtn.textContent = '主页 ↗';
      top.appendChild(profileBtn);
    }

    const contentEl = document.createElement('div');
    contentEl.className = 'dy-helper-card-content';
    contentEl.textContent = item.content || '（无文字内容）';

    body.appendChild(top);
    body.appendChild(contentEl);

    if (item.timeText) {
      const metaEl = document.createElement('div');
      metaEl.className = 'dy-helper-card-meta';
      metaEl.textContent = item.timeText;
      body.appendChild(metaEl);
    }

    card.appendChild(avatarLink);
    card.appendChild(body);
    return card;
  }

  function renderList() {
    if (!refs) return;

    const snap = latestSnapshot || (window.DYHelperComments && window.DYHelperComments.getCollectorSnapshot()) || {
      hasCommentList: false,
      comments: [],
      loader: { running: false, rounds: 0, maxRounds: 8, reachedEnd: false }
    };

    const filtered = getFilteredItems();
    const total = snap.comments.length;

    refs.fabBadge.textContent = String(filtered.length);
    refs.exportBtn.disabled = filtered.length === 0;

    if (!snap.hasCommentList) {
      refs.statsEl.textContent = '请先打开视频评论区';
      refs.loadMoreBtn.disabled = true;
      refs.loadMoreBtn.textContent = '继续加载';
      refs.loadMoreBtn.classList.remove('dy-helper-btn-loading');

      if (lastListSig !== '__NO_LIST__') {
        lastListSig = '__NO_LIST__';
        renderedCardsByKey.clear();
        refs.listEl.innerHTML = `
          <div class="dy-helper-drawer-empty">
            请先在抖音页面点开任意视频的评论区。<br/>
            打开评论区后，这里会自动采集并按 IP 属地筛选展示。
          </div>
        `;
      }
      return;
    }

    const ld = snap.loader;
    if (ld.running) {
      refs.loadMoreBtn.textContent = '停止';
      refs.loadMoreBtn.disabled = false;
      refs.loadMoreBtn.classList.add('dy-helper-btn-loading');
      refs.statsEl.innerHTML = `已采 ${total} · 命中 <strong>${filtered.length}</strong>（补页 ${ld.rounds}/${ld.maxRounds}…）`;
    } else if (ld.reachedEnd) {
      refs.loadMoreBtn.textContent = '已到底';
      refs.loadMoreBtn.disabled = true;
      refs.loadMoreBtn.classList.remove('dy-helper-btn-loading');
      refs.statsEl.innerHTML = `已采 ${total} · 命中 <strong>${filtered.length}</strong> · 已到底`;
    } else {
      refs.loadMoreBtn.textContent = '继续加载';
      refs.loadMoreBtn.disabled = false;
      refs.loadMoreBtn.classList.remove('dy-helper-btn-loading');
      refs.statsEl.innerHTML = `已采 ${total} · 命中 <strong>${filtered.length}</strong> 条`;
    }

    if (filtered.length === 0) {
      const emptySig = total === 0 ? '__EMPTY_0__' : '__EMPTY_FILTERED__';
      if (lastListSig !== emptySig) {
        lastListSig = emptySig;
        renderedCardsByKey.clear();
        const tip =
          total === 0
            ? '当前视频暂无评论或评论加载中…'
            : '当前已加载的评论中没有符合筛选条件的记录。<br/>可点击「继续加载」或勾选「自动补页」查看更多评论。';
        refs.listEl.innerHTML = `<div class="dy-helper-drawer-empty">${tip}</div>`;
      }
      return;
    }

    const nextListSig = filtered
      .map((item) => `${item.key}|${item.nickname}|${item.avatar}|${item.region}|${item.content}|${item.isSub ? 1 : 0}`)
      .join('\n');

    if (nextListSig === lastListSig) return;
    lastListSig = nextListSig;

    const nextKeys = new Set();
    const prevScrollTop = refs.listEl.scrollTop;
    const frag = document.createDocumentFragment();

    filtered.forEach((item) => {
      const itemSig = `${item.nickname}|${item.avatar}|${item.region}|${item.content}|${item.timeText}|${item.profileUrl}`;
      nextKeys.add(item.key);
      const cached = renderedCardsByKey.get(item.key);
      if (cached && cached.sig === itemSig) {
        frag.appendChild(cached.el);
      } else {
        const cardEl = createCommentCard(item);
        renderedCardsByKey.set(item.key, { sig: itemSig, el: cardEl });
        frag.appendChild(cardEl);
      }
    });

    for (const key of Array.from(renderedCardsByKey.keys())) {
      if (!nextKeys.has(key)) {
        renderedCardsByKey.delete(key);
      }
    }

    refs.listEl.innerHTML = '';
    refs.listEl.appendChild(frag);
    refs.listEl.scrollTop = prevScrollTop;
  }

  function updateSettings(nextSettings) {
    settings = nextSettings;
    mountUI();
    renderControls();
    renderList();
  }

  function updateSnapshot(snapshot) {
    latestSnapshot = snapshot;
    mountUI();
    renderControls();
    renderList();
  }

  window.DYHelperCollectorPanel = {
    mountUI,
    updateSettings,
    updateSnapshot,
    toggleDrawer
  };
})();
