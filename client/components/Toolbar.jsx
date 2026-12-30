import { useState, useRef, useEffect } from 'react';
import { Dropdown, DropdownItem } from './Dropdown.jsx';
import { GROOPY_GROUPS } from '../lib/groups.js';

const SORT_OPTIONS = [
  { api: 'date-posted-desc', label: 'Most Recently Posted' },
  { api: 'date-posted-asc',  label: 'Least Recently Posted' },
  { api: 'date-taken-desc',  label: 'Most Recently Taken' },
  { api: 'date-taken-asc',   label: 'Least Recently Taken' },
  { api: 'interestingness-desc', label: 'Most Interesting' },
  { api: 'interestingness-asc',  label: 'Least Interesting' },
  { api: 'relevance',        label: 'Relevance' },
];

const PER_PAGE_OPTIONS = ['25', '50', '75', '100', '150', '200', '300', '400', '500'];

const GROUP_OPTIONS = [
  { id: 'all', label: 'All Photos' },
  ...GROOPY_GROUPS.map((g) => ({ id: g.id, label: `Views: ${g.threshold.toLocaleString()}` })),
];

/**
 * Top navigation bar.
 *
 * Desktop (≥640px): hamburger · logo · sort · group · per-page · [search]
 * Mobile  (<640px):  hamburger (contains all controls) · logo · [search]
 */
export default function Toolbar({
  sort, onSortChange,
  groupId, onGroupChange,
  perPage, onPerPageChange,
  search, onSearchChange,
  onOpenDialog,
  onAddToGroups,
}) {
  const [searchDraft, setSearchDraft] = useState(search);
  const debounceRef = useRef(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuRef = useRef(null);

  function handleSearchInput(e) {
    const val = e.target.value;
    setSearchDraft(val);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => onSearchChange(val), 600);
  }

  // Close mobile menu on outside click
  useEffect(() => {
    function handleClick(e) {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target)) {
        setMobileMenuOpen(false);
      }
    }
    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, []);

  const currentSort  = SORT_OPTIONS.find((o) => o.api === sort)  ?? SORT_OPTIONS[0];
  const currentGroup = GROUP_OPTIONS.find((o) => o.id === groupId) ?? GROUP_OPTIONS[0];

  // ── Mobile menu panel ───────────────────────────────────────────────────────

  const MobileMenu = () => (
    <div className="navbar-glass-panel absolute top-[50px] left-0 right-0 z-50 border-t border-white/10 pb-2 max-h-[80vh] overflow-y-auto">

      {/* Search */}
      <div className="flex items-center bg-white/10 rounded mx-3 mt-2 mb-1">
        <input
          type="search"
          value={searchDraft}
          onChange={handleSearchInput}
          placeholder="Keywords or tags…"
          className="flex-1 h-9 px-3 bg-transparent text-white text-sm outline-none placeholder:text-white/40"
          aria-label="Search photos"
        />
        <span className="text-white/50 pr-2 text-sm">🔍</span>
      </div>

      {/* Sort */}
      <p className="text-white/40 text-[10px] uppercase tracking-widest px-4 pt-2 pb-0.5">Sort</p>
      {SORT_OPTIONS.map((o) => (
        <button key={o.api} type="button"
          onClick={() => { onSortChange(o.api); setMobileMenuOpen(false); }}
          className={`w-full text-left px-4 py-1.5 text-sm
            ${o.api === sort ? 'text-white font-semibold' : 'text-white/70 hover:text-white'}`}>
          {o.label}
        </button>
      ))}

      {/* Group */}
      <p className="text-white/40 text-[10px] uppercase tracking-widest px-4 pt-3 pb-0.5">Filter by Group</p>
      {GROUP_OPTIONS.map((o) => (
        <button key={o.id} type="button"
          onClick={() => { onGroupChange(o.id); setMobileMenuOpen(false); }}
          className={`w-full text-left px-4 py-1 text-sm
            ${o.id === groupId ? 'text-white font-semibold' : 'text-white/70 hover:text-white'}`}>
          {o.label}
        </button>
      ))}

      {/* Per page */}
      <p className="text-white/40 text-[10px] uppercase tracking-widest px-4 pt-3 pb-0.5">Per Page</p>
      <div className="flex flex-wrap gap-2 px-4 pb-1">
        {PER_PAGE_OPTIONS.map((n) => (
          <button key={n} type="button"
            onClick={() => { onPerPageChange(n); setMobileMenuOpen(false); }}
            className={`px-3 py-1 rounded text-sm border
              ${n === perPage
                ? 'bg-white text-black border-white'
                : 'text-white/70 border-white/20 hover:border-white/60'}`}>
            {n}
          </button>
        ))}
      </div>

      {/* Actions */}
      <div className="border-t border-white/10 mt-2 pt-2">
        <button type="button" onClick={() => { onOpenDialog('about'); setMobileMenuOpen(false); }}
          className="w-full text-left px-4 py-1.5 text-sm text-white/70 hover:text-white">
          ℹ️ About
        </button>
        <button type="button" onClick={() => { onOpenDialog('help'); setMobileMenuOpen(false); }}
          className="w-full text-left px-4 py-1.5 text-sm text-white/70 hover:text-white">
          🆘 Help
        </button>
        <button type="button" onClick={() => { onAddToGroups(); setMobileMenuOpen(false); }}
          className="w-full text-left px-4 py-1.5 text-sm text-white/70 hover:text-white">
          ➕ Add Me to All Groups
        </button>
        <button type="button" onClick={() => { onOpenDialog('config'); setMobileMenuOpen(false); }}
          className="w-full text-left px-4 py-1.5 text-sm text-white/70 hover:text-white">
          ⚙️ Advanced Settings
        </button>
        <a href="https://www.flickr.com/photos/xrrr" target="_blank" rel="noreferrer"
          className="block px-4 py-1.5 text-sm text-white/70 hover:text-white">
          👤 Built by Simon Greig
        </a>
      </div>
    </div>
  );

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <nav className="fixed top-0 left-0 right-0 h-[50px] z-50 navbar-glass" ref={mobileMenuRef}>
      <div className="w-full h-full flex items-center px-2 gap-1">

        {/* ── Mobile: hamburger opens full panel ── */}
        <button
          type="button"
          className="sm:hidden flex items-center justify-center w-10 h-[50px] text-white"
          onClick={(e) => { e.stopPropagation(); setMobileMenuOpen((o) => !o); }}
          aria-label="Menu"
          aria-expanded={mobileMenuOpen}
        >
          <HamburgerIcon />
        </button>

        {/* ── Desktop: hamburger dropdown ── */}
        <div className="hidden sm:block">
          <Dropdown label={<HamburgerIcon />}>
            <DropdownItem onClick={() => onOpenDialog('about')}>
              <span className="inline-block w-6 text-center">ℹ️</span> About
            </DropdownItem>
            <DropdownItem onClick={() => onOpenDialog('help')}>
              <span className="inline-block w-6 text-center">🆘</span> Help
            </DropdownItem>
            <li className="border-t border-white/10 my-1" />
            <DropdownItem onClick={onAddToGroups}>
              <span className="inline-block w-6 text-center">➕</span> Add Me to All Groups
            </DropdownItem>
            <DropdownItem onClick={() => onOpenDialog('config')}>
              <span className="inline-block w-6 text-center">⚙️</span> Advanced Settings
            </DropdownItem>
            <li className="border-t border-white/10 my-1" />
            <li>
              <a href="https://www.flickr.com/photos/xrrr" target="_blank" rel="noreferrer"
                className="flex items-center gap-1 px-4 py-1.5 text-sm text-white/80 hover:bg-white/10 hover:text-white">
                <span className="inline-block w-6 text-center">👤</span> Built by Simon Greig
              </a>
            </li>
          </Dropdown>
        </div>

        {/* Logo */}
        <a href="/" className="flex items-center h-[50px] px-2 shrink-0">
          <img src="/groopy.png" alt="Groopy" className="h-[40px]" />
        </a>

        {/* ── Desktop-only controls ── */}
        <div className="hidden sm:flex items-center gap-1 flex-1">

          {/* Sort */}
          <Dropdown label={currentSort.label}>
            {SORT_OPTIONS.map((o) => (
              <DropdownItem key={o.api} onClick={() => onSortChange(o.api)}>
                {o.label}
              </DropdownItem>
            ))}
          </Dropdown>

          {/* Group filter */}
          <Dropdown label={currentGroup.label}>
            {GROUP_OPTIONS.map((o) => (
              <DropdownItem key={o.id} onClick={() => onGroupChange(o.id)}>
                {o.label}
              </DropdownItem>
            ))}
          </Dropdown>

          {/* Per page */}
          <Dropdown label={`${perPage} / page`}>
            {PER_PAGE_OPTIONS.map((n) => (
              <DropdownItem key={n} onClick={() => onPerPageChange(n)}>
                {n}
              </DropdownItem>
            ))}
          </Dropdown>

          {/* Search — pushed to the right edge */}
          <div className="ml-auto flex items-center bg-white/10 rounded">
            <input
              type="search"
              value={searchDraft}
              onChange={handleSearchInput}
              placeholder="Keywords or tags…"
              className="w-48 h-8 px-3 bg-transparent text-white text-sm outline-none placeholder:text-white/40"
              aria-label="Search photos"
            />
            <span className="text-white/50 pr-2 text-sm">🔍</span>
          </div>
        </div>

        {/* Mobile: search box always visible next to logo */}
        <div className="sm:hidden ml-auto flex items-center bg-white/10 rounded">
          <input
            type="search"
            value={searchDraft}
            onChange={handleSearchInput}
            placeholder="Search…"
            className="w-32 h-8 px-2 bg-transparent text-white text-sm outline-none placeholder:text-white/40"
            aria-label="Search photos"
          />
          <span className="text-white/50 pr-1 text-sm">🔍</span>
        </div>

      </div>

      {/* Mobile slide-down menu */}
      {mobileMenuOpen && <MobileMenu />}
    </nav>
  );
}

function HamburgerIcon() {
  return (
    <svg className="w-5 h-5 fill-white" viewBox="0 0 24 24">
      <path d="M3 6h18v2H3V6zm0 5h18v2H3v-2zm0 5h18v2H3v-2z" />
    </svg>
  );
}
