// Child process used by backend.test.ts, executed explicitly rather than as a test.
const instance = process.argv[process.argv.indexOf('--instance') + 1];
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  fetch: () => Response.json({ instance }),
});
console.log('SPATIALBRIDGE_DESKTOP ' + JSON.stringify({ port: server.port }));
for await (const _chunk of process.stdin) {
  server.stop(true);
  process.exit(0);
}
server.stop(true);
