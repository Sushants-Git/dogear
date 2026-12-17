import { useEffect, useRef, useState } from 'react'

/*
 * A copy of every image you have looked at, kept in the extension's Cache Storage.
 *
 * The browser's own cache keeps X's images for a week. This keeps them for good, which
 * matters for two reasons: scrolling back through the library costs no network, and an
 * image X later takes down still shows here, because a cached copy is served first.
 *
 * Videos are not kept: they are too big, and their posters are what the feed shows.
 * X's image host answers with `access-control-allow-origin: *`, so reading the bytes
 * back needs no extra permission.
 */
const CACHE = 'dogear-images-v1'
const opening = typeof caches !== 'undefined' ? caches.open(CACHE) : Promise.reject(new Error('no Cache Storage'))
/*
 * Downloads wait in a line and run a few at a time, and the line only holds images
 * someone still wants. Scroll fast to the bottom and every tile you fly past asks for
 * its image; if they all kept their place, the ones now on screen would wait behind a
 * hundred you have left behind. So a tile that leaves the screen before its image
 * arrives steps out of the line, one that comes back goes to the front, and the front
 * is served first.
 */
const AT_ONCE = 6
const TIMEOUT = 20000
const jobs = new Map() // url → { promise, wants, waiting, go }
const line = []
let running = 0

function serveLine() {
  while (running < AT_ONCE && line.length) {
    const job = line.pop()
    job.waiting = false
    running++
    job.go()
  }
}

/** Wait for a free slot, at the front of the line. Resolves with a `done` to call after. */
function turn(job) {
  return new Promise((resolve) => {
    job.go = () =>
      resolve(() => {
        running--
        serveLine()
      })
    // Everyone who asked may have scrolled away while the cache was checked.
    if (job.wants > 0) {
      job.waiting = true
      line.push(job)
      serveLine()
    } else job.parked = true
  })
}

function toFront(job) {
  const at = line.indexOf(job)
  if (at !== -1) line.splice(at, 1)
  if (job.wants > 0) {
    line.push(job)
    serveLine()
  }
}

/** A fetch that gives up after TIMEOUT, so one stuck image never holds its slot forever. */
async function download(url) {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), TIMEOUT)
  try {
    const res = await fetch(url, { credentials: 'omit', signal: stop.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return new Response(await res.blob(), { headers: res.headers })
  } finally {
    clearTimeout(timer)
  }
}

/** Register interest in `url`. Returns the Blob promise and a `drop` to take the interest back. */
function want(url) {
  let job = jobs.get(url)
  if (job) {
    job.wants++
    if (job.waiting || job.parked) {
      job.parked = false
      job.waiting = true
      toFront(job)
    }
  } else {
    job = { wants: 1, waiting: false, parked: false }
    job.promise = (async () => {
      const cache = await opening
      const hit = await cache.match(url)
      if (hit) return hit.blob()
      const done = await turn(job)
      try {
        const res = await download(url)
        cache.put(url, res.clone()).catch(() => {})
        return res.blob()
      } finally {
        done()
      }
    })().finally(() => jobs.delete(url))
    jobs.set(url, job)
  }
  let dropped = false
  const drop = () => {
    if (dropped) return
    dropped = true
    job.wants--
    // Nobody is looking any more: out of the line until someone asks again.
    if (job.wants === 0 && job.waiting) {
      job.waiting = false
      job.parked = true
      const at = line.indexOf(job)
      if (at !== -1) line.splice(at, 1)
    }
  }
  return { promise: job.promise, drop }
}

/** A Blob for `url`, from the cache if it is there, else fetched and stored. For copying. */
export function load(url) {
  return want(url).promise
}

const cacheable = (url) => typeof url === 'string' && url.startsWith('https://pbs.twimg.com/')

/**
 * The `src` to use for an image: an object URL of the cached copy once it has been read,
 * nothing before the element is near the viewport, and the plain URL if caching fails,
 * so the browser gets its usual try and `onError` still fires on a dead image.
 */
export function useCachedSrc(url) {
  const [ref, near] = useNear('600px')
  const [src, setSrc] = useState(cacheable(url) ? null : url)
  const ready = src !== null

  useEffect(() => {
    if (!near || ready || !cacheable(url)) return
    let live = true
    const { promise, drop } = want(url)
    promise.then(
      (blob) => live && setSrc(URL.createObjectURL(blob)),
      () => live && setSrc(url)
    )
    return () => {
      live = false
      drop()
    }
  }, [near, ready, url])

  // The object URL lives as long as the element showing it.
  useEffect(() => () => src?.startsWith('blob:') && URL.revokeObjectURL(src), [src])

  return [ref, src ?? undefined]
}

/** Whether the element is within `margin` of the viewport right now. */
function useNear(margin) {
  const ref = useRef(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!ref.current) return
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: margin })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [margin])
  return [ref, near]
}

export const clearImageCache = () => caches.delete(CACHE)
