'use strict';

importScripts('./hex-engine.js');

self.onmessage = function (event) {
  const msg = event.data || {};
  const id = msg.id;
  if (msg.type !== 'search') return;
  try {
    const result = self.HexEngine.search(msg.state, msg.config || {});
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: {
        code: err && err.code ? String(err.code) : 'WORKER_ERROR',
        message: err && err.message ? err.message : String(err)
      }
    });
  }
};
