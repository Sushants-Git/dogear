import { useEffect, useState } from 'react'
import { useInView } from './useInView.js'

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
const pending = new Map()

/** A Blob for `url`, from the cache if it is there, else fetched and stored. */
export function load(url) {
  if (pending.has(url)) return pending.get(url)
  const job = (async () => {
    const cache = await opening
    let res = await cache.match(url)
    if (!res) {
      res = await fetch(url, { credentials: 'omit' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      await cache.put(url, res.clone())
    }
    return res.blob()
  })().finally(() => pending.delete(url))
  pending.set(url, job)
  return job
}

const cacheable = (url) => typeof url === 'string' && url.startsWith('https://pbs.twimg.com/')

/**
 * The `src` to use for an image: an object URL of the cached copy once it has been read,
 * nothing before the element is near the viewport, and the plain URL if caching fails,
 * so the browser gets its usual try and `onError` still fires on a dead image.
 */
export function useCachedSrc(url) {
  const [ref, inView] = useInView('600px')
  const [src, setSrc] = useState(cacheable(url) ? null : url)

  useEffect(() => {
    if (!inView || !cacheable(url)) return
    let objectUrl = null
    let live = true
    load(url).then(
      (blob) => {
        if (!live) return
        objectUrl = URL.createObjectURL(blob)
        setSrc(objectUrl)
      },
      () => live && setSrc(url)
    )
    return () => {
      live = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [inView, url])

  return [ref, src ?? undefined]
}

export const clearImageCache = () => caches.delete(CACHE)
