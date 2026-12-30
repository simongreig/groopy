/**
 * GROOPY_GROUPS
 *
 * Maps Flickr group IDs to their view-count thresholds.
 * Source: the original groopy.js GROUPLIST constant.
 */
export const GROOPY_GROUPS = [
  { id: '14813384@N00', threshold: 25 },
  { id: '63923506@N00', threshold: 50 },
  { id: '26651003@N00', threshold: 75 },
  { id: '37045109@N00', threshold: 100 },
  { id: '35419517@N00', threshold: 200 },
  { id: '76852794@N00', threshold: 300 },
  { id: '97866666@N00', threshold: 400 },
  { id: '32266655@N00', threshold: 500 },
  { id: '50687206@N00', threshold: 600 },
  { id: '65104419@N00', threshold: 700 },
  { id: '87608476@N00', threshold: 800 },
  { id: '79303709@N00', threshold: 900 },
  { id: '85342170@N00', threshold: 1000 },
  { id: '66448677@N00', threshold: 1250 },
  { id: '18374590@N00', threshold: 1500 },
  { id: '25661400@N00', threshold: 1750 },
  { id: '44588749@N00', threshold: 2000 },
  { id: '10386539@N00', threshold: 3000 },
  { id: '69218008@N00', threshold: 4000 },
  { id: '52498228@N00', threshold: 5000 },
  { id: '28114976@N00', threshold: 10000 },
  { id: '665334@N25',   threshold: 25000 },
  { id: '2057721@N25',  threshold: 50000 },
  { id: '2105197@N21',  threshold: 100000 },
  { id: '3747149@N21',  threshold: 200000 },
  { id: '3720261@N20',  threshold: 300000 },
  { id: '3467367@N22',  threshold: 400000 },
  { id: '3372120@N25',  threshold: 500000 },
  { id: '3773061@N22',  threshold: 750000 },
  { id: '3773081@N22',  threshold: 1000000 },
  { id: '3720761@N20',  threshold: 2000000 },
  { id: '3773141@N22',  threshold: 3000000 },
  { id: '3709129@N24',  threshold: 4000000 },
  { id: '3424443@N23',  threshold: 5000000 },
];

// Fast lookup: group id → group object
export const GROUP_BY_ID = Object.fromEntries(
  GROOPY_GROUPS.map((g) => [g.id, g])
);

/**
 * Classify a photo given its view count and the list of pools it is in.
 *
 * @param {number} views         Photo view count
 * @param {Array}  pools         Array of pool objects from flickr.photos.getAllContexts
 * @param {string} filterGroupId Optional active filter group ID ('all' or Flickr group ID)
 *
 * @returns {{ status: 'none'|'ok'|'move'|'add'|'goodbye',
 *             currentGroup: object|null,
 *             targetGroup:  object|null }}
 */
export function classifyPhoto(views, pools, filterGroupId) {
  const v = Number(views);

  // If a specific group filter is active, we know with certainty from the search query
  // that this photo is in that group (even if getAllContexts failed or returned stale data).
  let currentGroup = (filterGroupId && filterGroupId !== 'all') ? (GROUP_BY_ID[filterGroupId] ?? null) : null;

  // Find the highest groopy group this photo is currently in from context pools
  for (const pool of pools) {
    const g = GROUP_BY_ID[pool.id];
    if (g && (!currentGroup || g.threshold > currentGroup.threshold)) {
      currentGroup = g;
    }
  }

  // Find the highest groopy group this photo *should* be in
  let targetGroup = null;
  for (let i = GROOPY_GROUPS.length - 1; i >= 0; i--) {
    if (v >= GROOPY_GROUPS[i].threshold) {
      targetGroup = GROOPY_GROUPS[i];
      break;
    }
  }

  // Not eligible for any group yet
  if (!targetGroup) return { status: 'none', currentGroup: null, targetGroup: null };

  // Eligible but not in any groopy group
  if (!currentGroup) return { status: 'add', currentGroup: null, targetGroup };

  // Already in the right group — check if approaching the next threshold
  if (currentGroup.id === targetGroup.id) {
    const currentIndex = GROOPY_GROUPS.indexOf(currentGroup);
    const nextGroup = GROOPY_GROUPS[currentIndex + 1];
    if (nextGroup && v + 5 >= nextGroup.threshold) {
      return { status: 'goodbye', currentGroup, targetGroup: nextGroup };
    }
    return { status: 'ok', currentGroup, targetGroup };
  }

  // Wrong group — needs to move
  return { status: 'move', currentGroup, targetGroup };
}
