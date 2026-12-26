/**
 * 抖音网页版增强助手 - 内容脚本主入口
 */
(() => {
  const { loadSettings, onSettingsChanged } = window.DYHelperCommon;
  const qualityModule = window.DYHelperQuality;
  const commentModule = window.DYHelperComments;
  const collectorPanel = window.DYHelperCollectorPanel;

  function applySettings(settings) {
    qualityModule.setConfig(settings);
    commentModule.setConfig(settings);
    if (collectorPanel) {
      collectorPanel.updateSettings(settings);
    }
  }

  if (collectorPanel && commentModule.subscribe) {
    commentModule.subscribe((snapshot) => {
      collectorPanel.updateSnapshot(snapshot);
    });
  }

  loadSettings().then((settings) => {
    if (collectorPanel) collectorPanel.mountUI();
    applySettings(settings);
    qualityModule.start();
    commentModule.start();
  });

  onSettingsChanged((nextSettings) => {
    applySettings(nextSettings);
  });

  // 监听 SPA 路由切换，快速触发新一轮检测
  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      setTimeout(() => {
        qualityModule.scanAndSwitch();
        commentModule.applyAllLists();
      }, 400);
    }
  }, 800);
})();

