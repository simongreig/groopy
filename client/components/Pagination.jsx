/**
 * Pagination bar — styled to match Flickr's photostream pagination.
 *
 * Desktop: « ‹ 1 2 [3] 4 5 › »  [Page 3 ▾]
 * Mobile:  ‹  [Page 3 ▾]  of 20  ›
 */
export default function Pagination({ page, totalPages, onChange, windowSize = 9 }) {
  if (totalPages <= 1) return null;

  const half  = Math.floor(windowSize / 2);
  let start   = Math.max(1, page - half);
  let end     = Math.min(totalPages, start + windowSize - 1);
  if (end - start < windowSize - 1) start = Math.max(1, end - windowSize + 1);

  const pages = [];
  for (let i = start; i <= end; i++) pages.push(i);

  const btn = (label, target, disabled, active = false) => (
    <button
      key={`${label}-${target}`}
      type="button"
      disabled={disabled}
      onClick={() => !disabled && onChange(target)}
      className={[
        'min-w-[35px] h-[35px] px-2 text-[15px] font-sans rounded transition-colors',
        active
          ? 'bg-white/20 text-white font-semibold'
          : disabled
          ? 'text-white/25 cursor-not-allowed'
          : 'text-white/75 hover:bg-white/10 hover:text-white cursor-pointer',
      ].join(' ')}
    >
      {label}
    </button>
  );

  // Page-jump select — shared between both layouts
  const PageSelect = ({ className = '' }) => (
    <select
      value={page}
      onChange={(e) => onChange(Number(e.target.value))}
      className={`h-[30px] rounded text-[13px] px-1 cursor-pointer
                  bg-white/10 text-white/80 border border-white/15
                  hover:bg-white/15 hover:border-white/30 transition-colors
                  focus:outline-none focus:border-white/40 ${className}`}
      aria-label="Jump to page"
    >
      {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
        <option key={p} value={p} className="bg-[#1a1a1a] text-white">Page {p}</option>
      ))}
    </select>
  );

  return (
    <nav aria-label="Pagination" className="flex justify-center">

      {/* Desktop: numbered buttons + jump select */}
      <div className="hidden sm:flex items-center gap-0.5 flex-wrap justify-center">
        {btn('«', 1,           page === 1)}
        {btn('‹', page - 1,   page === 1)}

        {/* Separator dot if window doesn't start at 1 */}
        {start > 1 && (
          <span className="px-1 text-white/30 text-sm select-none">…</span>
        )}

        {pages.map((p) => btn(p, p, false, p === page))}

        {/* Separator dot if window doesn't reach the end */}
        {end < totalPages && (
          <span className="px-1 text-white/30 text-sm select-none">…</span>
        )}

        {btn('›', page + 1,   page === totalPages)}
        {btn('»', totalPages, page === totalPages)}
        <PageSelect className="ml-3" />
      </div>

      {/* Mobile: prev · jump select · of N · next */}
      <div className="flex sm:hidden items-center gap-2">
        <button
          type="button"
          disabled={page === 1}
          onClick={() => onChange(page - 1)}
          className="w-11 h-11 text-2xl rounded text-white/75 disabled:text-white/25
                     hover:bg-white/10 hover:text-white transition-colors"
          aria-label="Previous page"
        >
          ‹
        </button>

        <PageSelect />
        <span className="text-[13px] text-white/50 whitespace-nowrap">of {totalPages}</span>

        <button
          type="button"
          disabled={page === totalPages}
          onClick={() => onChange(page + 1)}
          className="w-11 h-11 text-2xl rounded text-white/75 disabled:text-white/25
                     hover:bg-white/10 hover:text-white transition-colors"
          aria-label="Next page"
        >
          ›
        </button>
      </div>

    </nav>
  );
}
