const configured = process.platform === 'darwin' ? process.env.MOBILE_RELAY_PORT : undefined;
export const relayPort = Number(configured ?? '4327');
if (!Number.isInteger(relayPort) || relayPort < 1 || relayPort > 65535)
  throw new Error('MOBILE_RELAY_PORT 必须是有效端口。');
