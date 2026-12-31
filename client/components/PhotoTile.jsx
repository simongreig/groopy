import { useState, useEffect, useRef } from 'react';
import { classifyPhoto } from '../lib/groups.js';

/**
 * Returns [visible, fading] for a boolean that can turn off.
 * While fading, the caller keeps the element in the DOM at opacity 0 so
 * the CSS transition plays, then removes it after `duration` ms.
 */
function useFade(active, duration = 1000) {
  const [visible, setVisible] = useState(active);
  const [fading,  setFading]  = useState(false);
  const timer   = useRef(null);
  const prevRef = useRef(active);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = active;

    if (prev && !active) {
      setVisible(true);
      setFading(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        setVisible(false);
        setFading(false);
      }, duration);
    } else if (active) {
      clearTimeout(timer.current);
      setVisible(true);
      setFading(false);
    }
  }, [active, duration]);

  useEffect(() => () => clearTimeout(timer.current), []);
  return [visible, fading];
}

/**
 * A single 150px-tall photo tile.
 *
 * Loading strategy:
 *  - Spinner shows immediately. The CDN image preloads in the background via
 *    a JS Image() object so it is ready by the time context arrives.
 *  - The tile stays hidden (spinner only) until context has been received.
 *    Once context arrives the spinner fades out and the photo fades in
 *    together — matching the original app's behaviour exactly.
 *  - "Move pending" — a second spinner overlays the tile while a move is
 *    in flight and fades out when it completes.
 */
export default function PhotoTile({ photo, context, groupId, isPending, moveError, onMove }) {
  // 1024px image (centre-cropped by CSS) so tiles stay sharp on retina phones.
  // Falls back to 640px, then 320px, then the 150px square, if a size isn't available.
  const imgUrl = photo.url_b || photo.url_z || photo.url_n || photo.url_q;

  // ── Preload CDN image in the background ───────────────────────────────────
  // Start fetching the image immediately so it is in the browser cache by the
  // time context arrives and we set backgroundImage on the tile.
  useEffect(() => {
    const img = new Image();
    img.src = imgUrl;
    return () => { img.onload = null; img.onerror = null; };
  }, [imgUrl]);

  // ── Context gate — tile is "ready" once context has arrived ───────────────
  const contextArrived = context !== null;

  // ── Classification ────────────────────────────────────────────────────────
  const pools = context?.pool ?? null;
  const classification = pools ? classifyPhoto(photo.views, pools, groupId) : null;
  const { status = 'none', currentGroup, targetGroup } = classification ?? {};

  // ── Overlay fade ──────────────────────────────────────────────────────────
  const OVERLAY_CLASSES = {
    move:    'tile-overlay tile-overlay--move cursor-pointer',
    add:     'tile-overlay tile-overlay--add cursor-pointer',
    goodbye: 'tile-overlay tile-overlay--goodbye',
  };

  const activeOverlay = OVERLAY_CLASSES[status] ?? null;
  const [overlayVisible, overlayFading] = useFade(!!activeOverlay);
  const lastOverlayClass = useRef(activeOverlay);
  if (activeOverlay) lastOverlayClass.current = activeOverlay;
  const visibleOverlay = overlayVisible ? lastOverlayClass.current : null;

  // ── Spinners ──────────────────────────────────────────────────────────────
  // Placeholder spinner: shown until context arrives, then fades out
  const [spinnerVisible, spinnerFading] = useFade(!contextArrived);

  // Move spinner: shown while a click-move is in flight
  const [moveVisible, moveFading] = useFade(isPending);

  // ── Hover tooltip ─────────────────────────────────────────────────────────
  const [showTooltip, setShowTooltip] = useState(false);
  const hoverTimer = useRef(null);

  function handleMouseEnter() {
    clearTimeout(hoverTimer.current);
    // 2s delay, matching the original app's tooltip-popup-delay
    hoverTimer.current = setTimeout(() => {
      setShowTooltip(true);
    }, 2000);
  }

  function handleMouseLeave() {
    clearTimeout(hoverTimer.current);
    setShowTooltip(false);
  }

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  let contextualText = null;
  if (status === 'move') {
    contextualText = `Click to move to Views: ${targetGroup?.threshold?.toLocaleString()}`;
  } else if (status === 'add') {
    contextualText = `Click to add to Views: ${targetGroup?.threshold?.toLocaleString()}`;
  } else if (status === 'goodbye') {
    contextualText = `Ready to say goodbye to Views: ${currentGroup?.threshold?.toLocaleString()}`;
  }

  // ── Handlers ─────────────────────────────────────────────────────────────

  function handleClick() {
    if (status === 'goodbye' || status === 'ok' || status === 'none') return;
    onMove({
      photoId:  photo.id,
      fromPool: currentGroup?.id,
      toPool:   targetGroup?.id,
    });
  }

  const flickrUrl = `https://www.flickr.com/photos/${photo.owner}/${photo.id}`;

  return (
    <div
      className={`photo-tile${contextArrived ? ' photo-tile--loaded' : ''}`}
      style={contextArrived ? { backgroundImage: `url(${imgUrl})` } : undefined}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >

      {/* Coloured border overlay — kept in DOM during fade-out */}
      {visibleOverlay && (
        <div
          className={visibleOverlay}
          style={{ opacity: overlayFading ? 0 : undefined }}
          onClick={handleClick}
          role={!overlayFading && (status === 'move' || status === 'add') ? 'button' : undefined}
          tabIndex={!overlayFading && (status === 'move' || status === 'add') ? 0 : undefined}
          onKeyDown={(e) => !overlayFading && e.key === 'Enter' && handleClick()}
          aria-label={
            !overlayFading && status === 'move'
              ? `Move to Views: ${targetGroup?.threshold?.toLocaleString()}`
              : !overlayFading && status === 'add'
              ? `Add to Views: ${targetGroup?.threshold?.toLocaleString()}`
              : undefined
          }
        />
      )}

      {/* Top-left: current group — only shown when the border overlay is visible */}
      {currentGroup && visibleOverlay && (
        <div
          className="tile-corner left-0 text-groopy-gold pointer-events-none select-none"
          style={{ opacity: overlayFading ? 0 : undefined }}
        >
          {currentGroup.threshold.toLocaleString()}
        </div>
      )}

      {/* Top-right: target group (or goodbye star) */}
      {targetGroup && status !== 'ok' && status !== 'none' && (
        <div className="tile-corner right-0 text-right text-groopy-gold pointer-events-none select-none">
          {status === 'goodbye' ? (
            <a
              href={`https://www.flickr.com/groups/views${currentGroup?.threshold}/discuss`}
              target="_blank"
              rel="noreferrer"
              className="text-groopy-gold"
              title="Ready to graduate — click to visit group discussion"
              onClick={(e) => e.stopPropagation()}
            >
              ★
            </a>
          ) : (
            targetGroup.threshold.toLocaleString()
          )}
        </div>
      )}

      {/* Bottom bar: view count + external link */}
      <div className="tile-label justify-between pointer-events-none">
        <span>{Number(photo.views).toLocaleString()}</span>
        <a
          href={flickrUrl}
          target="_blank"
          rel="noreferrer"
          className="text-groopy-gold pointer-events-auto"
          title="Open on Flickr"
          onClick={(e) => e.stopPropagation()}
        >
          ↗
        </a>
      </div>

      {/* Placeholder spinner — fades out when context arrives */}
      {spinnerVisible && (
        <div
          className="tile-spinner"
          style={{ opacity: spinnerFading ? 0 : undefined }}
        >
          <img src="/spinner.gif" alt="Loading…" width={20} height={20} />
        </div>
      )}

      {/* Move spinner — overlays tile when a click-move is in flight */}
      {moveVisible && (
        <div
          className={`tile-spinner tile-spinner--move ${moveFading ? 'tile-spinner--out' : 'tile-spinner--in'}`}
          style={{ opacity: moveFading ? 0 : undefined }}
        >
          <img src="/spinner.gif" alt="Loading…" width={20} height={20} />
        </div>
      )}

      {/* Move error overlay — shown after a failed move, with actionable instructions */}
      {moveError && !isPending && (
        <MoveErrorOverlay error={moveError} flickrUrl={flickrUrl} />
      )}

      {/* Hover tooltip */}
      {showTooltip && contextArrived && !isPending && (
        <div className="groopy-tooltip">
          <div className="groopy-tooltip-title">{photo.title || 'Untitled'}</div>
          {contextualText && (
            <div className="groopy-tooltip-detail">{contextualText}</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Move error overlay ────────────────────────────────────────────────────────

const MOVE_ERROR_MESSAGES = {
  // Flickr says the photo is in the target group but the photo's own list
  // doesn't show it (a stale record at Flickr). The old group was left alone.
  'stale-pool': {
    color: 'text-orange-300',
    title: 'Flickr record out of sync',
    detail: "Flickr says this photo is already in the target group, but it isn't really. It was not removed from its current group. Open it on Flickr, remove it from the target group, then try again.",
    showFlickr: true,
  },
  3: {
    color: 'text-orange-300',
    title: 'Already in this group',
    detail: 'This photo is already in the target group. Open it on Flickr and remove it from the group manually, then try again.',
    showFlickr: true,
  },
  4: {
    color: 'text-red-300',
    title: 'Too many groups',
    detail: 'This photo is in the maximum number of groups. Open it on Flickr, remove it from a group you no longer need, then try again.',
    showFlickr: true,
  },
  5: {
    color: 'text-red-400',
    title: 'Group limit reached',
    detail: "You've added the maximum number of photos to this group. Come back tomorrow.",
    showFlickr: false,
  },
  6: {
    color: 'text-blue-300',
    title: 'Pending approval',
    detail: 'This group is moderated. Your photo has been added to the pending queue and will appear once a moderator approves it.',
    showFlickr: false,
  },
  7: {
    color: 'text-blue-300',
    title: 'Already pending',
    detail: 'This photo is already in the moderation queue for that group. No action needed — wait for a moderator to approve it.',
    showFlickr: false,
  },
  8: {
    color: 'text-purple-300',
    title: 'Content not allowed',
    detail: 'The group admin has restricted this type of content. Open the photo on Flickr to review the group rules.',
    showFlickr: true,
  },
  10: {
    color: 'text-yellow-300',
    title: 'Group is full',
    detail: 'This group has reached its maximum photo limit. Nothing you can do here — try a different group.',
    showFlickr: false,
  },
};

function MoveErrorOverlay({ error, flickrUrl }) {
  const known  = MOVE_ERROR_MESSAGES[error.code];
  const color  = known?.color      ?? 'text-red-300';
  const title  = known?.title      ?? 'Move failed';
  const detail = known?.detail     ?? (error.message || 'Something went wrong. Open the photo on Flickr to check manually.');
  const showFlickr = known?.showFlickr ?? true;

  return (
    <div className="absolute inset-0 bg-black/85 flex flex-col items-center justify-center
                    text-center px-2 gap-2 pointer-events-auto tile-error-fade">
      <div className={`${color} text-[11px] font-semibold leading-tight`}>{title}</div>
      <div className="text-white/80 text-[10px] leading-snug">{detail}</div>
      {showFlickr && (
        <a
          href={flickrUrl}
          target="_blank"
          rel="noreferrer"
          className="text-[9px] text-[#3D8BD8] underline hover:text-[#3D8BD8]/80 transition-colors"
          onClick={(e) => e.stopPropagation()}
        >
          Open on Flickr ↗
        </a>
      )}
    </div>
  );
}
