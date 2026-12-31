/**
 * GROOPY — move a photo from one Views group to another.
 *
 * Kept separate from index.js (and given the Flickr client as an argument) so
 * the logic can be tested with a stubbed client.
 *
 * Flickr error 3 ("photo already in pool") comes from the group's own pool
 * list. That list can hold a stale record that the photo's own list
 * (photos.getAllContexts) doesn't show, so the add fails even though the photo
 * isn't really in the group. We therefore only trust error 3, and go on to
 * remove the photo from the old group, if the photo itself lists the target
 * group. Otherwise the old group is left alone, so a photo is never left in no
 * Views group.
 */

export const STALE_POOL_CODE = 'stale-pool';

/**
 * @param {object} client  flickr-sdk client
 * @param {object} opts
 * @param {string} opts.apiKey
 * @param {string} opts.photo_id
 * @param {string} [opts.from_pool]  group to remove the photo from (optional)
 * @param {string} opts.to_pool      group to add the photo to
 * @param {Function} [opts.onCall]   called before each Flickr call (for stats)
 * @returns {Promise<object>} { stat: 'ok', photo_id } or { stat: 'fail', code, message, photo_id }.
 *   Flickr errors other than "already in pool" are thrown for the caller to handle.
 */
export async function movePhoto(client, { apiKey, photo_id, from_pool, to_pool, onCall = () => {} }) {
  onCall();
  try {
    const addResp = await client.groups.pools.add({ api_key: apiKey, photo_id, group_id: to_pool });

    // flickr-sdk throws for stat:fail, so this branch is a safety net only
    if (addResp?.body?.stat === 'fail') {
      return { stat: 'fail', ...addResp.body, photo_id };
    }
  } catch (err) {
    if (String(err?.code) !== '3') throw err;

    // "Already in pool": check the photo's own list before believing it.
    onCall();
    const ctx = await client.photos.getAllContexts({ api_key: apiKey, photo_id });
    const inTarget = (ctx?.body?.pool || []).some((p) => p.id === to_pool);
    if (!inTarget) {
      return {
        stat: 'fail',
        code: STALE_POOL_CODE,
        message:
          "Flickr says this photo is already in that group, but the photo itself doesn't list the group. " +
          'It has not been removed from its current group.',
        photo_id,
      };
    }
    // Really in both groups: fall through and remove it from the old one.
  }

  // Remove from the old group (if one was supplied)
  if (from_pool && from_pool !== 'undefined') {
    try {
      onCall();
      await client.groups.pools.remove({ api_key: apiKey, photo_id, group_id: from_pool });
    } catch (_) {
      // Removal failure is non-fatal — photo has already been added
    }
  }

  return { stat: 'ok', photo_id };
}
