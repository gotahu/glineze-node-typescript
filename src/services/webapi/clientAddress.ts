import { BlockList, isIP } from 'node:net';
import type { Request } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';

// コンテナの直前にいるプロキシが使うアドレス。ループバックは手元の確認とテストで使う。
const INTERNAL_RANGES = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  'fc00::/7',
];

// https://www.cloudflare.com/ips/ の一覧（2026-12-27 に確認）。
// 一覧にない範囲から届いた場合は、Cloudflare 側の IP ごとに数えるだけで、制限は緩まない。
const CLOUDFLARE_RANGES = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

const internalAddresses = createBlockList(INTERNAL_RANGES);
const cloudflareAddresses = createBlockList(CLOUDFLARE_RANGES);

/**
 * Express の trust proxy に渡す判定。直前の接続元が内部ネットワークにいるときだけ信頼する。
 * req.ip は、そのプロキシが X-Forwarded-For の右端に書き足したアドレスになる。
 * それより左は利用者が偽れるため、信頼しない。
 */
export function trustAdjacentProxy(address: string, hop: number): boolean {
  return hop === 0 && includesAddress(internalAddresses, address);
}

/**
 * ログイン回数を数える単位を返す。
 * Cloudflare から届いたと確かめられたときだけ、Cloudflare が上書きする CF-Connecting-IP を使う。
 */
export function getClientRateLimitKey(req: Request): string {
  const address = req.ip ?? req.socket.remoteAddress ?? '';
  if (includesAddress(cloudflareAddresses, address)) {
    const visitor = req.get('CF-Connecting-IP') ?? '';
    if (isIP(visitor)) return ipKeyGenerator(visitor);
  }
  return isIP(address) ? ipKeyGenerator(address) : 'unknown';
}

function createBlockList(ranges: string[]): BlockList {
  const list = new BlockList();
  for (const range of ranges) {
    const [network, prefix] = range.split('/');
    list.addSubnet(network, Number(prefix), isIP(network) === 6 ? 'ipv6' : 'ipv4');
  }
  return list;
}

function includesAddress(list: BlockList, address: string): boolean {
  // IPv6 で待ち受けると、IPv4 の接続元は ::ffff:10.0.0.1 の形になる。
  const normalized = address.replace(/^::ffff:(?=\d+\.)/i, '');
  const version = isIP(normalized);
  return version !== 0 && list.check(normalized, version === 6 ? 'ipv6' : 'ipv4');
}
