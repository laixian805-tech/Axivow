#!/usr/bin/env python3
"""离线签发端点规则包（私钥不进控制面，也不进端点）。

用法：
  python3 scripts/sign_rule_bundle.py keygen --out bundle-signing.seed
  python3 scripts/sign_rule_bundle.py sign --seed bundle-signing.seed --rules rules.json \\
      --serial 1 --ttl-hours 72 > bundle.json
  # 公钥配置到控制面环境变量 ASGP_BUNDLE_PUBLIC_KEY 与端点 config.json 的 bundle_public_key；
  # 签好的 bundle.json 通过 POST /api/v1/policies/endpoint-rule-bundle 发布。

仅用 Python 标准库实现 RFC 8032 Ed25519 签名，复用 backend/services/ed25519.py 的曲线运算。
"""
import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
sys.path.insert(0, str(ROOT))

from services.ed25519 import _B, _L, _P, _point_mul  # noqa: E402
from endpoint.bundle import canonical  # noqa: E402


def _compress(point):
    x, y, z, _ = point
    inverse = pow(z, -1, _P)
    x, y = x * inverse % _P, y * inverse % _P
    return (y | ((x & 1) << 255)).to_bytes(32, 'little')


def _expand(seed):
    digest = hashlib.sha512(seed).digest()
    scalar = int.from_bytes(digest[:32], 'little')
    scalar &= (1 << 254) - 8
    scalar |= 1 << 254
    return scalar, digest[32:]


def public_key_of(seed):
    scalar, _ = _expand(seed)
    return _compress(_point_mul(scalar, _B))


def sign_message(seed, message):
    scalar, prefix = _expand(seed)
    public = _compress(_point_mul(scalar, _B))
    r = int.from_bytes(hashlib.sha512(prefix + message).digest(), 'little') % _L
    r_bytes = _compress(_point_mul(r, _B))
    h = int.from_bytes(hashlib.sha512(r_bytes + public + message).digest(), 'little') % _L
    return r_bytes + ((r + h * scalar) % _L).to_bytes(32, 'little')


def make_bundle(seed, rules, *, serial, ttl_hours, bundle_id=None, now=None):
    issued = now or datetime.now(timezone.utc)
    body = {
        'bundle_id': bundle_id or 'bundle-%d' % serial,
        'serial': serial,
        'issued_at': issued.isoformat(),
        'expires_at': (issued + timedelta(hours=ttl_hours)).isoformat(),
        'rules': rules,
    }
    return dict(body, signature=sign_message(seed, canonical(body)).hex())


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='command', required=True)
    keygen = sub.add_parser('keygen')
    keygen.add_argument('--out', required=True)
    sign = sub.add_parser('sign')
    sign.add_argument('--seed', required=True)
    sign.add_argument('--rules', required=True)
    sign.add_argument('--serial', type=int, required=True)
    sign.add_argument('--ttl-hours', type=float, default=72)
    sign.add_argument('--bundle-id')
    args = parser.parse_args()
    if args.command == 'keygen':
        seed = os.urandom(32)
        fd = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as handle:
            handle.write(seed.hex())
        print('public_key=' + public_key_of(seed).hex())
        return
    seed = bytes.fromhex(Path(args.seed).read_text().strip())
    rules = json.loads(Path(args.rules).read_text(encoding='utf-8'))
    print(json.dumps(make_bundle(seed, rules, serial=args.serial, ttl_hours=args.ttl_hours,
                                 bundle_id=args.bundle_id), ensure_ascii=False))


if __name__ == '__main__':
    main()
