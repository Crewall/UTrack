import os from 'node:os';

export interface LanAddress {
  address: string;
  iface: string;
  /** True for a private LAN address on a physical-looking adapter. */
  likely: boolean;
}

// Adapters that are almost never the office LAN (Windows names included).
const VIRTUAL = /vethernet|virtualbox|vmware|vbox|hyper-v|wsl|docker|loopback|tailscale|zerotier|hamachi|vpn|tap|tun|utun|^br-|virbr|bluetooth/i;

function isPrivate(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** IPv4 addresses of this machine, the most likely LAN address first. */
export function lanAddresses(): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [iface, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      const v4 = a.family === 'IPv4' || (a.family as unknown) === 4;
      if (!v4 || a.internal || a.address.startsWith('169.254.')) continue;
      out.push({ address: a.address, iface, likely: isPrivate(a.address) && !VIRTUAL.test(iface) });
    }
  }
  return out.sort((x, y) => Number(y.likely) - Number(x.likely));
}
