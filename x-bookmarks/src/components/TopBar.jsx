import { memo, useMemo } from 'react'
import { fromAuthors, toggleFrom } from '../lib/search.js'
import { SearchIcon, CloseIcon, ImportIcon, DownloadIcon, MediaIcon, RefreshIcon } from './Icons.jsx'

// Match only means something with a query, so it only shows up with one — last, so
// its arrival does not shove the others sideways.
const SORTS = [
  { id: 'saved', label: 'Saved', title: 'The order you bookmarked them' },
  { id: 'newest', label: 'Newest', title: 'Newest posts first' },
  { id: 'likes', label: 'Top', title: 'Most liked first' },
  { id: 'relevance', label: 'Match', title: 'Best match for your search', searchOnly: true },
]

const VIEWS = [
  { id: 'posts', label: 'Posts', title: 'Every bookmark, as cards' },
  { id: 'media', label: 'Media', title: 'Only photos and videos, as a board' },
]

function TopBarInner({
  query, onQuery, sort, onSort, view, onView, total, searching, authors, scraping,
  previews, onTogglePreviews, onScrape, onImport, onExport, searchRef,
}) {
  // The chips keep their order when one is clicked, so the one under the pointer is
  // still the one under the pointer. Only a handle that is filtered on but not in the
  // row (typed by hand, or past the top handles) is added, at the front.
  const chips = useMemo(() => {
    const on = new Set(fromAuthors(query))
    const row = authors.slice(0, 14)
    const shown = new Set(row.map((a) => a.author.toLowerCase()))
    const counts = new Map(authors.map((a) => [a.author.toLowerCase(), a]))
    const extra = [...on].filter((h) => !shown.has(h)).map((h) => counts.get(h) ?? { author: h, count: null })
    return [...extra, ...row].map((a) => ({ ...a, on: on.has(a.author.toLowerCase()) }))
  }, [authors, query])

  return (
    <header className="top">
      <div className="top-inner">
        <div className="search">
          <SearchIcon className="search-icon" size={16} />
          <input
            ref={searchRef}
            className="search-input"
            type="text"
            value={query}
            placeholder="Search bookmarks"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && onQuery('')}
          />
          {query && (
            <button type="button" className="search-clear" title="Clear" onClick={() => onQuery('')}>
              <CloseIcon size={12} />
            </button>
          )}
        </div>

        <div className="top-row">
          <div className="segmented" role="group" aria-label="View">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                className={`segment${view === v.id ? ' is-on' : ''}`}
                onClick={() => onView(v.id)}
                data-tip={v.title}
              >
                {v.label}
              </button>
            ))}
          </div>

          <span className="top-sep" aria-hidden="true" />

          <div className="segmented">
            {SORTS.filter((s) => searching || !s.searchOnly).map((s) => (
              <button
                key={s.id}
                type="button"
                className={`segment${sort === s.id ? ' is-on' : ''}`}
                onClick={() => onSort(s.id)}
                data-tip={s.title}
              >
                {s.label}
              </button>
            ))}
          </div>

          <span className="count">
            {total.toLocaleString()} {searching ? 'found' : view === 'media' ? 'with media' : 'bookmarks'}
          </span>

          {/* Live, because the scraper writes to the same store this page reads. */}
          {scraping && (
            <span className="live">
              <span className="live-dot" />
              {scraping}
            </span>
          )}

          <span className="top-actions">
            <button
              type="button"
              className={`icon-btn${previews ? ' is-on' : ''}`}
              onClick={onTogglePreviews}
              aria-label="Link previews"
              data-tip={previews ? 'Link previews: on' : 'Link previews: off'}
            >
              <MediaIcon size={15} />
            </button>
            <button type="button" className="icon-btn" onClick={onScrape} aria-label="Scrape" data-tip="Scrape new bookmarks from X">
              <RefreshIcon size={15} />
            </button>
            <button type="button" className="icon-btn" onClick={onImport} aria-label="Import" data-tip="Import a JSON file">
              <ImportIcon size={15} />
            </button>
            <button type="button" className="icon-btn" onClick={onExport} aria-label="Export" data-tip="Export as JSON">
              <DownloadIcon size={15} />
            </button>
          </span>
        </div>

        {/* The handles are the filter UI: a click adds `from:` to the query and a
            second click takes it out, so every way of narrowing the feed still lives
            in the one field, and a chip shows as on whenever its `from:` is there,
            typed or clicked. Always shown, so the header keeps its height. */}
        {chips.length > 0 && (
          <div className="chips">
            {chips.map((a) => (
              <button
                key={a.author}
                type="button"
                className={`chip${a.on ? ' is-on' : ''}`}
                aria-pressed={a.on}
                onClick={() => onQuery(toggleFrom(query, a.author))}
              >
                @{a.author}
                {a.count != null && <span className="chip-count">{a.count}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </header>
  )
}

export const TopBar = memo(TopBarInner)
