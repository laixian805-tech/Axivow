"""端点规则包：由离线私钥签名，端点用固定公钥验签后才生效。

只依赖标准库。规则包只能**追加**拦截/观测规则（deny / ask / shadow / redact），
不能删除或放宽端点本地已有配置；因此即使签名私钥泄露，攻击者能做的也只是
加规则，而不是静默放行。``serial`` 单调递增，端点拒绝回退到旧包。

验签失败时的行为由 ``bundle_required`` 决定：
- true：抛出异常，由 hook 主流程按 fail_mode 走 fail-closed；
- false（默认）：忽略这个包，沿用本地配置，不静默接受未验签内容。
"""
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from endpoint.ed25519_verify import parse_public_key, parse_signature, verify_ed25519

BUNDLE_FILE = 'rule_bundle.json'
SHAPE = {'bundle_id', 'serial', 'issued_at', 'expires_at', 'rules', 'signature'}
LIST_KEYS = ('deny_patterns', 'ask_patterns', 'shadow_deny_patterns', 'redact_rules')
RULE_KEYS = set(LIST_KEYS) | {'redact_mode'}
MAX_PER_LIST = 64
MAX_BUNDLE_BYTES = 256 * 1024


class BundleError(ValueError):
    def __init__(self, kind):
        super().__init__(kind)
        self.kind = kind


def canonical(body):
    return json.dumps(body, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf-8')


def _parse_time(value):
    try:
        parsed = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
    except ValueError:
        raise BundleError('bad_timestamp')
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def verify(bundle, public_key, *, now=None):
    """验签并校验结构，返回 rules 字典；任何问题抛 BundleError。"""
    pub = parse_public_key(public_key)
    if pub is None:
        raise BundleError('bad_public_key')
    if not isinstance(bundle, dict) or set(bundle) != SHAPE:
        raise BundleError('bad_shape')
    signature = parse_signature(bundle['signature'])
    if signature is None:
        raise BundleError('bad_signature_format')
    body = {k: v for k, v in bundle.items() if k != 'signature'}
    if not verify_ed25519(pub, canonical(body), signature):
        raise BundleError('signature_invalid')
    if not isinstance(bundle['serial'], int) or isinstance(bundle['serial'], bool) or bundle['serial'] < 1:
        raise BundleError('bad_serial')
    if (now or datetime.now(timezone.utc)) >= _parse_time(bundle['expires_at']):
        raise BundleError('expired')
    rules = bundle['rules']
    if not isinstance(rules, dict) or set(rules) - RULE_KEYS:
        raise BundleError('bad_rules')
    for key in LIST_KEYS:
        value = rules.get(key, [])
        if not isinstance(value, list) or len(value) > MAX_PER_LIST:
            raise BundleError('bad_rules')
    if rules.get('redact_mode', 'observe') not in ('observe', 'redact'):
        raise BundleError('bad_rules')
    return rules


def _read(path):
    if path.stat().st_size > MAX_BUNDLE_BYTES:
        raise BundleError('too_large')
    return json.loads(path.read_text(encoding='utf-8'))


def apply_bundle(config, *, now=None):
    """返回合并了已验签规则包的配置副本；未启用规则包时原样返回。"""
    key = config.get('bundle_public_key')
    if not key:
        return config
    path = Path(config['state_dir']) / BUNDLE_FILE
    required = bool(config.get('bundle_required'))
    try:
        if not path.exists():
            raise BundleError('missing')
        bundle = _read(path)
        rules = verify(bundle, key, now=now)
    except (BundleError, ValueError, OSError) as exc:
        kind = exc.kind if isinstance(exc, BundleError) else 'unreadable'
        if required:
            raise ValueError('rule_bundle_' + kind)
        return dict(config, bundle_status='rejected:' + kind)
    merged = dict(config)
    for name in LIST_KEYS:
        merged[name] = list(config.get(name, [])) + list(rules.get(name, []))
    if 'redact_mode' in rules:
        merged['redact_mode'] = rules['redact_mode']
    merged['bundle_status'] = 'verified:%s#%d' % (bundle['bundle_id'], bundle['serial'])
    return merged


def installed_serial(config):
    """本地已安装且验签通过的规则包序号；没有则 0。"""
    path = Path(config['state_dir']) / BUNDLE_FILE
    try:
        bundle = _read(path)
        verify(bundle, config['bundle_public_key'])
        return bundle['serial']
    except (BundleError, ValueError, OSError, KeyError):
        return 0


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def refresh(config):
    """从控制面拉取规则包；验签通过且序号更大才落盘。绝不抛出到调用方之外的副作用。"""
    if not config.get('bundle_public_key'):
        return {'status': 'disabled'}
    have = installed_serial(config)
    url = config['server_base_url'].rstrip('/') + '/api/v1/endpoint-rule-bundle?have_serial=%d' % have
    request = urllib.request.Request(url, headers={'Authorization': 'Bearer ' + config['device_token']})
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=10) as response:
            payload = json.loads(response.read(MAX_BUNDLE_BYTES))
    except urllib.error.HTTPError as exc:
        return {'status': 'none_published' if exc.code == 404 else 'http_%d' % exc.code}
    except Exception:
        return {'status': 'transport_error'}
    if payload.get('status') == 'current':
        return {'status': 'current', 'serial': have}
    bundle = payload.get('bundle')
    try:
        verify(bundle, config['bundle_public_key'])
    except BundleError as exc:
        return {'status': 'rejected', 'reason': exc.kind}
    if bundle['serial'] <= have:
        return {'status': 'not_newer', 'serial': have}
    root = Path(config['state_dir'])
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    temp = root / (BUNDLE_FILE + '.tmp')
    temp.write_text(json.dumps(bundle, ensure_ascii=False), encoding='utf-8')
    os.chmod(temp, 0o600)
    os.replace(temp, root / BUNDLE_FILE)
    return {'status': 'installed', 'serial': bundle['serial']}
