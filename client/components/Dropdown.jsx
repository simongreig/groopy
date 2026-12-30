import { useRef, useEffect } from 'react';

/**
 * Generic dropdown built with a <details>/<summary> element.
 * No JavaScript library needed — the browser handles open/close.
 * Closes when the user clicks outside.
 */
export function Dropdown({ label, children }) {
  const ref = useRef(null);

  useEffect(() => {
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) {
        ref.current.removeAttribute('open');
      }
    }
    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, []);

  return (
    <details ref={ref} className="relative inline-block">
      <summary className="list-none cursor-pointer select-none whitespace-nowrap
                           text-white text-sm flex items-center gap-1 h-[50px] px-2
                           hover:bg-white/10 transition-colors">
        {label}
        <svg className="w-3 h-3 fill-current" viewBox="0 0 20 20">
          <path d="M5 8l5 5 5-5H5z" />
        </svg>
      </summary>
      <ul className="absolute left-0 top-full mt-0.5 py-1 z-50 min-w-[160px]
                     rounded border border-white/10 shadow-lg
                     bg-[rgba(10,10,12,0.85)] backdrop-blur-xl">
        {children}
      </ul>
    </details>
  );
}

export function DropdownItem({ onClick, children }) {
  function handleClick(e) {
    // Close the parent <details> element
    e.currentTarget.closest('details')?.removeAttribute('open');
    onClick?.();
  }

  return (
    <li>
      <button
        type="button"
        onClick={handleClick}
        className="w-full text-left px-4 py-1.5 text-sm text-white/80
                   hover:bg-white/10 hover:text-white transition-colors whitespace-nowrap"
      >
        {children}
      </button>
    </li>
  );
}
