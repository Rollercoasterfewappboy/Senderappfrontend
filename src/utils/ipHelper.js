// Utility to fetch the user's real public IP address
// This is used for IP-based access control validation

const IP_SERVICES = [
  'https://api.ipify.org?format=json',
  'https://ipapi.co/json/',
  'https://api.ip.sb/jsonip'
];

let cachedIP = null;
let cacheExpiry = 0;
const CACHE_DURATION = 30 * 1000;

/**
 * Fetch the user's real public IP address
 * Uses multiple fallback services for reliability
 * @returns {Promise<string>} The public IP address
 */
export async function getPublicIP({ forceRefresh = false } = {}) {
  if (forceRefresh) clearIPCache();

  // Return cached IP if still valid
  if (!forceRefresh && cachedIP && Date.now() < cacheExpiry) {
    return cachedIP;
  }

  for (const serviceUrl of IP_SERVICES) {
    try {
      const response = await fetch(serviceUrl, {
        method: 'GET',
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; IP-Checker/1.0)'
        },
        // Add timeout
        signal: AbortSignal.timeout(5000)
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();

      // Extract IP from different service response formats
      let ip = null;
      if (data.ip) {
        ip = data.ip;
      } else if (data.query) {
        ip = data.query;
      }

      if (ip && isPublicIP(ip)) {
        cachedIP = ip;
        cacheExpiry = Date.now() + CACHE_DURATION;
        console.log(`Fetched public IP: ${ip} from ${serviceUrl}`);
        return ip;
      }
    } catch (error) {
      console.warn(`Failed to fetch IP from ${serviceUrl}:`, error.message);
      continue;
    }
  }

  throw new Error('Unable to determine public IP address from any service');
}

/**
 * Validate IP address format
 * @param {string} ip - IP address to validate
 * @returns {boolean} True if valid public IPv4 or IPv6 address
 */
function isPublicIP(ip) {
  if (!ip || typeof ip !== 'string') return false;

  const value = ip.trim().toLowerCase();
  const ipv4Regex = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
  if (ipv4Regex.test(value)) {
    const octets = value.split('.').map(Number);
    const ipNumber = octets.reduce((result, octet) => ((result << 8) | octet) >>> 0, 0);
    const ranges = [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10],
      ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
      ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
      ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
      ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
    ];
    return !ranges.some(([network, prefix]) => {
      const networkNumber = network.split('.').reduce(
        (result, octet) => ((result << 8) | Number(octet)) >>> 0,
        0
      );
      const mask = (0xffffffff << (32 - prefix)) >>> 0;
      return (ipNumber & mask) === (networkNumber & mask);
    });
  }

  if (!value.includes(':')) return false;
  try {
    new URL(`http://[${value}]/`);
  } catch {
    return false;
  }

  const parts = value.split('::');
  if (parts.length > 2) return false;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts[1] ? parts[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (parts.length === 2 ? missing < 1 : missing !== 0) return false;
  const groups = parts.length === 2
    ? [...left, ...Array(missing).fill('0'), ...right]
    : left;
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return false;

  const firstGroup = Number.parseInt(groups[0], 16);
  return firstGroup >= 0x2000 &&
    firstGroup <= 0x3fff &&
    !(firstGroup === 0x2001 && Number.parseInt(groups[1], 16) === 0x0db8);
}

/**
 * Clear the cached IP (useful for testing or forced refresh)
 */
export function clearIPCache() {
  cachedIP = null;
  cacheExpiry = 0;
}