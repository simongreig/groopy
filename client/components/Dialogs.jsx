import Dialog from './Dialog.jsx';
import { PER_PAGE_OPTIONS } from '../lib/pageSizes.js';

export function AboutDialog({ onClose }) {
  return (
    <Dialog title="About Groopy" onClose={onClose}>
      <p className="text-sm text-gray-700 mb-3">
        Groopy helps you manage your photos across Flickr&apos;s &ldquo;Views&rdquo; groups.
        It scans your photos, works out which Views group each photo should be in based
        on its current view count, and lets you move it there with a single click.
      </p>
      <p className="text-sm text-gray-700 mb-3">
        <strong>Colour coding:</strong>
      </p>
      <ul className="text-sm text-gray-700 space-y-1 mb-3">
        <li>
          <span className="inline-block w-4 h-4 border-4 border-groopy-add align-middle mr-2" />
          <strong>Orange border</strong> — not in any Views group yet. Click to add.
        </li>
        <li>
          <span className="inline-block w-4 h-4 border-4 border-groopy-move align-middle mr-2" />
          <strong>Green border</strong> — ready to move to a higher group. Click to move.
        </li>
        <li>
          <span className="inline-block w-4 h-4 border-4 border-groopy-bye align-middle mr-2" />
          <strong>Purple border + ★</strong> — approaching the next threshold. Time to say goodbye!
        </li>
      </ul>
      <p className="text-sm text-gray-500">
        Built by <a href="https://www.flickr.com/photos/xrrr" target="_blank" rel="noreferrer"
          className="text-groopy-blue underline">Simon Greig</a>.
      </p>
    </Dialog>
  );
}

export function HelpDialog({ onClose }) {
  return (
    <Dialog title="Help" onClose={onClose}>
      <ol className="text-sm text-gray-700 space-y-2 list-decimal list-inside">
        <li>Sign in with your Flickr account using the button on the login page.</li>
        <li>Groopy will load your photos. Coloured borders show photos that need attention.</li>
        <li>Click an orange or green bordered photo to add or move it to the right Views group.</li>
        <li>Use the <strong>Sort</strong> dropdown to change the order photos appear.</li>
        <li>Use the <strong>Group</strong> dropdown to filter photos by a specific Views group.</li>
        <li>Use the search box to filter by keyword or tag.</li>
        <li>
          To join all Views groups at once, open the menu (☰) and click{' '}
          <strong>Add Me to All Groups</strong>.
        </li>
      </ol>
      <p className="mt-3 text-xs text-gray-400">
        Tip: bookmark <code>https://flickrgroopy.net/yourkeyword</code> to open Groopy
        with a pre-filled search.
      </p>
    </Dialog>
  );
}

export function ConfigDialog({ perPage, onPerPageChange, onClose }) {
  const options = PER_PAGE_OPTIONS;

  return (
    <Dialog title="Advanced Settings" onClose={onClose} width="w-[420px]">
      <div className="text-sm text-gray-700 space-y-4">
        <div>
          <label className="font-medium block mb-1" htmlFor="per-page-select">
            Images per page
          </label>
          <select
            id="per-page-select"
            value={perPage}
            onChange={(e) => onPerPageChange(e.target.value)}
            className="border border-gray-300 rounded px-2 py-1 text-sm"
          >
            {options.map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
          <p className="mt-1 text-gray-500 text-xs">
            Larger values load more photos but take longer to process.
          </p>
        </div>

        <div>
          <p className="font-medium mb-1">Bookmark a search</p>
          <p className="text-gray-500 text-xs">
            Create a browser bookmark in the format{' '}
            <code className="bg-gray-100 px-1 rounded">https://flickrgroopy.net/keyword</code>{' '}
            to open Groopy with that keyword pre-filled.
          </p>
        </div>
      </div>
    </Dialog>
  );
}
