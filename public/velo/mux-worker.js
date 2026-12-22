importScripts('/baremux/worker.js');

(function () {
  var TRANSPORT = '/velo/bare-transport.mjs?v=17';
  var originalOnConnect = self.onconnect;
  if (typeof originalOnConnect !== 'function') return;

  var internal = new MessageChannel();
  var reply = new MessageChannel();
  reply.port1.onmessage = function () {  };
  try {
    originalOnConnect({ ports: [internal.port1] });
    internal.port2.postMessage({
      message: {
        type: 'set',
        client: {
          function: 'const { default: BareTransport } = await import(' + JSON.stringify(TRANSPORT) + ');\n' +
            'return [BareTransport, ' + JSON.stringify(TRANSPORT) + '];',
          args: []
        }
      },
      port: reply.port2
    }, [reply.port2]);
  } catch (e) {
    console.error('[xr1] mux-worker auto-setup failed', e);
  }
})();
