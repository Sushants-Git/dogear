// Profile posts stay separate from the bookmark library. Only X's own responses
// are read; replies/reposts from other accounts never become website content.
(() => {
  const KEY = 'xbe_profile_posts';
  const { walkEntries, findTweetResult, normalize } = globalThis.XBEPosts;
  const profile = () => {
    const match = location.pathname.match(/^\/([a-zA-Z0-9_]{1,15})(?:\/(?:with_replies))?\/?$/);
    return match ? match[1].toLowerCase() : null;
  };
  let running = false;
  let account = null;
  let status = 'Ready to scrape profile posts.';
  let error = false;
  let stopped = false;
  let seen = new Set();
  const buffer = new Map();
  let posts = {};
  let saveQueue = Promise.resolve();
  let responses = 0;
  // Each account has its own storage key, so simultaneous account scrapes cannot
  // overwrite one another's data. Hydration finishes before the first write.
  let ready = Promise.resolve();
  const key = () => `${KEY}:${account}`;
  const persist = () => {
    const storageKey = key();
    const snapshot = { ...posts };
    const progress = { account, status, count: Object.keys(snapshot).length, updated_at: new Date().toISOString() };
    // Serialize snapshots: a slow older write must never replace newer progress.
    saveQueue = saveQueue.catch(() => {}).then(() => chrome.storage.local.set({
      [storageKey]: snapshot, [`${storageKey}:status`]: progress,
    }));
    return saveQueue;
  };

  // The page may already have loaded/cached its timeline before a run starts, or
  // X may change its network response. Read visible posts as a fallback before
  // each scroll, while they still exist in X's virtualized DOM.
  function collectVisible() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      const time = article.querySelector('time');
      const permalink = time?.closest('a[href*="/status/"]');
      const match = permalink?.getAttribute('href')?.match(/\/([a-zA-Z0-9_]+)\/status\/(\d+)/);
      if (!match || match[1].toLowerCase() !== account) continue;
      if (/reposted|retweeted/i.test(article.querySelector('[data-testid="socialContext"]')?.textContent || '')) continue;
      const id = match[2];
      seen.add(id);
      if (posts[id] && posts[id].data_source !== 'page') continue;
      const media = [];
      for (const img of article.querySelectorAll('[data-testid="tweetPhoto"] img')) {
        const photoLink = img.closest('a[href*="/status/"]');
        if (photoLink && !photoLink.getAttribute('href')?.includes(`/status/${id}/`)) continue;
        const src = img.currentSrc || img.src;
        if (!/^https:\/\//.test(src || '')) continue;
        media.push({ type: 'photo', url: src, alt: img.alt || '', width: img.naturalWidth || null, height: img.naturalHeight || null, poster: null });
      }
      const textNode = article.querySelector('[data-testid="tweetText"]');
      const text = textNode?.innerText || textNode?.textContent || '';
      const links = textNode ? [...textNode.querySelectorAll('a[href]')].map(a => a.href).filter(url => /^https?:/.test(url)) : [];
      posts[id] = {
        ...posts[id], id, url: `https://x.com/${account}/status/${id}`,
        author: account, author_name: article.querySelector('[data-testid="User-Name"]')?.textContent || account,
        created_at: time.getAttribute('datetime'), text, media, links,
        data_source: 'page', text_truncated: !!article.querySelector('[data-testid="tweet-text-show-more-link"]'),
        scraped_at: new Date().toISOString(),
      };
    }
  }

  function collect(json, handle) {
    const entries = [];
    walkEntries(json, entries);
    for (const entry of entries) {
      // Includes pinned posts and conversation modules as well as tweet entries.
      if (/promoted/i.test(entry.entryId)) continue;
      const items = entry.content.items || [{ item: entry.content }];
      for (const item of items) {
        const raw = findTweetResult(item);
        if (!raw) continue;
        const tweet = raw.tweet || raw;
        if (tweet.legacy?.retweeted_status_result || tweet.retweeted_status_result) continue;
        const row = normalize(raw);
        if (!row || row.author.toLowerCase() !== handle) continue;
        buffer.set(row.id, row);
        if (running && account === handle) {
          seen.add(row.id);
          posts[row.id] = row;
        }
      }
    }
  }

  window.addEventListener('message', async (event) => {
    const d = event.data;
    if (event.source !== window || d?.__xbe !== 'timeline' ||
        !/\/(UserTweets|UserTweetsAndReplies)(?:[/?#]|$)/.test(d.url || '')) return;
    const handle = profile();
    if (!handle) return;
    if (d.json?.errors?.length && !d.json.data) {
      if (running) { error = true; status = 'X returned an error. Collected posts are saved; try again later.'; }
      return;
    }
    try {
      await ready;
      responses++;
      collect(d.json, handle);
      if (running) await persist();
    } catch (err) {
      error = true;
      status = `Could not save posts: ${err.message}. Keep this tab open and retry.`;
    }
  });

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  async function start(handle) {
    if (running) return;
    if (profile() !== handle) { status = 'Open the account’s Posts tab first.'; return; }
    account = handle;
    running = true;
    error = false;
    stopped = false;
    seen = new Set();
    status = 'Starting profile scrape…';
    ready = chrome.storage.local.get(key()).then(got => { posts = got[key()] || {}; });
    try {
      await ready;
      for (const row of buffer.values()) {
        if (row.author.toLowerCase() !== account) continue;
        seen.add(row.id);
        posts[row.id] = row;
      }
      collectVisible();
      await persist();
      window.scrollTo(0, 0);
      await sleep(600);
      let last = seen.size;
      let idle = 0;
      while (running && !stopped && !error && profile() === account) {
        const el = document.scrollingElement || document.documentElement;
        if (document.hidden) {
          status = 'Paused — bring this X tab to the front to continue.';
          await sleep(1400);
          continue;
        }
        collectVisible();
        await persist();
        // Advance by a viewport so virtualized posts get captured before removal.
        el.scrollTop = Math.min(el.scrollHeight, el.scrollTop + Math.max(400, el.clientHeight * 0.8));
        await sleep(1400);
        if (!running || stopped || error) break;
        collectVisible();
        await persist();
        idle = seen.size > last ? 0 : idle + 1;
        last = seen.size;
        status = `${Object.keys(posts).length} posts saved — checking for more (${idle}/30)`;
        const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 200;
        if ((idle >= 30 && atBottom) || idle >= 60) break;
        if (idle % 3 === 0 && idle) {
          el.scrollTop = el.scrollHeight - el.clientHeight * 2;
          await sleep(400);
        }
      }
      collectVisible();
      if (!error) status = `${stopped ? 'Stopped' : 'Finished'} — ${Object.keys(posts).length} posts saved. Download JSON in Dogear. X may only expose part of your history.`;
      if (!Object.keys(posts).length && !error) status = `No posts captured. Reload this X profile and retry. ${responses} timeline responses detected.`;
      await persist();
    } catch (err) {
      status = `Could not save posts: ${err.message}. Keep this tab open and retry.`;
    } finally { running = false; }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (msg.type === 'profileStatus') {
      respond({ running, status, account, count: Object.keys(posts).length });
    } else if (msg.type === 'startProfile') {
      start(msg.handle);
      respond({ ok: true });
    } else if (msg.type === 'stopProfile') {
      stopped = true;
      status = 'Stopping — saving collected posts…';
      respond({ ok: true });
    }
  });
})();
