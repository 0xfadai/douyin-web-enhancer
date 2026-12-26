/**
 * 抖音网页版增强助手 - 只读评论接口头像缓存钩子（MAIN world）
 * 作用：被动读取抖音评论接口响应中的用户头像 URL，解决原网页视口外评论头像懒加载未渲染的问题。
 * 说明：仅只读解析响应，不修改请求参数，不额外发起任何网络请求。
 */
(() => {
  if (window.__DY_HELPER_NET_HOOK__) return;
  window.__DY_HELPER_NET_HOOK__ = true;

  const COMMENT_API_RE = /\/aweme\/v1\/web\/comment\/list/i;

  function pickAvatarFromUser(user) {
    if (!user || typeof user !== 'object') return '';
    const groups = [
      user.avatar_thumb && user.avatar_thumb.url_list,
      user.avatar_medium && user.avatar_medium.url_list,
      user.avatar_larger && user.avatar_larger.url_list
    ];
    for (const list of groups) {
      if (Array.isArray(list)) {
        for (const u of list) {
          if (typeof u === 'string' && /^https?:\/\//.test(u)) {
            return u;
          }
        }
      }
    }
    return '';
  }

  function extractAvatarsFromPayload(data) {
    if (!data || typeof data !== 'object') return;
    const list = Array.isArray(data.comments) ? data.comments : [];
    if (list.length === 0) return;

    const items = [];
    const pushComment = (c) => {
      if (!c || !c.user) return;
      const avatar = pickAvatarFromUser(c.user);
      if (!avatar) return;
      items.push({
        secUid: c.user.sec_uid || '',
        uid: c.user.uid || '',
        nickname: (c.user.nickname || '').trim(),
        avatar
      });
    };

    list.forEach((c) => {
      pushComment(c);
      if (Array.isArray(c.reply_comment)) {
        c.reply_comment.forEach(pushComment);
      }
    });

    if (items.length > 0) {
      window.postMessage(
        {
          type: 'DY_HELPER_AVATAR_CACHE',
          items
        },
        '*'
      );
    }
  }

  // 1. Hook window.fetch（只读 clone）
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const req = args[0];
      const url = typeof req === 'string' ? req : req && req.url ? req.url : '';
      const promise = origFetch.apply(this, args);
      if (url && COMMENT_API_RE.test(url)) {
        promise
          .then((res) => {
            if (res && res.ok) {
              return res.clone().json();
            }
            return null;
          })
          .then((json) => {
            if (json) extractAvatarsFromPayload(json);
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  // 2. Hook XMLHttpRequest（只读 responseText）
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__dyHelperUrl = typeof url === 'string' ? url : '';
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__dyHelperUrl && COMMENT_API_RE.test(this.__dyHelperUrl)) {
      this.addEventListener('load', function () {
        try {
          if (this.responseType === '' || this.responseType === 'text') {
            const json = JSON.parse(this.responseText);
            extractAvatarsFromPayload(json);
          } else if (this.responseType === 'json' && this.response) {
            extractAvatarsFromPayload(this.response);
          }
        } catch (_) {
          // ignore parse errors
        }
      });
    }
    return origSend.apply(this, args);
  };
})();
