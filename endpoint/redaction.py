"""只上传参数结构和摘要哈希，原始参数与工具输出留在产品进程中。"""
import hashlib
import json
import os
import re

MARKER = '[密钥已脱敏]'
PATTERN = re.compile(r'sk-(?:ant-)?[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|Bearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY[^\n]*', re.I)
SENSITIVE = re.compile(r'key|token|password|secret|authorization', re.I)
# 只取路径形态的 token：绝对路径或 ~ 开头，避免把普通单词当路径。
PATH_TOKEN = re.compile(r'(?<![\w/.-])((?:~|/)[^\s\'"`;,|&()<>]{2,})')
HOME_PREFIX = re.compile(r'^/(?:home|Users)/[^/]+')
MAX_HINT_LENGTH = 160
MAX_HINTS = 4


def redact(value, secrets=None):
    if secrets is None:
        secrets = [v for k, v in os.environ.items() if SENSITIVE.search(k) and len(v) >= 8]
    if isinstance(value, dict):
        return {str(k): MARKER if SENSITIVE.search(str(k)) else redact(v, secrets) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v, secrets) for v in value]
    if isinstance(value, str):
        for secret in sorted(secrets, key=len, reverse=True):
            value = value.replace(secret, MARKER)
        return PATTERN.sub(MARKER, value)
    return value


def resource_hints(params):
    """从参数里提取路径，供控制面做弱关联（只取路径，不取任何内容）。

    为什么要有：归因服务的 TEMPORAL_FEATURE 分支读 summary 里的资源提示，但端侧
    从来不产这个字段——那 0.35 分的弱关联在生产里永远不触发，等于死代码。

    为什么要限制：路径是元数据，但过长的路径会带出项目名、章节名之类的业务信息。
    家目录前缀归一成 ~，超长截断，且最多取前 4 条。
    """
    found: list[str] = []

    def walk(value):
        if isinstance(value, str):
            for match in PATH_TOKEN.finditer(value):
                candidate = HOME_PREFIX.sub('~', match.group(1).rstrip('/.,;:'))
                if len(candidate) > MAX_HINT_LENGTH:
                    candidate = candidate[:MAX_HINT_LENGTH] + '…'
                if candidate != '~' and candidate not in found:
                    found.append(candidate)
        elif isinstance(value, dict):
            for item in value.values():
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(params)
    return found[:MAX_HINTS]


MAX_REDACT_RULES = 32
MAX_REDACT_PATTERN = 256
# 超长字符串不做正则改写：无法给回溯成本设上限，宁可留下覆盖缺口也不拖垮产品执行路径。
MAX_REDACT_INPUT = 65536


def apply_redact_rules(params, rules):
    """按规则把命中的值替换成 ``[redacted:<rule_id>]`` 占位符。

    返回 (改写后的参数, 命中统计)。统计里只有 rule_id、正则摘要与次数，
    不含任何原始值，也不含正则文本。键名不改写，只改字符串值。
    """
    compiled = []
    for index, entry in enumerate(list(rules or [])[:MAX_REDACT_RULES]):
        if not isinstance(entry, dict):
            continue
        pattern = str(entry.get('regex') or '')
        if not pattern or len(pattern) > MAX_REDACT_PATTERN:
            continue
        try:
            rx = re.compile(pattern)
        except re.error:
            continue
        rule_id = re.sub(r'[^A-Za-z0-9_.-]', '_', str(entry.get('rule_id') or 'redact_%d' % index))[:64]
        compiled.append((rule_id, rx, hashlib.sha256(pattern.encode('utf-8')).hexdigest()[:12]))
    counts = {}

    def walk(value):
        if isinstance(value, str):
            if len(value) > MAX_REDACT_INPUT:
                return value
            for rule_id, rx, digest in compiled:
                marker = '[redacted:%s]' % rule_id
                value, hits = rx.subn(lambda _m, _t=marker: _t, value)
                if hits:
                    counts[(rule_id, digest)] = counts.get((rule_id, digest), 0) + hits
            return value
        if isinstance(value, dict):
            return {k: walk(v) for k, v in value.items()}
        if isinstance(value, list):
            return [walk(v) for v in value]
        return value

    rewritten = walk(params)
    matches = [{'rule_id': r, 'pattern_sha256': d, 'count': c} for (r, d), c in counts.items()]
    return rewritten, matches


def summarize(params, *, shadow_matches=None, redact_state=None, redact_matches=None):
    safe = redact(params)
    encoded = json.dumps(safe, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()
    # Values are deliberately excluded; even unrecognised credentials cannot escape.
    names = [k for k in sorted(safe) if re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,63}', k)] if isinstance(safe, dict) else []
    payload = {'parameter_names': names, 'values_omitted': True}
    hints = resource_hints(params)
    if hints:
        payload['resource_hints'] = hints
    if shadow_matches:
        payload['shadow_would_block'] = True
        payload['shadow_matches'] = list(shadow_matches)[:8]
    if redact_state and redact_matches:
        payload[redact_state] = True
        payload['redact_matches'] = list(redact_matches)[:8]
    summary = json.dumps(payload, sort_keys=True)
    return summary, hashlib.sha256(encoded).hexdigest()
