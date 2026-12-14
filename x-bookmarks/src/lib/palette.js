/*
 * The main colours of an image, by median cut: put every pixel in one box, keep
 * splitting the box with the widest spread of colour at its median, and average each
 * box at the end. Deterministic, so the same image always gives the same palette.
 */

const SIZE = 64

async function pixels(blob) {
  const bitmap = await createImageBitmap(blob, { resizeWidth: SIZE, resizeHeight: SIZE, resizeQuality: 'medium' })
  const canvas = new OffscreenCanvas(SIZE, SIZE)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  const { data } = ctx.getImageData(0, 0, SIZE, SIZE)
  const out = []
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue // transparent
    out.push([data[i], data[i + 1], data[i + 2]])
  }
  return out
}

function spread(box) {
  let best = 0
  let channel = 0
  for (let c = 0; c < 3; c++) {
    let lo = 255
    let hi = 0
    for (const p of box) {
      if (p[c] < lo) lo = p[c]
      if (p[c] > hi) hi = p[c]
    }
    if (hi - lo > best) {
      best = hi - lo
      channel = c
    }
  }
  return { range: best, channel }
}

const hex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

export function medianCut(px, count = 6) {
  if (!px.length) return []
  let boxes = [px]
  while (boxes.length < count * 2) {
    let pick = -1
    let widest = 0
    let channel = 0
    boxes.forEach((box, i) => {
      const s = spread(box)
      if (box.length > 1 && s.range > widest) {
        widest = s.range
        pick = i
        channel = s.channel
      }
    })
    if (pick === -1 || widest < 8) break
    const box = boxes[pick].slice().sort((a, b) => a[channel] - b[channel])
    const mid = box.length >> 1
    boxes.splice(pick, 1, box.slice(0, mid), box.slice(mid))
  }

  // Biggest areas first, then drop colours too close to one already kept.
  const colours = boxes
    .map((box) => ({
      rgb: [0, 1, 2].map((c) => box.reduce((s, p) => s + p[c], 0) / box.length),
      weight: box.length,
    }))
    .sort((a, b) => b.weight - a.weight)

  const kept = []
  for (const c of colours) {
    if (kept.every((k) => distance(k.rgb, c.rgb) > 28)) kept.push(c)
    if (kept.length === count) break
  }
  return kept.map((c) => hex(c.rgb))
}

/** Palette of one image or several (pooled, so a selection gets one shared palette). */
export async function paletteOf(blobs, count = 6) {
  const all = []
  for (const blob of [].concat(blobs)) {
    try {
      all.push(...(await pixels(blob)))
    } catch {
      // An image that will not decode just contributes nothing.
    }
  }
  return medianCut(all, count)
}
