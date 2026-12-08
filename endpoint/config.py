"""配置只存在端点私有目录；令牌不经命令行传递；含文件权限自检。"""
import json
import os
import stat
from pathlib import Path
from urllib.parse import urlparse


def check_permissions(path: Path, state_dir: Path) -> list[str]:
    """检查端点配置文件、私有目录与已落盘规则包是否对同组/其他用户开放。"""
    issues: list[str] = []
    checks = [
        (path, 'config_mode_too_permissive'),
        (state_dir, 'state_dir_mode_too_permissive'),
        (state_dir / 'rule_bundle.json', 'bundle_mode_too_permissive'),
    ]
    for target, code in checks:
        try:
            mode = stat.S_IMODE(target.stat().st_mode)
        except OSError:
            continue
        if mode & 0o077:
            issues.append(f'{code}:{oct(mode)}')
    return issues


def load():
    path = Path(os.environ.get('ASGP_ENDPOINT_CONFIG', str(Path.home()/'.asgp/endpoint/config.json')))
    data = json.loads(path.read_text())
    url = urlparse(data['server_base_url'])
    if url.scheme != 'https' and not (url.scheme == 'http' and url.hostname in ('127.0.0.1', 'localhost', '::1')):
        raise ValueError('HTTPS required except loopback SSH tunnel')
    data.setdefault('state_dir', str(path.parent))
    data.setdefault('fail_mode', 'observe')
    issues = check_permissions(path, Path(data['state_dir']))
    data['_permission_issues'] = issues
    strict = data.get('strict_file_permissions')
    enforce = bool(strict) if strict is not None else bool(data.get('device_token'))
    if enforce and issues:
        raise PermissionError('endpoint_file_permissions_too_permissive:' + ','.join(issues))
    return data
