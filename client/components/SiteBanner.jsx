/**
 * Site-wide message banner shown below the toolbar.
 * Hidden when message is null/empty.
 */
export default function SiteBanner({ message }) {
  if (!message) return null;

  return (
    <div
      className="fixed top-[50px] left-0 right-0 z-40 bg-groopy-blue/80
                 text-white text-sm text-center py-1 px-4"
      role="status"
    >
      {message}
    </div>
  );
}
