import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { TopBar } from '../components/TopBar.jsx'
import { Feed } from '../components/Feed.jsx'
import { MediaBoard, tilesOf } from '../components/MediaBoard.jsx'
import { PickBar } from '../components/PickBar.jsx'
import { neighbour, reveal } from '../lib/spatialNav.js'
import { copyImage, copyImages, downloadImages } from '../lib/imageActions.js'
import { Lightbox } from '../components/Lightbox.jsx'
import { Welcome } from '../components/Welcome.jsx'
import { importRows, loadRows, onRowsChanged, removeRow, rowsFrom } from '../lib/store.js'
import { index, search, topAuthors } from '../lib/search.js'
import { exportRows } from '../lib/export.js'
import {
  copyText, askPreviewAccess, dropPreviewAccess, hasPreviewAccess, openUrl, scrapeNow, scrapeStatus,
} from '../lib/browser.js'

/** One beat behind the field, so a fast typist causes one search and not eleven. */
function useDebounced(value, ms = 120) {
  const [held, setHeld] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setHeld(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return held
}

export function App() {
  const [rows, setRows] = useState(null)
  const [query, setQuery] = useState('')
  // The sort you clicked, or null for the default: best match while searching,
  // bookmark order otherwise. Picking Match and then clearing the search falls back to
  // bookmark order too, since there is nothing left to match.
  const [pickedSort, setPickedSort] = useState(null)
  // { items: [{ row, media }], at } while an image is open large.
  const [lightbox, setLightbox] = useState(null)
  // The selected card's id, or in the board the selected tile's `<post id>:<n>`.
  const [activeKey, setActiveKey] = useState(null)
  // The selection ring only shows while you are driving with the keys: with a mouse
  // you can see where you are, and a ring that follows clicks just looks stuck on.
  const [keyboard, setKeyboard] = useState(false)
  // Tiles picked on the board, kept across searches so a board can be gathered from
  // several of them.
  const [picked, setPicked] = useState(() => new Set())
  const [previews, setPreviews] = useState(false)
  const [scraping, setScraping] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [notice, setNotice] = useState(null)
  // 'posts' or 'media'. Remembered, because a board is something you come back to.
  const [view, setView] = useState(() => (localStorage.getItem('xbe_view') === 'media' ? 'media' : 'posts'))

  useEffect(() => {
    localStorage.setItem('xbe_view', view)
  }, [view])

  // A reload starts at the top. Chrome would otherwise restore the old scroll offset
  // into a page that is still drawing its first screenful, and land somewhere random.
  useEffect(() => {
    history.scrollRestoration = 'manual'
    window.scrollTo(0, 0)
  }, [])

  useEffect(() => {
    const mouse = () => setKeyboard(false)
    // pointerdown, not mousedown: picking on the board cancels the mouse events.
    window.addEventListener('pointerdown', mouse)
    return () => window.removeEventListener('pointerdown', mouse)
  }, [])

  const searchRef = useRef(null)
  const fileRef = useRef(null)

  // Debounced, then deferred: the field updates at once, and the work of drawing new
  // results runs at low priority, so React drops it the moment you type again instead
  // of finishing a render nobody will see.
  const debounced = useDeferredValue(useDebounced(query))

  const flash = useCallback((message) => {
    setNotice(message)
    setTimeout(() => setNotice(null), 2600)
  }, [])

  // The scraper writes to the same store this page reads, so there is nothing to sync:
  // a run in another tab simply appears here.
  useEffect(() => {
    loadRows().then(setRows)
    return onRowsChanged(setRows)
  }, [])

  useEffect(() => {
    hasPreviewAccess().then(setPreviews)
  }, [])

  // While a scrape is running, say so and keep saying how far along it is.
  useEffect(() => {
    let live = true
    const tick = async () => {
      const status = await scrapeStatus()
      if (live) setScraping(status?.running ? status.status : null)
    }
    tick()
    const timer = setInterval(tick, 1500)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])

  const entries = useMemo(() => index(rows ?? []), [rows])
  const searching = debounced.trim().length > 0
  const sort =
    pickedSort === 'relevance' && !searching ? 'saved' : pickedSort ?? (searching ? 'relevance' : 'saved')
  const { results, terms, total } = useMemo(
    () => search(entries, { query: debounced, sort, media: view === 'media' }),
    [entries, debounced, sort, view]
  )
  const resetKey = `${view}|${sort}|${debounced}`
  // In the board, count what the board would show for each handle.
  const authors = useMemo(
    () => topAuthors(view === 'media' ? (rows ?? []).filter((r) => r.media.length) : rows ?? []),
    [rows, view]
  )
  const activeRowId = activeKey?.split(':')[0] ?? null
  const active = useMemo(() => results.find((r) => r.id === activeRowId) ?? null, [results, activeRowId])

  // Whatever is on top is what you meant to be looking at, so the selection follows the
  // results rather than stranding you on a row no longer in them.
  useEffect(() => {
    const fits = active && (view === 'media') === activeKey.includes(':')
    if (results.length === 0) setActiveKey(null)
    else if (!fits) setActiveKey(view === 'media' ? `${results[0].id}:0` : results[0].id)
  }, [results, active, activeKey, view])

  const move = useCallback(
    (dir) => {
      setKeyboard(true)
      // A button clicked a moment ago would otherwise keep focus and grow a focus ring.
      if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur()
      const next = neighbour(activeKey, dir)
      if (!next) return
      setActiveKey(next)
      reveal(next)
    },
    [activeKey]
  )

  const rowsById = useMemo(() => new Map((rows ?? []).map((r) => [r.id, r])), [rows])
  const pickedTiles = useMemo(
    () =>
      [...picked]
        .map((key) => {
          const [id, n] = key.split(':')
          const row = rowsById.get(id)
          const media = row?.media[Number(n)]
          return media ? { key, row, media, index: Number(n) } : null
        })
        .filter(Boolean),
    [picked, rowsById]
  )

  /*
   * One picked photo goes on the clipboard as the image itself, so it pastes anywhere.
   * Several go as HTML (the clipboard holds one image at most), which pastes as images
   * into Docs, Notion and Figma.
   */
  const copyPicked = useCallback(() => {
    const only = pickedTiles.length === 1 && pickedTiles[0].media.type === 'photo'
    if (only) return copyImage(pickedTiles[0].media.url)
    return copyImages(pickedTiles.map((t) => (t.media.type === 'photo' ? t.media.url : t.row.url)))
  }, [pickedTiles])

  // Pick, unpick (`on` false) or toggle (`on` left out) a set of tiles.
  const pick = useCallback((keys, on) => {
    setPicked((prev) => {
      const next = new Set(prev)
      for (const key of keys) {
        if (on ?? !next.has(key)) next.add(key)
        else next.delete(key)
      }
      return next
    })
  }, [])

  const enlargeActive = useCallback(() => {
    if (!active?.media.length) return
    if (view === 'media') {
      const items = tilesOf(results)
      setLightbox({ items, at: items.findIndex((t) => t.key === activeKey) })
    } else {
      setLightbox({ items: active.media.map((media) => ({ row: active, media })), at: 0 })
    }
  }, [active, activeKey, results, view])

  /* ------------------------------------------------------------- previews */

  const togglePreviews = useCallback(async () => {
    if (previews) {
      await dropPreviewAccess()
      setPreviews(false)
      return flash('Link previews off.')
    }
    // Chrome only grants this from a real click, which is why it hangs off the button.
    const granted = await askPreviewAccess()
    setPreviews(granted)
    flash(granted ? 'Link previews on.' : 'Previews need permission to read linked pages.')
  }, [previews, flash])

  /* -------------------------------------------------------------- import */

  const readFile = useCallback(
    async (file) => {
      try {
        const parsed = JSON.parse(await file.text())
        const incoming = rowsFrom(parsed)
        if (!incoming.length) throw new Error('That file has no bookmarks in it.')
        const result = await importRows(incoming)
        setRows(await loadRows())
        flash(`Imported ${result.added} new, updated ${result.updated}.`)
      } catch (error) {
        flash(error.message)
      }
    },
    [flash]
  )

  useEffect(() => {
    const over = (e) => {
      e.preventDefault()
      setDragging(true)
    }
    const leave = (e) => {
      if (e.relatedTarget === null) setDragging(false)
    }
    const drop = (e) => {
      e.preventDefault()
      setDragging(false)
      const file = e.dataTransfer?.files?.[0]
      if (file) readFile(file)
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [readFile])

  /* ----------------------------------------------------------- shortcuts */

  useEffect(() => {
    const DIRS = { ArrowDown: 'down', ArrowUp: 'up', ArrowLeft: 'left', ArrowRight: 'right' }
    const onKey = (event) => {
      if (lightbox) return // it has its own keys
      const typing = event.target === searchRef.current
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey
      if (DIRS[event.key] && plain) {
        // In the search field ← → move the caret; ↑ ↓ still walk the results.
        if (typing && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return
        event.preventDefault()
        move(DIRS[event.key])
      } else if (event.key === 'Enter' && active) {
        // On the board the thing you are on is a picture, so Enter looks at it.
        if (view === 'media') enlargeActive()
        else openUrl(active.url)
      } else if (event.key === 'o' && !typing && active) {
        openUrl(active.url)
      } else if (event.key === ' ' && !typing) {
        event.preventDefault()
        enlargeActive()
      } else if (event.key === 'x' && !typing && view === 'media' && activeKey) {
        pick([activeKey])
      } else if (
        event.key === 'c' && (event.metaKey || event.ctrlKey) && !typing && view === 'media' &&
        picked.size && !window.getSelection()?.toString()
      ) {
        event.preventDefault()
        const n = picked.size
        copyPicked().then(
          () => flash(n === 1 ? 'Copied the image.' : `Copied ${n} images.`),
          () => flash('Could not copy those images.')
        )
      } else if (event.key === 'a' && (event.metaKey || event.ctrlKey) && !typing && view === 'media') {
        // Everything drawn so far, which is everything you have scrolled past.
        event.preventDefault()
        pick([...document.querySelectorAll('.tile[data-nav]')].map((el) => el.dataset.nav), true)
      } else if (event.key === 'Escape' && !typing) {
        if (picked.size) setPicked(new Set())
        else setKeyboard(false)
      } else if ((event.key === '/' || (event.key === 'f' && (event.metaKey || event.ctrlKey))) && !typing) {
        event.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, activeKey, move, lightbox, enlargeActive, pick, picked, view, copyPicked, flash])

  const onExport = useCallback(() => {
    if (!rows?.length) return flash('Nothing to export yet.')
    exportRows(rows, 'json')
    flash('Exported as JSON.')
  }, [rows, flash])

  const onRemove = useCallback(
    async (id) => {
      // Hand the selection to the neighbour before the row goes. Otherwise the rule
      // above — selection follows the results — finds the active row missing and
      // re-points it at results[0], and the feed scrolls to the top. Fine when a
      // search changed what is on screen; maddening when you deleted one card out
      // of a thousand and lost your place.
      const at = results.findIndex((r) => r.id === id)
      if (at !== -1) setActiveKey(results[at + 1]?.id ?? results[at - 1]?.id ?? null)

      await removeRow(id)
      setRows(await loadRows())
    },
    [results]
  )

  if (rows === null) return <div className="boot" />

  const picker = (
    <input
      ref={fileRef}
      type="file"
      accept="application/json,.json"
      hidden
      onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) readFile(file)
      }}
    />
  )

  if (rows.length === 0) {
    return (
      <>
        <Welcome onScrape={scrapeNow} onImport={() => fileRef.current?.click()} dragging={dragging} />
        {picker}
        {notice && <div className="notice">{notice}</div>}
      </>
    )
  }

  return (
    <div className={`shell${dragging ? ' is-dragging' : ''}${keyboard ? ' is-keyboard' : ''}`}>
      <TopBar
        query={query}
        onQuery={setQuery}
        sort={sort}
        onSort={setPickedSort}
        view={view}
        onView={setView}
        total={total}
        searching={searching}
        authors={authors}
        scraping={scraping}
        previews={previews}
        onTogglePreviews={togglePreviews}
        onScrape={scrapeNow}
        onImport={() => fileRef.current?.click()}
        onExport={onExport}
        searchRef={searchRef}
      />
      {view === 'media' ? (
        <MediaBoard
          results={results}
          activeKey={activeKey}
          picked={picked}
          onSelect={setActiveKey}
          onEnlarge={setLightbox}
          onPick={pick}
          resetKey={resetKey}
        />
      ) : (
        <Feed
          results={results}
          terms={terms}
          activeKey={activeKey}
          previews={previews}
          onSelect={setActiveKey}
          onRemove={onRemove}
          onEnlarge={setLightbox}
          resetKey={resetKey}
        />
      )}
      {lightbox && (
        <Lightbox items={lightbox.items} start={lightbox.at} onClose={() => setLightbox(null)} onNotice={flash} />
      )}
      {view === 'media' && pickedTiles.length > 0 && !lightbox && (
        <PickBar
          tiles={pickedTiles}
          onClear={() => setPicked(new Set())}
          onCopy={copyPicked}
          onDownload={() => {
            const photos = pickedTiles.filter((t) => t.media.type === 'photo')
            if (photos.length < pickedTiles.length) flash('Videos are skipped; saving the photos.')
            return downloadImages(photos)
          }}
          onCopyColour={(text) => copyText(text)}
        />
      )}
      {picker}
      {notice && (
        <div className={`notice${view === 'media' && pickedTiles.length && !lightbox ? ' is-raised' : ''}`}>
          {notice}
        </div>
      )}
    </div>
  )
}
