import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { profileFeed } from '../src/lib/export.js'

const source = name => fs.readFileSync(new URL(`../static/${name}.js`, import.meta.url), 'utf8')
const tweet = (id, author = 'alice') => ({
  rest_id: id,
  core: { user_results: { result: { core: { screen_name: author, name: 'Alice' } } } },
  legacy: { full_text: 'A post', extended_entities: { media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/image.jpg', ext_alt_text: 'A garden', original_info: { width: 1200, height: 800 } }] } },
  note_tweet: { note_tweet_results: { result: { text: 'The complete long post' } } },
})
const entry = (id, raw) => ({ entryId: `tweet-${id}`, content: { itemContent: { tweet_results: { result: raw } } } })

test('shared parser preserves full text, images, alt text and highest bitrate video', () => {
  const ctx = vm.createContext({})
  vm.runInContext(source('posts'), ctx)
  const raw = tweet('123')
  raw.legacy.extended_entities.media.push({ type: 'video', media_url_https: 'poster.jpg', video_info: { variants: [
    { content_type: 'video/mp4', bitrate: 10, url: 'low.mp4' },
    { content_type: 'video/mp4', bitrate: 20, url: 'high.mp4' },
  ] } })
  const row = ctx.XBEPosts.normalize(raw)
  assert.equal(row.text, 'The complete long post')
  assert.equal(row.media[0].alt, 'A garden')
  assert.equal(row.media[0].width, 1200)
  assert.equal(row.media[1].url, 'high.mp4')
  assert.equal(row.media[1].poster, 'poster.jpg')
})

test('website feed sorts IDs precisely and exposes a versioned images array', () => {
  const rows = [{ id: '9999999999999999998', media: [] }, { id: '9999999999999999999', text: 'Hello', media: [{ type: 'photo', url: 'image.jpg', alt: 'Garden' }, { type: 'video', url: 'video.mp4' }] }]
  const feed = profileFeed('alice', rows)
  assert.equal(feed.schema_version, 1)
  assert.equal(feed.posts[0].id, '9999999999999999999')
  assert.deepEqual(feed.posts[0].images, [{ url: 'image.jpg', alt: 'Garden', width: null, height: null }])
  assert.equal(rows[0].id, '9999999999999999998')
})

test('profile scraper buffers the first page, filters authors/reposts, deduplicates and saves separately', async () => {
  let onMessage, onNetwork
  const storage = {}
  const window = { addEventListener: (_type, fn) => { onNetwork = fn }, scrollTo() {} }
  const ctx = vm.createContext({
    window, location: { pathname: '/alice' },
    chrome: { storage: { local: {
      get: async key => ({ [key]: storage[key] }),
      set: async obj => { Object.assign(storage, structuredClone(obj)) },
    } }, runtime: { onMessage: { addListener: fn => { onMessage = fn } } } },
    setTimeout: () => 1,
  })
  vm.runInContext(source('posts'), ctx)
  vm.runInContext(source('profile'), ctx)
  const repost = tweet('3'); repost.legacy.retweeted_status_result = { result: tweet('7', 'bob') }
  const json = { entries: [entry('1', tweet('1')), entry('2', tweet('2', 'bob')), entry('3', repost), entry('1', tweet('1')),
    { entryId: 'profile-conversation-4', content: { items: [{ item: { itemContent: { tweet_results: { result: tweet('4') } } } }] } },
  ] }
  await onNetwork({ source: window, data: { __xbe: 'timeline', url: '/graphql/id/UserTweets?variables=x', json } })
  onMessage({ type: 'startProfile', handle: 'alice' }, {}, () => {})
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(Object.keys(storage['xbe_profile_posts:alice']).sort(), ['1', '4'])
  assert.equal(storage.xbe_bookmarks, undefined)
  let status
  onMessage({ type: 'profileStatus' }, {}, value => { status = value })
  assert.equal(status.running, true)
  assert.equal(status.count, 2)
  onMessage({ type: 'stopProfile' }, {}, () => {})
})

test('network tap routes profile and bookmark fetches but ignores other timelines', async () => {
  const messages = []
  const window = {
    location: { origin: 'https://x.com' }, postMessage: data => messages.push(data),
    fetch: async () => ({ clone: () => ({ text: async () => '{"data":{}}' }) }),
  }
  function XHR() {}
  XHR.prototype.open = function () {}
  XHR.prototype.send = function () {}
  const location = { href: 'https://x.com/i/history', origin: 'https://x.com' }
  const ctx = vm.createContext({ window, XMLHttpRequest: XHR, location, URL, console: { info() {} } })
  vm.runInContext(source('inject'), ctx)
  for (const op of ['Bookmarks', 'UserTweets', 'UserTweetsAndReplies', 'HomeTimeline', 'UserTweetsUnrelated', 'CreateBookmark']) {
    await window.fetch(`https://x.com/i/api/graphql/id/${op}?variables=x`)
  }
  // The rebuilt app: operation name in the query string, or in a POST body.
  await window.fetch('https://x.com/i/api/graphql?operationName=bookmarksTimelineQuery')
  await window.fetch('https://x.com/i/api/graphql', { method: 'POST', body: '{"operationName":"bookmarkTimelineQuery"}' })
  await window.fetch('https://x.com/i/api/graphql', { method: 'POST', body: '{"operationName":"exploreSidebarQuery"}' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(messages.map(m => m.op),
    ['Bookmarks', 'UserTweets', 'UserTweetsAndReplies', 'bookmarksTimelineQuery', 'bookmarkTimelineQuery'])
})

const flush = () => new Promise(resolve => setImmediate(resolve))

function pageHarness(storage, { failSave = false } = {}) {
  let onMessage, onNetwork
  const timers = []
  let visible = []
  const window = { addEventListener: (_type, fn) => { onNetwork = fn }, scrollTo() {} }
  const scroller = { scrollTop: 0, scrollHeight: 10000, clientHeight: 1000 }
  const document = { hidden: false, scrollingElement: scroller, querySelectorAll: () => visible }
  const ctx = vm.createContext({ window, document, location: { pathname: '/alice' },
    chrome: { storage: { local: {
      get: async key => ({ [key]: storage[key] }),
      set: async obj => {
        if (failSave) throw new Error('Storage unavailable')
        Object.assign(storage, structuredClone(obj))
      },
    } }, runtime: { onMessage: { addListener: fn => { onMessage = fn } } } },
    setTimeout: fn => { timers.push(fn); return timers.length },
  })
  vm.runInContext(source('posts'), ctx)
  vm.runInContext(source('profile'), ctx)
  return {
    document, scroller,
    visible: ids => { visible = ids.map(id => {
      const link = { getAttribute: () => `/alice/status/${id}` }
      const time = { closest: () => link, getAttribute: () => '2026-10-18T00:00:00.000Z' }
      return {
        querySelector: selector => selector === 'time' ? time : selector === '[data-testid="tweetText"]' ? { innerText: `Post ${id}`, querySelectorAll: () => [] } : null,
        querySelectorAll: () => [{ currentSrc: 'https://pbs.twimg.com/media/photo.jpg', alt: 'A garden', naturalWidth: 1200, naturalHeight: 800, closest: () => null }],
      }
    }) },
    message: msg => { let result; onMessage(msg, {}, value => { result = value }); return result },
    network: json => onNetwork({ source: window, data: { __xbe: 'timeline', url: '/graphql/id/UserTweets', json } }),
    tick: async () => { const next = timers.shift(); assert.ok(next, 'expected a pending scroll timer'); next(); await flush() },
  }
}

test('cached visible posts save without any network response, then survive stop and restart', async () => {
  const storage = {}
  const page = pageHarness(storage)
  page.visible(['10'])
  page.message({ type: 'startProfile', handle: 'alice' })
  await flush()
  assert.equal(storage['xbe_profile_posts:alice']['10'].text, 'Post 10')
  assert.equal(storage['xbe_profile_posts:alice']['10'].media[0].alt, 'A garden')
  await page.tick()
  assert.equal(page.scroller.scrollTop, 800, 'advance one viewport rather than jumping to bottom')
  page.visible(['9'])
  await page.tick()
  assert.deepEqual(Object.keys(storage['xbe_profile_posts:alice']).sort(), ['10', '9'])
  page.message({ type: 'stopProfile' })
  await page.tick()
  assert.match(storage['xbe_profile_posts:alice:status'].status, /Stopped — 2 posts saved/)
  const reopened = pageHarness(storage)
  reopened.visible(['8'])
  reopened.message({ type: 'startProfile', handle: 'alice' })
  await flush()
  assert.deepEqual(Object.keys(storage['xbe_profile_posts:alice']).sort(), ['10', '8', '9'])
})

test('network text upgrades page fallback and is not replaced by truncated visible text', async () => {
  const storage = {}
  const page = pageHarness(storage)
  page.visible(['10'])
  page.message({ type: 'startProfile', handle: 'alice' })
  await flush()
  await page.network({ entries: [entry('10', tweet('10'))] })
  await page.tick()
  assert.equal(storage['xbe_profile_posts:alice']['10'].text, 'The complete long post')
})

test('hidden tabs pause scrolling and storage failures report an error', async () => {
  const storage = {}
  const page = pageHarness(storage)
  page.visible(['10'])
  page.document.hidden = true
  page.message({ type: 'startProfile', handle: 'alice' })
  await flush()
  await page.tick()
  assert.equal(page.scroller.scrollTop, 0)
  assert.match(page.message({ type: 'profileStatus' }).status, /Paused/)
  const broken = pageHarness({}, { failSave: true })
  broken.visible(['11'])
  broken.message({ type: 'startProfile', handle: 'alice' })
  await flush()
  assert.equal(broken.message({ type: 'profileStatus' }).running, false)
  assert.match(broken.message({ type: 'profileStatus' }).status, /Could not save posts: Storage unavailable/)
})

// Trimmed from a real BookmarkTimeline response after X's Relay rebuild (Dec 2026):
// snake_case entry keys, and a `legacy` stub with the data moved to details/counts/etc.
test('parser reads the post-rebuild BookmarkTimeline shape', () => {
  const ctx = vm.createContext({})
  vm.runInContext(source('posts'), ctx)
  const json = { data: { bookmark_timeline_v2: { timeline: { instructions: [{ __typename: 'TimelineAddEntries', entries: [
    { entry_id: 'tweet-2130210666464354395', sort_index: '1884042626049677855', content: {
      __typename: 'TimelineTimelineItem', itemContent: { __typename: 'TimelineTweet', tweet_results: { rest_id: '2130210666464354395', result: {
        __typename: 'Tweet', rest_id: '2130210666464354395', id: 'VHdlZXQ6MjEzMDIxMDY2NjQ2NDM1NDM5NQ==',
        core: { user_results: { result: { __typename: 'User', avatar: { image_url: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg' }, core: { name: 'Adi', screen_name: 'paulieadi_' } } } },
        counts: { bookmark_count: 77, favorite_count: 60, quote_count: 0, reply_count: 14, retweet_count: 1 },
        details: { created_at_ms: 1796716774000, full_text: 'cha ching', display_text_range: [0, 9] },
        legacy: { conversation_id_str: '2130210666464354395', entities: { media: [{ expanded_url: 'https://x.com/paulieadi_/status/2130210666464354395/photo/1' }], urls: [{ expanded_url: 'https://gullyhire.in' }] }, lang: 'en' },
        media_entities2: [{ __typename: 'ApiMediaEntity', id_str: '2130210470280019968', type: 'photo', media_url_https: 'https://pbs.twimg.com/media/HZAH.jpg', original_info: { height: 1202, width: 1002 } }],
        url_entities: [{ expanded_url: 'https://gullyhire.in', url: 'https://t.co/x' }],
      } } } } },
    { entry_id: 'cursor-bottom-1883989012394135159', sort_index: '1883989012394135159', content: { __typename: 'TimelineTimelineCursor', cursor_type: 'Bottom', value: 'abc' } },
  ] }] } } } }
  const entries = []
  ctx.XBEPosts.walkEntries(json, entries)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].entryId, 'tweet-2130210666464354395')
  const row = ctx.XBEPosts.normalize(ctx.XBEPosts.findTweetResult(entries[0].content), entries[0].sortIndex)
  assert.equal(row.id, '2130210666464354395')
  assert.equal(row.sort_index, '1884042626049677855')
  assert.equal(row.author, 'paulieadi_')
  assert.equal(row.author_name, 'Adi')
  assert.equal(row.avatar, 'https://pbs.twimg.com/profile_images/1/a_400x400.jpg')
  assert.equal(row.text, 'cha ching')
  assert.equal(row.created_at, new Date(1796716774000).toISOString())
  assert.equal(row.likes, 60)
  assert.equal(row.bookmarks, 77)
  assert.equal(row.replies, 14)
  assert.equal(row.media.length, 1)
  assert.equal(row.media[0].url, 'https://pbs.twimg.com/media/HZAH.jpg')
  assert.equal(row.media[0].width, 1002)
  assert.deepEqual([...row.links], ['https://gullyhire.in'])
  assert.equal(row.url, 'https://x.com/paulieadi_/status/2130210666464354395')
})
