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

const internalAddresses = new BlockList();
for (const range of INTERNAL_RANGES) {
  const [network, prefix] = range.split('/');
  internalAddresses.addSubnet(network, Number(prefix), isIP(network) === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Express の trust proxy に渡す判定。直前の接続元が内部ネットワークにいるときだけ信頼する。
 * req.ips は、そのプロキシが X-Forwarded-For の右端に書き足したアドレスだけになる。
 * それより左は利用者が偽れるため、信頼しない。
 */
export function trustAdjacentProxy(address: string, hop: number): boolean {
  return hop === 0 && includesAddress(internalAddresses, address);
}

/**
 * ログイン回数を数える単位を返す関数を作る。
 * プロキシが記録した接続元が trustedSource と一致するときだけ、Cloudflare が上書きする
 * CF-Connecting-IP で利用者を区別する。それ以外は、直前の接続元ごとの共通の枠で数える。
 * trustedSource は1つの IP アドレスに限り、範囲や一覧は無効とする。
 */
export function createLoginRateLimitKey(trustedSource?: string): (req: Request) => string {
  const trusted = new BlockList();
  if (trustedSource && isIP(trustedSource)) {
    trusted.addAddress(trustedSource, isIP(trustedSource) === 6 ? 'ipv6' : 'ipv4');
  }

  return (req) => {
    const recordedSource = req.ips.at(-1) ?? '';
    const visitor = req.get('CF-Connecting-IP') ?? '';
    if (includesAddress(trusted, recordedSource) && isIP(visitor)) {
      return `visitor:${ipKeyGenerator(visitor)}`;
    }
    return `shared:${req.socket.remoteAddress ?? ''}`;
  };
}

function includesAddress(list: BlockList, address: string): boolean {
  // IPv6 で待ち受けると、IPv4 の接続元は ::ffff:10.0.0.1 の形になる。
  const normalized = address.replace(/^::ffff:(?=\d+\.)/i, '');
  const version = isIP(normalized);
  return version !== 0 && list.check(normalized, version === 6 ? 'ipv6' : 'ipv4');
}
