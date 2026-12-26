# coding: utf-8
"""Pack the VS Code client without running third-party install or build scripts."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import tarfile
import time
from urllib.parse import urlparse
import urllib.request
from xml.sax.saxutils import escape, quoteattr
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT / '编辑器' / 'VSCode'
FIXED = (2026, 12, 27, 0, 0, 0)
LIMIT = 8 << 20
FILES = ('README.md', 'package.json', 'extension.cjs', 'bridge.cjs', 'snippets.json',
         'qimo.tmLanguage.json', 'agreement.tmLanguage.json', 'language.json')


def verify(ok, message):
    if not ok:
        raise ValueError(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def dependency(info, cache, offline):
    url = info['resolved']
    u = urlparse(url)
    verify(u.scheme == 'https' and u.netloc == 'registry.npmjs.org' and not u.query
           and u.path.endswith('.tgz'), '需要已锁定的 npm 官方源')
    kind, encoded = info['integrity'].split('-', 1)
    digest = base64.b64decode(encoded, validate=True)
    verify(kind == 'sha512' and len(digest) == 64, '缺少 SHA-512')
    local = (cache / (digest.hex() + '.tgz')) if cache else None
    if local and local.is_file():
        verify(not local.is_symlink() and local.stat().st_size <= LIMIT, '缓存无效')
        body = local.read_bytes()
    else:
        verify(not offline, '离线缓存缺少 ' + url)
        for attempt in range(3):
            try:
                with urllib.request.build_opener(NoRedirect).open(url, timeout=35) as f:
                    body = f.read(LIMIT + 1)
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(1 + attempt)
    verify(len(body) <= LIMIT and hashlib.sha512(body).digest() == digest, '依赖摘要错误 ' + url)
    if local and not local.exists():
        with local.open('xb') as f:
            f.write(body)
    return body


def modules(cache, offline):
    lock = json.loads((CLIENT / 'package-lock.json').read_bytes())['packages']
    cfg = json.loads((CLIENT / 'package.json').read_bytes())
    verify(lock['']['dependencies'] == cfg['dependencies'], '请同步依赖锁')
    for key, info in sorted(lock.items()):
        if not key:
            continue
        verify(re.fullmatch(r'node_modules/(?:@[a-z0-9_-]+/)?[a-z0-9_.-]+', key)
               and '..' not in key and not key.endswith('/.'), '不支持的依赖目录 ' + key)
        used = 0
        files = {}
        body = dependency(info, cache, offline)
        with tarfile.open(fileobj=io.BytesIO(body), mode='r:gz') as tar:
            for member in tar:
                if member.isdir():
                    continue
                p = PurePosixPath(member.name)
                verify(member.isfile() and not p.is_absolute() and p.parts[0] == 'package'
                       and '..' not in p.parts and not re.search(r'[:\\\x00-\x1f]', str(p)),
                       '包内条目必须是相对路径的普通文件')
                if p.suffix.lower() not in ('.js', '.cjs', '.mjs', '.json') and not p.name.lower().startswith(('license', 'notice')):
                    continue
                name = str(p.relative_to('package'))
                used += member.size
                verify(used <= LIMIT and name not in files and len(files) < 1024, '包中过大或重复的条目')
                files[name] = tar.extractfile(member).read()
        data = json.loads(files['package.json'])
        verify(data['version'] == info['version'] and key == 'node_modules/' + data['name']
               and any(n.lower().startswith('license') for n in files), '依赖版本、名称或许可不符')
        print(data['name'], data['version'], data['license'])
        for name, content in files.items():
            yield 'extension/' + key + '/' + name, content


def manifest(p):
    return f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="zh-CN" Id={quoteattr(p["name"])} Version={quoteattr(p["version"])} Publisher={quoteattr(p["publisher"])}/>
    <DisplayName>{escape(p["displayName"])}</DisplayName>
    <Description xml:space="preserve">{escape(p["description"])}</Description>
    <Tags>{escape(','.join(p["keywords"]))}</Tags>
    <Categories>{escape(','.join(p["categories"]))}</Categories>
    <License>extension/LICENSE.txt</License>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value={quoteattr(p["engines"]["vscode"])}/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
  </Assets>
</PackageManifest>
'''.encode('utf-8')


def build(output, cache=None, offline=False):
    verify(output.suffix == '.vsix' and not output.exists(), '请提供新的 .vsix 路径')
    if cache and not offline:
        cache.mkdir(parents=True, exist_ok=True)
    files = {'extension/' + name: (CLIENT / name).read_bytes() for name in FILES}
    files['extension/LICENSE.txt'] = (ROOT / 'LICENSE').read_bytes()
    files['extension.vsixmanifest'] = manifest(json.loads(files['extension/package.json']))
    files.update(modules(cache, offline))
    kinds = {'json': 'application/json', 'vsixmanifest': 'text/xml', 'js': 'application/javascript',
             'cjs': 'application/javascript', 'mjs': 'application/javascript', 'md': 'text/markdown',
             'txt': 'text/plain'}
    types = ['<?xml version="1.0" encoding="utf-8"?>',
             '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">']
    for suffix, mime in sorted(kinds.items()):
        types.append(f'<Default Extension="{suffix}" ContentType="{mime}"/>')
    for name in sorted(files):
        if not PurePosixPath(name).suffix:
            types.append(f'<Override PartName={quoteattr("/" + name)} ContentType="text/plain"/>')
    files['[Content_Types].xml'] = ('\n'.join(types) + '\n</Types>\n').encode('utf-8')
    verify(len({k.casefold() for k in files}) == len(files), '重复文件')
    with zipfile.ZipFile(output, 'x') as archive:
        for name, raw in sorted(files.items()):
            item = zipfile.ZipInfo(name, date_time=FIXED)
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            archive.writestr(item, raw, compress_type=zipfile.ZIP_STORED)
    with zipfile.ZipFile(output) as archive:
        verify(archive.testzip() is None, 'VSIX 回读失败')
    print(output.name, len(files), hashlib.sha256(output.read_bytes()).hexdigest())


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('output', type=Path)
    ap.add_argument('--cache', type=Path)
    ap.add_argument('--offline', action='store_true')
    args = ap.parse_args()
    build(args.output, args.cache, args.offline)
