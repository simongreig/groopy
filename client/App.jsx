import { useState, useEffect, useMemo } from 'react';
import { GROOPY_GROUPS } from './lib/groups.js';
import { PER_PAGE_OPTIONS, DEFAULT_PER_PAGE } from './lib/pageSizes.js';
import Toolbar        from './components/Toolbar.jsx';
import PhotoGrid      from './components/PhotoGrid.jsx';
import Pagination     from './components/Pagination.jsx';
import SiteBanner     from './components/SiteBanner.jsx';
import GroupAddDialog from './components/GroupAddDialog.jsx';
import { AboutDialog, HelpDialog, ConfigDialog } from './components/Dialogs.jsx';
import {
  usePhotos,
  useContexts,
  useMovePhoto,
  useJoinGroups,
  useSiteMessage,
  useCurrentUser,
} from './hooks/useGroopy.js';

// ── Error card ────────────────────────────────────────────────────────────────

function ErrorCard({ error, onRetry }) {
  const isRateLimited = error?.code === 'rate_limited' ||
                        error?.message?.toLowerCase().includes('rate');

  return (
    <div className="flex flex-col items-center justify-center w-full py-16 px-6 gap-5 text-center">
      <div className="text-5xl">{isRateLimited ? '🚦' : '⚠️'}</div>
      <h2 className="text-white text-lg font-semibold">
        {isRateLimited
          ? "Flickr is asking us to slow down"
          : "Something went wrong"}
      </h2>
      <p className="text-white/60 text-sm max-w-sm leading-relaxed">
        {isRateLimited
          ? "Groopy has made too many requests to Flickr and is being limited. Please try again in an hour."
          : (error?.message || 'An unexpected error occurred. Please try again.')}
      </p>
      <button
        onClick={onRetry}
        className="mt-2 bg-[#3D8BD8] text-white px-5 py-2 rounded text-sm
                   hover:bg-[#3D8BD8]/80 transition-colors"
      >
        Try again
      </button>
    </div>
  );
}

// ── Persisted preferences ─────────────────────────────────────────────────────

function readPref(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function writePref(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

// ── URL-based search term ─────────────────────────────────────────────────────

function getInitialSearch() {
  // Support /keyword URLs like the original app
  const hash = window.location.hash.replace(/^#\/?/, '');
  if (hash) return decodeURIComponent(hash);
  const path = window.location.pathname.replace(/^\//, '');
  if (path && !path.startsWith('auth')) return decodeURIComponent(path);
  return '';
}

// ── App ───────────────────────────────────────────────────────────────────────

export default function App() {
  const { user, checked } = useCurrentUser();

  // Filters
  const [sort,    setSort]    = useState(readPref('groopy.sort', 'date-posted-desc'));
  const [groupId, setGroupId] = useState(readPref('groopy.group', 'all'));
  const [perPage, setPerPage] = useState(() => {
    const saved = readPref('groopy.perPage', DEFAULT_PER_PAGE);
    return PER_PAGE_OPTIONS.includes(saved) ? saved : DEFAULT_PER_PAGE;
  });
  const [search,  setSearch]  = useState(getInitialSearch);
  const [page,    setPage]    = useState(1);
  const [retryKey, setRetryKey] = useState(0);

  // Dialog state
  const [activeDialog, setActiveDialog] = useState(null);

  // Persist preferences
  useEffect(() => writePref('groopy.sort', sort), [sort]);
  useEffect(() => writePref('groopy.group', groupId), [groupId]);
  useEffect(() => writePref('groopy.perPage', perPage), [perPage]);

  // Reset to page 1 whenever a filter changes
  useEffect(() => { setPage(1); }, [sort, groupId, perPage, search]);

  // Sync search term into the URL hash
  useEffect(() => {
    const next = search ? `#/${encodeURIComponent(search)}` : '/';
    if (window.location.hash !== `#/${encodeURIComponent(search)}`) {
      window.history.replaceState(null, '', next);
    }
  }, [search]);

  // ── Data fetching ───────────────────────────────────────────────────────────

  const { photos, totalPages, loading: photosLoading, error: photosError } =
    usePhotos({ sort, page, perPage, groupId, text: search, retryKey });

  const photoIds = useMemo(() => photos.map((p) => p.id), [photos]);

  const { contexts: fetchedContexts, loading: contextsLoading } = useContexts(photoIds);

  // Local copy so we can patch it optimistically after a move
  const [contexts, setContexts] = useState({});
  useEffect(() => { setContexts(fetchedContexts); }, [fetchedContexts]);

  const { move, pending, errors: moveErrors } = useMovePhoto();

  const { statuses: groupStatuses, joinAll } = useJoinGroups();

  const siteMessage = useSiteMessage();

  // ── Handlers ────────────────────────────────────────────────────────────────

  async function handleMove({ photoId, fromPool, toPool }) {
    const result = await move({ photoId, fromPool, toPool });
    if (result.ok) {
      // Optimistically patch local context so the tile re-classifies immediately
      setContexts((prev) => {
        const current = prev[photoId] ?? { pool: [], set: [] };
        const newPools = current.pool
          .filter((p) => p.id !== fromPool)
          .concat(toPool ? [{ id: toPool }] : []);
        return { ...prev, [photoId]: { ...current, pool: newPools } };
      });
    }
  }

  function handleAddToGroups() {
    joinAll(GROOPY_GROUPS);
    setActiveDialog('groupadd');
  }

  // ── Redirect to login if not authenticated ──────────────────────────────────

  // In dev, Vite runs on 5173 and proxies API calls to Express on 3000.
  // But full-page navigations (like OAuth redirects) bypass the Vite proxy,
  // so we send the browser directly to the Express server for /auth routes.
  const authBase = window.location.port === '5173'
    ? 'http://localhost:3000'
    : '';

  if (checked && !user) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-[#1a1a1a] gap-6">
        <img src="/groopy.png" alt="Groopy" className="h-16" />
        <p className="text-white/60 text-sm">Sign in with your Flickr account to get started.</p>
        <a
          href={`${authBase}/auth/flickr`}
          className="bg-[#3D8BD8] text-white px-6 py-2.5 rounded text-sm
                     hover:bg-[#3D8BD8]/80 transition-colors"
        >
          Sign in with Flickr
        </a>
      </div>
    );
  }

  if (!checked) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <img src="/spinner.gif" alt="Loading…" width={50} height={50} />
      </div>
    );
  }

  // ── Main UI ─────────────────────────────────────────────────────────────────

  const hasBanner = !!siteMessage;

  return (
    <>
      <Toolbar
        sort={sort}           onSortChange={setSort}
        groupId={groupId}     onGroupChange={(id) => { setGroupId(id); setPage(1); }}
        perPage={perPage}     onPerPageChange={setPerPage}
        search={search}       onSearchChange={setSearch}
        onOpenDialog={setActiveDialog}
        onAddToGroups={handleAddToGroups}
      />

      <SiteBanner message={siteMessage} />

      <main
        className="w-full px-0"
        style={{ paddingTop: hasBanner ? '82px' : '50px' }}
      >
        {photosError && (
          <ErrorCard error={photosError} onRetry={() => setRetryKey((k) => k + 1)} />
        )}

        <PhotoGrid
          photos={photos}
          contexts={contexts}
          groupId={groupId}
          pending={pending}
          errors={moveErrors}
          onMove={handleMove}
          loading={photosLoading || (!photos.length && contextsLoading)}
        />

        {/* Spacer so last row isn't hidden behind the fixed footer */}
        <div className="h-24" />
      </main>

      {/* Fixed footer — same glass effect as the navbar */}
      <footer className="fixed bottom-0 left-0 right-0 z-50 navbar-glass
                         flex flex-col items-center justify-center gap-1 py-2">
        <Pagination page={page} totalPages={totalPages} onChange={setPage} />
        <p className="text-xs text-white/40 pb-1">
          <a
            href="https://paypal.me/SimonGreig"
            target="_blank"
            rel="noreferrer"
            className="hover:text-white/70 transition-colors"
          >
            ☕ Buy me a coffee
          </a>
          {' '}to help support the costs of running this site!
        </p>
      </footer>

      {/* Dialogs */}
      {activeDialog === 'about'    && <AboutDialog onClose={() => setActiveDialog(null)} />}
      {activeDialog === 'help'     && <HelpDialog  onClose={() => setActiveDialog(null)} />}
      {activeDialog === 'config'   && (
        <ConfigDialog
          perPage={perPage}
          onPerPageChange={setPerPage}
          onClose={() => setActiveDialog(null)}
        />
      )}
      {activeDialog === 'groupadd' && (
        <GroupAddDialog
          statuses={groupStatuses}
          onClose={() => setActiveDialog(null)}
        />
      )}
    </>
  );
}
