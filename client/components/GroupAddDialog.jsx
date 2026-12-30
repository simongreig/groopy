import Dialog from './Dialog.jsx';
import { GROOPY_GROUPS } from '../lib/groups.js';

const STATUS_LABEL = {
  pending: 'Checking…',
  ok:      'Added ✓',
  fail:    'Already a member',
  error:   'Error',
};

const STATUS_COLOR = {
  pending: 'text-gray-400',
  ok:      'text-green-600',
  fail:    'text-gray-400',
  error:   'text-red-500',
};

/**
 * Shows progress as the user is added to all Groopy groups.
 *
 * @param {{ statuses: Record<string,string>, onClose: () => void }} props
 */
export default function GroupAddDialog({ statuses, onClose }) {
  return (
    <Dialog title="Add Me to All Groups" onClose={onClose} width="w-[420px]">
      <p className="text-sm text-gray-500 mb-3">
        Adding you to all Flickr Views groups. You&apos;ll already be a member of most — that&apos;s fine.
      </p>
      <ul className="text-sm space-y-0.5 max-h-[60vh] overflow-y-auto">
        {GROOPY_GROUPS.map((g) => {
          const status = statuses[g.id] ?? 'pending';
          return (
            <li key={g.id} className="flex justify-between py-0.5">
              <span className="text-gray-700">Views: {g.threshold.toLocaleString()}</span>
              <span className={`${STATUS_COLOR[status] ?? 'text-gray-400'} font-medium`}>
                {STATUS_LABEL[status] ?? status}
              </span>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
