/** Short, readable device description from a browser user agent. */
export function shortDevice(ua: string): string {
  let os = 'Unknown';
  const android = /Android ([\d.]+)(?:; ([^;)]+))?/.exec(ua);
  if (android) {
    const model = android[2] && android[2].trim() !== 'K' ? ` ${android[2].trim()}` : '';
    os = `Android ${android[1]}${model}`;
  } else if (/iPhone/.test(ua)) os = 'iPhone';
  else if (/iPad/.test(ua)) os = 'iPad';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Mac OS X/.test(ua)) os = 'Mac';
  else if (/Linux/.test(ua)) os = 'Linux';

  let browser = '';
  if (/SamsungBrowser/.test(ua)) browser = 'Samsung';
  else if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/OPR\//.test(ua)) browser = 'Opera';
  else if (/Chrome\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';
  return (browser ? `${os} · ${browser}` : os).slice(0, 40);
}
