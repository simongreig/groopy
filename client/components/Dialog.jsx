/**
 * Modal/panel base.  Shown as a fixed card below the toolbar.
 * Closed by clicking the ✕ button or the backdrop.
 */
export default function Dialog({ title, onClose, children, width = 'w-[500px]' }) {
  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        className={`fixed top-[50px] left-1/2 -translate-x-1/2 z-50
                    bg-white border border-gray-200 rounded shadow-xl
                    p-5 ${width} max-w-[calc(100vw-1rem)] max-h-[80vh] overflow-y-auto`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {/* Close button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-2 right-3 text-xl text-gray-400 hover:text-gray-700"
          aria-label="Close"
        >
          ✕
        </button>

        {title && <h2 className="text-lg font-semibold mb-3">{title}</h2>}
        {children}
      </div>
    </>
  );
}
