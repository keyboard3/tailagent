export async function runCheck({ socket, probe, inspect }) {
  const daemon = await probe(socket);
  if (!daemon.ok) return { state: 'daemon-unavailable', daemon };
  const desktop = await inspect(socket);
  return { state: desktop.mode, desktop, daemon };
}
