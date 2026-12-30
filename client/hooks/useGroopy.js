import { useState, useEffect, useRef, useCallback, startTransition } from 'react';

/**
 * Fetch the list of photos for the current user.
 *
 * Re-fetches whenever any of the filter params change.
 * Cancels in-flight requests when params change mid-flight.
 *
 * @param {{ sort, page, perPage, groupId, text, retryKey }} params
 * @returns {{ photos, totalPages, loading, error }}
 */
export function usePhotos({ sort, page, perPage, groupId, text, retryKey = 0 }) {
  const [photos, setPhotos]           = useState([]);
  const [totalPages, setTotalPages]   = useState(1);
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState(null);
  const abortRef                      = useRef(null);

  useEffect(() => {
    // Cancel any previous in-flight request
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const params = new URLSearchParams({ sort, page, per_page: perPage });
    if (groupId && groupId !== 'all') params.set('group_id', groupId);
    if (text)                         params.set('text', text);

    setLoading(true);
    setError(null);

    fetch(`/api/photos?${params}`, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (data.stat === 'fail') {
          if (data.code === 401) {
            const base = window.location.port === '5173' ? 'http://localhost:3000' : '';
            window.location.href = `${base}/auth/flickr`;
            return;
          }
          // Preserve the error code so the UI can show a tailored message
          const err = new Error(data.message || 'Flickr API error');
          err.code = data.code;
          throw err;
        }
        setPhotos(data.photos?.photo ?? []);
        setTotalPages(data.photos?.pages ?? 1);
      })
      .catch((err) => {
        if (err.name === 'AbortError') return; // intentional cancellation
        setError({ message: err.message, code: err.code ?? null });
      })
      .finally(() => {
        setLoading(false);
      });

    return () => controller.abort();
  }, [sort, page, perPage, groupId, text, retryKey]);

  return { photos, totalPages, loading, error };
}

/**
 * Fetch pool contexts for all photos in small batches, so each tile's context
 * arrives (and its spinner clears) as soon as its own batch comes back.
 *
 * Batches go through a small worker pool: at most MAX_REQUESTS_IN_FLIGHT
 * requests are open at once, which caps how many Flickr calls one user can
 * have in progress.
 *   25  photos → 25 batches of 1
 *   100 photos → 100 batches of 1, 4 in flight at a time
 *
 * @param {string[]} photoIds
 * @returns {{ contexts: Record<string, {pool, set}>, loading: boolean }}
 */
const MAX_BATCH_SIZE = 1;
const MAX_REQUESTS_IN_FLIGHT = 4;

export function useContexts(photoIds) {
  const [contexts, setContexts] = useState({});
  const [loading, setLoading]   = useState(false);
  const abortRef                = useRef(null);

  useEffect(() => {
    if (!photoIds.length) {
      setContexts({});
      return;
    }

    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setContexts({});

    const batches = [];
    for (let i = 0; i < photoIds.length; i += MAX_BATCH_SIZE) {
      batches.push(photoIds.slice(i, i + MAX_BATCH_SIZE));
    }

    const queue = [...batches];
    let settled = 0;

    async function worker() {
      while (queue.length && !controller.signal.aborted) {
        const batch = queue.shift();
        try {
          const r = await fetch(`/api/contexts?ids=${batch.join(',')}`, { signal: controller.signal });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const data = await r.json();
          if (!controller.signal.aborted) {
            startTransition(() => {
              setContexts((prev) => ({ ...prev, ...data }));
            });
          }
        } catch (err) {
          // Non-fatal: a failed batch leaves its tiles unclassified
        } finally {
          settled++;
          if (settled === batches.length && !controller.signal.aborted) {
            setLoading(false);
          }
        }
      }
    }

    for (let w = 0; w < Math.min(MAX_REQUESTS_IN_FLIGHT, batches.length); w++) {
      worker();
    }

    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoIds.join(',')]);

  return { contexts, loading };
}

/**
 * Move a photo from one pool to another.
 * Returns an async function that can be called on demand.
 * Errors are stored as { code, message } objects so the UI can show
 * tailored messages for specific Flickr error codes.
 */
export function useMovePhoto() {
  const [pending, setPending] = useState({});
  const [errors, setErrors]   = useState({});

  const move = useCallback(async ({ photoId, fromPool, toPool }) => {
    setPending((p) => ({ ...p, [photoId]: true }));
    setErrors((e) => ({ ...e, [photoId]: null }));

    try {
      const r = await fetch('/api/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photo_id: photoId, from_pool: fromPool, to_pool: toPool }),
      });
      const data = await r.json();
      if (data.stat !== 'ok') {
        setErrors((e) => ({ ...e, [photoId]: { code: data.code ?? null, message: data.message || 'Move failed' } }));
        return { ok: false, data };
      }
      return { ok: true, data };
    } catch (err) {
      setErrors((e) => ({ ...e, [photoId]: { code: null, message: err.message } }));
      return { ok: false };
    } finally {
      setPending((p) => ({ ...p, [photoId]: false }));
    }
  }, []);

  return { move, pending, errors };
}

/**
 * Join all Groopy groups.
 */
export function useJoinGroups() {
  const [statuses, setStatuses] = useState({});

  const joinAll = useCallback(async (groups) => {
    // Reset all to 'pending'
    setStatuses(Object.fromEntries(groups.map((g) => [g.id, 'pending'])));

    await Promise.allSettled(
      groups.map((g) =>
        fetch('/api/group/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ group_id: g.id }),
        })
          .then((r) => r.json())
          .then((data) => {
            setStatuses((s) => ({ ...s, [g.id]: data.stat === 'ok' ? 'ok' : 'fail' }));
          })
          .catch(() => {
            setStatuses((s) => ({ ...s, [g.id]: 'error' }));
          })
      )
    );
  }, []);

  return { statuses, joinAll };
}

/**
 * Fetch the optional site message.
 */
export function useSiteMessage() {
  const [message, setMessage] = useState(null);

  useEffect(() => {
    fetch('/api/message')
      .then((r) => r.json())
      .then((d) => setMessage(d.message || null))
      .catch(() => {});
  }, []);

  return message;
}

/**
 * Read the logged-in user's basic info.
 */
export function useCurrentUser() {
  const [user, setUser]     = useState(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    fetch('/api/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        setUser(data);
        setChecked(true);
      })
      .catch(() => setChecked(true));
  }, []);

  return { user, checked };
}
