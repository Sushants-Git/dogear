import { load } from './imageCache.js'

/*
 * Copying and saving images. Bytes come from the image cache, so this works for
 * anything already on screen and for images X has since taken down.
 */

async function asPng(blob) {
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  canvas.getContext('2d').drawImage(bitmap, 0, 0)
  bitmap.close()
  return canvas.convertToBlob({ type: 'image/png' })
}

/**
 * The clipboard takes PNG and nothing else. The promise is handed straight to
 * ClipboardItem so the write starts inside the click, as Chrome requires.
 */
export function copyImage(url) {
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': load(url).then(asPng) })])
}

/**
 * The clipboard holds one image at most, so several go as HTML — which pastes as
 * images into Docs, Notion, Gmail and Figma's paste — with the links as plain text for
 * everywhere else.
 */
export function copyImages(urls) {
  const html = urls.map((u) => `<img src="${u.replace(/"/g, '&quot;')}">`).join('\n')
  return navigator.clipboard.write([
    new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([urls.join('\n')], { type: 'text/plain' }),
    }),
  ])
}

const EXT = { 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }

/** Each one saved as `<author>-<post id>-<n>`, so a folder of them still says where they came from. */
export async function downloadImages(items) {
  for (const { row, media, index } of items) {
    const blob = await load(media.url)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${row.author}-${row.id}-${index + 1}.${EXT[blob.type] ?? 'jpg'}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }
}
