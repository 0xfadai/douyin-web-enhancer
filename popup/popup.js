(() => {
  const {
    QUICK_PICK_REGIONS,
    parseRegionInput,
    loadSettings,
    saveSettings,
    onSettingsChanged
  } = window.DYHelperCommon;

  const els = {
    autoMaxQuality: document.getElementById('autoMaxQuality'),
    showQualityToast: document.getElementById('showQualityToast'),
    enableCommentFilter: document.getElementById('enableCommentFilter'),
    showFloatingButton: document.getElementById('showFloatingButton'),
    onlyMainComments: document.getElementById('onlyMainComments'),
    autoLoadMore: document.getElementById('autoLoadMore'),
    autoLoadMaxRounds: document.getElementById('autoLoadMaxRounds'),
    autoLoadTargetVisible: document.getElementById('autoLoadTargetVisible'),
    autoLoadIntervalSec: document.getElementById('autoLoadIntervalSec'),
    regionInput: document.getElementById('regionInput'),
    addRegionBtn: document.getElementById('addRegionBtn'),
    clearRegionBtn: document.getElementById('clearRegionBtn'),
    selectedTags: document.getElementById('selectedTags'),
    quickRegions: document.getElementById('quickRegions'),
    statusText: document.getElementById('statusText')
  };

  let currentSettings = null;

  function showStatus(text) {
    els.statusText.textContent = text;
    clearTimeout(showStatus._timer);
    showStatus._timer = setTimeout(() => {
      els.statusText.textContent = '设置将自动同步到已打开的抖音页面';
    }, 1800);
  }

  function render(settings) {
    currentSettings = settings;
    els.autoMaxQuality.checked = !!settings.autoMaxQuality;
    els.showQualityToast.checked = !!settings.showQualityToast;
    els.enableCommentFilter.checked = !!settings.enableCommentFilter;
    els.showFloatingButton.checked = settings.showFloatingButton !== false;
    els.onlyMainComments.checked = !!settings.onlyMainComments;
    els.autoLoadMore.checked = !!settings.autoLoadMore;
    if (document.activeElement !== els.autoLoadMaxRounds) {
      els.autoLoadMaxRounds.value = settings.autoLoadMaxRounds;
    }
    if (document.activeElement !== els.autoLoadTargetVisible) {
      els.autoLoadTargetVisible.value = settings.autoLoadTargetVisible;
    }
    if (document.activeElement !== els.autoLoadIntervalSec) {
      els.autoLoadIntervalSec.value = settings.autoLoadIntervalSec;
    }

    const selected = Array.isArray(settings.selectedRegions) ? settings.selectedRegions : [];

    // 渲染已选地区标签
    els.selectedTags.innerHTML = '';
    selected.forEach((region) => {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = region;
      const remove = document.createElement('span');
      remove.className = 'tag-remove';
      remove.textContent = '×';
      remove.title = '移除';
      remove.addEventListener('click', () => {
        const next = selected.filter((r) => r !== region);
        update({ selectedRegions: next }, `已移除 ${region}`);
      });
      tag.appendChild(remove);
      els.selectedTags.appendChild(tag);
    });

    // 渲染快捷地区按钮
    els.quickRegions.innerHTML = '';
    QUICK_PICK_REGIONS.forEach((region) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip' + (selected.includes(region) ? ' active' : '');
      chip.textContent = region;
      chip.addEventListener('click', () => {
        const exists = selected.includes(region);
        const next = exists
          ? selected.filter((r) => r !== region)
          : [...selected, region];
        update({ selectedRegions: next }, exists ? `已取消 ${region}` : `已添加 ${region}`);
      });
      els.quickRegions.appendChild(chip);
    });
  }

  function update(partial, tip) {
    saveSettings(partial).then((next) => {
      render(next);
      if (tip) showStatus(tip);
    });
  }

  function handleAddInput() {
    const parsed = parseRegionInput(els.regionInput.value);
    if (parsed.length === 0) return;
    const prev = (currentSettings && currentSettings.selectedRegions) || [];
    const next = Array.from(new Set([...prev, ...parsed]));
    els.regionInput.value = '';
    update({ selectedRegions: next }, `已添加：${parsed.join('、')}`);
  }

  els.autoMaxQuality.addEventListener('change', () => {
    update({ autoMaxQuality: els.autoMaxQuality.checked }, '已更新画质设置');
  });

  els.showQualityToast.addEventListener('change', () => {
    update({ showQualityToast: els.showQualityToast.checked }, '已更新提示设置');
  });

  els.enableCommentFilter.addEventListener('change', () => {
    update({ enableCommentFilter: els.enableCommentFilter.checked }, '已更新评论筛选开关');
  });

  els.showFloatingButton.addEventListener('change', () => {
    update({ showFloatingButton: els.showFloatingButton.checked }, '已更新悬浮采集窗口显示');
  });

  els.onlyMainComments.addEventListener('change', () => {
    update({ onlyMainComments: els.onlyMainComments.checked }, '已更新主评论显示模式');
  });

  els.autoLoadMore.addEventListener('change', () => {
    update({ autoLoadMore: els.autoLoadMore.checked }, '已更新自动补页设置');
  });

  els.autoLoadMaxRounds.addEventListener('change', () => {
    update({ autoLoadMaxRounds: els.autoLoadMaxRounds.value }, '已更新单批补页上限');
  });

  els.autoLoadTargetVisible.addEventListener('change', () => {
    update({ autoLoadTargetVisible: els.autoLoadTargetVisible.value }, '已更新命中停止条数');
  });

  els.autoLoadIntervalSec.addEventListener('change', () => {
    update({ autoLoadIntervalSec: els.autoLoadIntervalSec.value }, '已更新补页间隔时间');
  });

  els.addRegionBtn.addEventListener('click', handleAddInput);
  els.regionInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddInput();
    }
  });

  els.clearRegionBtn.addEventListener('click', () => {
    update({ selectedRegions: [] }, '已清空地区筛选');
  });

  loadSettings().then(render);
  onSettingsChanged(render);
})();
