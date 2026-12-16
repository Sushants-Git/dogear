// Runs in the PAGE's JS context (MAIN world) at document_start.
// Taps fetch/XHR so we can read the bookmark timeline JSON that x.com itself
// requests. We never craft our own API calls -- no auth headers, no GraphQL
// query IDs to keep up to date.
(() => {
  /*
   * X's web app names its GraphQL operations in more than one way: the old one put the
   * name in the path (/graphql/<id>/Bookmarks), the rebuilt one uses names like
   * `exploreSidebarQuery` and may carry the name in the query string or the POST body
   * instead. So the operation name is looked for in all three places, and anything
   * mentioning a bookmark timeline is read, whatever X calls it this month.
   */
  const BOOKMARKS_RE = /bookmark/i;
  const PROFILE_RE = /^(UserTweets|UserTweetsAndReplies)$/;
  const MUTATION_RE = /^(create|delete|remove|add)/i;

  const urlOf = (input) => {
    try {
      if (typeof input === 'string') return input;
      if (input instanceof URL) return input.href;
      return (input && input.url) || '';
    } catch (_) {
      return '';
    }
  };

  const isApi = (url) => /^(https?:\/\/[^/]*(x|twitter)\.com)?\/(i\/api\/|graphql)/.test(url) ||
    /^https?:\/\/api\.(x|twitter)\.com\//.test(url);

  function operation(url, body) {
    try {
      const u = new URL(url, location.href);
      const fromPath = u.pathname.match(/\/graphql\/[^/]+\/([A-Za-z0-9_]+)/);
      if (fromPath) return fromPath[1];
      for (const key of ['operationName', 'queryName', 'name']) {
        if (u.searchParams.get(key)) return u.searchParams.get(key);
      }
      if (typeof body === 'string' && body[0] === '{') {
        const b = JSON.parse(body);
        const name = b.operationName || b.queryName || b.name ||
          (typeof b.query === 'string' && (b.query.match(/(?:query|mutation)\s+([A-Za-z0-9_]+)/) || [])[1]);
        if (name) return name;
      }
      return u.pathname.replace(/^\/i\/api\//, '');
    } catch (_) {
      return '';
    }
  }

  function wanted(url, op, body) {
    if (PROFILE_RE.test(op)) return true;
    if (MUTATION_RE.test(op)) return false;
    return BOOKMARKS_RE.test(op) || BOOKMARKS_RE.test(url) ||
      (typeof body === 'string' && body.length < 20000 && BOOKMARKS_RE.test(body));
  }

  // Log every API operation once, so a rename on X's side is one glance at the
  // console away from a fix: open DevTools on x.com and filter for [Dogear].
  const logged = new Set();
  const note = (op, read) => {
    if (!op || logged.has(op)) return;
    logged.add(op);
    console.info('[Dogear] X request:', op, read ? '(read)' : '(ignored)');
  };

  const relay = (url, op, json) => {
    try {
      window.postMessage({ __xbe: 'timeline', url, op, json }, window.location.origin);
    } catch (_) {}
  };

  /*
   * Usually one JSON document, but a streaming GraphQL client answers with several
   * (multipart/mixed for @defer and @stream, or one per line). Read every piece.
   */
  function relayText(url, op, text) {
    try {
      relay(url, op, JSON.parse(text));
      return;
    } catch (_) {}
    let found = 0;
    for (const part of text.split(/\r?\n--[^\r\n]*\r?\n|\r?\n(?=\{)/)) {
      const start = part.indexOf('{');
      if (start < 0) continue;
      try {
        relay(url, op, JSON.parse(part.slice(start).replace(/\r?\n--[^\r\n]*-*\s*$/, '')));
        found++;
      } catch (_) {}
    }
    if (!found) console.info('[Dogear] could not parse response for', op, text.slice(0, 200));
  }

  const nativeFetch = window.fetch;
  window.fetch = function (...args) {
    const p = nativeFetch.apply(this, args);
    try {
      const url = urlOf(args[0]);
      if (isApi(url)) {
        const body = args[1] && typeof args[1].body === 'string' ? args[1].body : null;
        const op = operation(url, body);
        const read = wanted(url, op, body);
        note(op, read);
        if (read) {
          p.then((res) => res.clone().text())
            .then((text) => relayText(url, op, text))
            .catch(() => {});
        }
      }
    } catch (_) {}
    return p;
  };

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xbeUrl = urlOf(url);
    return nativeOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    try {
      const url = this.__xbeUrl;
      if (url && isApi(url)) {
        const body = typeof args[0] === 'string' ? args[0] : null;
        const op = operation(url, body);
        const read = wanted(url, op, body);
        note(op, read);
        if (read) {
          this.addEventListener('load', () => {
            try {
              if (this.responseType === 'json') relay(url, op, this.response);
              else relayText(url, op, this.responseText);
            } catch (_) {}
          });
        }
      }
    } catch (_) {}
    return nativeSend.apply(this, args);
  };
})();
