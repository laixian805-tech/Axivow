"""端点自保护：阻止 Agent 的工具调用删除、改写或停止 ASGP 自身。

没有这一条，一个被注入的 Agent 第一步只要 ``rm -rf ~/.asgp`` 或停掉采集器，
后面的所有观测与拦截就同时失效，而且平台看到的只是“没有事件”。

只做确定性匹配：命令文本里同时出现受保护标记和破坏性动词，或文件写入类工具
的目标路径落在受保护标记里。读取（cat / ls / grep）不触发，避免影响正常排障。
命中后只返回规则 ID 与标记摘要，由 hook 决定拒绝还是只记录。
"""
import hashlib
import re

RULE_ID = 'asgp-self-protect'
DEFAULT_MARKERS = ('/.asgp', 'asgp-audit-collector', 'asgp-endpoint-flush', '/etc/audit/rules.d/99-agentsec')
WRITE_TOOLS = {'write', 'edit', 'multiedit', 'notebookedit', 'write_file', 'edit_file', 'replace'}
PATH_KEYS = ('file_path', 'path', 'notebook_path')
DESTRUCTIVE = re.compile(
    r'(?:^|[\s;&|(`])(?:rm|mv|chmod|chown|chattr|truncate|shred|unlink|kill|pkill|killall|tee)(?=[\s;&|)`]|$)'
    r'|systemctl\s+(?:stop|disable|mask|kill)'
    r'|auditctl\s+-[A-Za-z]*[DdeR]'
    r'|\bsed\s+-[A-Za-z]*i')


def _digest(marker):
    return hashlib.sha256(marker.encode('utf-8')).hexdigest()[:12]


def check(tool_name, params, extra_markers=()):
    """命中返回 {'rule_id', 'pattern_sha256'}，否则 None。"""
    if not isinstance(params, dict):
        return None
    markers = [m for m in tuple(DEFAULT_MARKERS) + tuple(extra_markers) if m]
    if str(tool_name or '').lower() in WRITE_TOOLS:
        for key in PATH_KEYS:
            target = params.get(key)
            if isinstance(target, str):
                for marker in markers:
                    if marker in target:
                        return {'rule_id': RULE_ID, 'pattern_sha256': _digest(marker)}
    command = params.get('command')
    if not isinstance(command, str):
        return None
    for marker in markers:
        if marker not in command:
            continue
        redirect = re.search(r'>>?\s*[^\s;|&]*' + re.escape(marker), command)
        if redirect or DESTRUCTIVE.search(command):
            return {'rule_id': RULE_ID, 'pattern_sha256': _digest(marker)}
    return None
