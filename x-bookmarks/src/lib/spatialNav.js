/*
 * Arrow keys for columns of uneven height.
 *
 * ←→ go back and forward through everything in order, like flicking through a
 * gallery: they never stop at the end of a row. ↑↓ go by what is on screen, straight
 * up or down the column you are in, since "the next result" is rarely the card
 * underneath.
 *
 * Every navigable element carries `data-nav="<key>"` and `data-order="<n>"`.
 */

const center = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })

export function neighbour(fromKey, dir) {
  const els = [...document.querySelectorAll('[data-nav]')]
  const from = els.find((el) => el.dataset.nav === fromKey)
  if (!from) return els[0]?.dataset.nav ?? null

  if (dir === 'left' || dir === 'right') {
    const want = Number(from.dataset.order) + (dir === 'right' ? 1 : -1)
    return els.find((el) => Number(el.dataset.order) === want)?.dataset.nav ?? null
  }

  const a = from.getBoundingClientRect()
  const ac = center(a)
  let best = null
  let bestScore = Infinity

  for (const el of els) {
    if (el === from) continue
    const b = el.getBoundingClientRect()
    const bc = center(b)

    const gap = dir === 'down' ? b.top - a.bottom : a.top - b.bottom
    if (gap < -4) continue
    // Same column first, by a wide margin; nearest in it next.
    const score = Math.abs(bc.x - ac.x) * 20 + gap

    if (score < bestScore) {
      bestScore = score
      best = el
    }
  }
  return best?.dataset.nav ?? null
}

/**
 * Scroll just enough to show the element, clear of the sticky header. Instant, so a
 * held arrow key keeps up instead of queueing animations.
 */
export function reveal(key) {
  const el = document.querySelector(`[data-nav="${CSS.escape(key)}"]`)
  if (!el) return
  const top = (document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0) + 12
  const r = el.getBoundingClientRect()
  const bottom = window.innerHeight - 16
  if (r.top < top) window.scrollBy({ top: r.top - top, behavior: 'instant' })
  else if (r.bottom > bottom) {
    // A card taller than the window shows its top, not its bottom.
    const by = Math.min(r.bottom - bottom, r.top - top)
    window.scrollBy({ top: by, behavior: 'instant' })
  }
}
