import { useEffect, useState } from 'react'

/**
 * How many columns of at least `min` px fit the element, and how wide each one is.
 * Returns a callback ref rather than reading a ref object: the board is not rendered
 * while a search has no results, and the observer has to start whenever it appears.
 */
export function useColumns(min, gap) {
  const [el, setEl] = useState(null)
  const [size, setSize] = useState({ columns: 3, width: min })
  useEffect(() => {
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      const total = entry.contentRect.width
      const columns = Math.max(1, Math.floor((total + gap) / (min + gap)))
      const width = (total - gap * (columns - 1)) / columns
      setSize((prev) => (prev.columns === columns && Math.abs(prev.width - width) < 8 ? prev : { columns, width }))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [el, min, gap])
  return [setEl, size]
}

/**
 * Masonry by hand: each item drops into the shortest column, by an estimated height.
 * Unlike CSS columns, drawing more items only adds to the bottom — what you are
 * looking at never jumps — and the order still reads left to right, top to bottom.
 * Unlike a grid, a short card does not leave a hole the height of its tallest
 * neighbour.
 */
export function layout(items, columns, heightOf) {
  const cols = Array.from({ length: columns }, () => ({ height: 0, items: [] }))
  for (const item of items) {
    const shortest = cols.reduce((a, b) => (b.height < a.height ? b : a))
    shortest.items.push(item)
    shortest.height += heightOf(item)
  }
  return cols
}

/** Height over width, clamped so one panorama or tall screenshot cannot run away. */
export function ratioOf(media) {
  const { width, height } = media
  return width && height ? Math.min(2.5, Math.max(0.4, height / width)) : 1
}
