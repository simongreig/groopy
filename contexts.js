'use strict';

//******************************************************************************
//
// Per-photo pool lookups (Flickr photos.getAllContexts).
//
// - Cache: a short-lived in-memory copy, so page turns, filter changes and
//   reloads don't call Flickr again for the same photos. Only successful
//   lookups are cached, so an error is retried next time.
// - In-flight sharing: concurrent requests for the same photo share one call.
// - Concurrency cap: at most `concurrency` Flickr calls run at once per server
//   instance, so one page of photos doesn't burst into the shared API key limit.
//
// This is per instance and best effort (a cold Lambda starts empty).
//
//******************************************************************************

function createContextCache(options) {
  var ttlMs = options.ttlMs;
  var max = options.max;
  var concurrency = options.concurrency;

  var cache = new Map();    // key -> { value, expires }
  var inflight = new Map(); // key -> Promise<value>
  var active = 0;
  var queue = [];           // waiting starters, FIFO

  function runLimited(task) {
    return new Promise(function (resolve, reject) {
      function start() {
        active++;
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .then(function () {
            active--;
            var next = queue.shift();
            if (next) next();
          });
      }
      if (active < concurrency) {
        start();
      } else {
        queue.push(start);
      }
    });
  }

  function cacheGet(key) {
    var hit = cache.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      cache.delete(key);
      return undefined;
    }
    return hit.value;
  }

  function cacheSet(key, value) {
    cache.delete(key);
    cache.set(key, { value: value, expires: Date.now() + ttlMs });
    if (cache.size > max) {
      cache.delete(cache.keys().next().value); // oldest first
    }
  }

  // Returns a promise for the value: from the cache, from a call already in
  // flight, or from a new call made with `task` (a function returning a promise).
  function lookup(key, task) {
    var cached = cacheGet(key);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }

    var pending = inflight.get(key);
    if (pending) {
      return pending;
    }

    var promise = runLimited(task)
      .then(function (value) {
        // Don't cache if the photo was invalidated (moved) while this was running.
        if (inflight.get(key) === promise) {
          cacheSet(key, value);
        }
        return value;
      })
      .finally(function () {
        if (inflight.get(key) === promise) {
          inflight.delete(key);
        }
      });

    inflight.set(key, promise);
    return promise;
  }

  // Drop anything cached or in flight for this key (e.g. after a move).
  function invalidate(key) {
    cache.delete(key);
    inflight.delete(key);
  }

  return { lookup: lookup, invalidate: invalidate };
}

module.exports = { createContextCache: createContextCache };
