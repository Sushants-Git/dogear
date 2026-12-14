import { useEffect, useRef, useState } from 'react'

const PAGE = 36

/**
 * How many of `count` items to actually render. Mounting every result of a search in
 * one go — each with images, maybe a video, maybe link cards — is what made typing
 * stutter. So the first screenful renders now and the rest follow as a sentinel below
 * the list nears the viewport.
 *
 * The window resets when `resetKey` changes (a new query, sort or mode), not when the
 * results array does: deleting one card deep in the list must not collapse everything
 * above it and lose your place. And it always reaches past `activeIndex`, so arrowing
 * down never selects a card that was not drawn.
 */
export function useProgressive(count, resetKey, activeIndex = -1) {
  const [shown, setShown] = useState(PAGE)
  const [key, setKey] = useState(resetKey)
  if (key !== resetKey) {
    setKey(resetKey)
    setShown(PAGE)
  }

  const limit = Math.min(count, Math.max(shown, activeIndex + 1 + PAGE / 2))
  const sentinelRef = useRef(null)

  // Re-created after each growth: a fresh observer reports straight away if the
  // sentinel is still on screen, so a tall window fills itself without a scroll.
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || limit >= count) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setShown(limit + PAGE)
      },
      { rootMargin: '1200px 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [limit, count])

  return [limit, sentinelRef]
}
