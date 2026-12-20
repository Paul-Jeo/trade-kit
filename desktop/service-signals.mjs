// Node on Windows cannot deliver SIGTERM gracefully via ChildProcess.kill().
function shutdown() {
  process.removeListener('disconnect', shutdown);
  if (process.connected) process.disconnect();
  if (!process.emit('SIGTERM')) process.exit(0);
}
process.once('message', message => { if (message === 'stop') shutdown(); });
process.once('disconnect', shutdown);
