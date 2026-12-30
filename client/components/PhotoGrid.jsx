import PhotoTile from './PhotoTile.jsx';

/**
 * Renders the photo grid.
 */
export default function PhotoGrid({ photos, contexts, groupId, pending, errors, onMove, loading }) {

  if (loading) {
    return (
      <div className="flex items-center justify-center w-full h-[300px]">
        <img src="/spinner.gif" alt="Loading…" width={50} height={50} />
      </div>
    );
  }

  if (!photos.length) {
    return (
      <div className="flex items-center justify-center w-full h-[300px] text-white/40">
        No photos found.
      </div>
    );
  }

  return (
    <div className="photo-grid">
      {photos.map((photo) => (
        <PhotoTile
          key={photo.id}
          photo={photo}
          context={contexts[photo.id] ?? null}
          groupId={groupId}
          isPending={!!pending[photo.id]}
          moveError={errors[photo.id] ?? null}
          onMove={onMove}
        />
      ))}
    </div>
  );
}
