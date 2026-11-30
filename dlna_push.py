#!/usr/bin/env python3
"""把音频 URL 推送到局域网 DLNA 渲染器（小爱音箱）播放。

用法:
  dlna_push.py <url> [标题]          播放（自动发现音箱）
  dlna_push.py <url> [标题] play     播放
  dlna_push.py x stop                停止
  dlna_push.py --discover            仅列出发现的渲染器
  dlna_push.py --set <ip:port|url>   手动指定渲染器（覆盖自动发现）

自动发现通过 SSDP (M-SEARCH) 查找 MediaRenderer，按 friendlyName 含
「小爱 / 音箱 / Mi AI SoundBox」优先匹配，结果缓存 1 小时。
"""
import sys, os, re, json, time, socket, urllib.request, urllib.parse

CACHE = '/root/.dlna_renderer_cache.json'
CACHE_TTL = 3600
MANUAL = '/root/.dlna_renderer_manual'
NS = 'urn:schemas-upnp-org:service:AVTransport:1'
PREFER = ('小爱', '音箱', 'mi ai soundbox', 'soundbar', 'S12')


def ssdp_discover(timeout=4):
    """SSDP 发现所有 MediaRenderer，返回 [(url, friendlyName, modelName)]。"""
    msg = ('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\n'
           'MAN: "ssdp:discover"\r\nMX: 2\r\n'
           'ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n')
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    locations = set()
    try:
        sock.sendto(msg.encode(), ('239.255.255.250', 1900))
        end = time.time() + timeout
        while time.time() < end:
            try:
                data, _ = sock.recvfrom(4096)
                for line in data.decode('utf-8', 'ignore').split('\r\n'):
                    if line.lower().startswith('location:'):
                        locations.add(line.split(':', 1)[1].strip())
            except socket.timeout:
                break
    finally:
        sock.close()

    devices = []
    for loc in locations:
        try:
            xml = urllib.request.urlopen(loc, timeout=5).read().decode('utf-8', 'ignore')
            name = (re.search(r'<friendlyName>(.*?)</friendlyName>', xml, re.S) or [None, ''])[1].strip()
            model = (re.search(r'<modelName>(.*?)</modelName>', xml, re.S) or [None, ''])[1].strip()
            sm = re.search(r'<serviceType>\s*' + re.escape(NS) + r'\s*</serviceType>.*?<controlURL>(.*?)</controlURL>', xml, re.S)
            if not sm:
                continue
            control = urllib.parse.urljoin(loc, sm.group(1).strip())
            devices.append({'url': loc, 'control': control, 'name': name, 'model': model})
        except Exception:
            continue
    return devices


def pick_renderer(refresh=False):
    """按优先级选出渲染器的 control URL。"""
    if os.path.exists(MANUAL):
        manual = open(MANUAL).read().strip()
        if manual:
            return manual, 'manual'

    if not refresh and os.path.exists(CACHE):
        try:
            c = json.load(open(CACHE))
            if time.time() - c.get('ts', 0) < CACHE_TTL and c.get('control'):
                return c['control'], c.get('name', 'cached')
        except Exception:
            pass

    devices = ssdp_discover()
    if not devices:
        raise RuntimeError('未发现 DLNA 渲染器（MediaRenderer）')

    devices.sort(key=lambda d: any(p.lower() in (d['name'] + d['model']).lower() for p in PREFER), reverse=True)
    best = devices[0]
    json.dump({'control': best['control'], 'name': best['name'], 'ts': time.time()}, open(CACHE, 'w'))
    return best['control'], best['name']


def soap(control, action, body):
    data = ('<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
            's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
            '<u:%s xmlns:u="%s">%s</u:%s></s:Body></s:Envelope>' % (action, NS, body, action)).encode()
    req = urllib.request.Request(control, data=data, headers={
        'Content-Type': 'text/xml; charset="utf-8"', 'SOAPACTION': '"%s#%s"' % (NS, action)})
    out = urllib.request.urlopen(req, timeout=15).read().decode('utf-8', 'ignore')
    if '<Error' in out or 'Error>' in out:
        m = re.search(r'<errorDescription>(.*?)</errorDescription>', out)
        raise RuntimeError(m.group(1) if m else out[:200])


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__); sys.exit(1)

    if args[0] == '--discover':
        for d in ssdp_discover():
            print('%s | %s | %s' % (d['name'], d['model'], d['control']))
        return

    if args[0] == '--set':
        if len(args) < 2:
            print('usage: dlna_push.py --set <ip:port|url>'); sys.exit(1)
        target = args[1]
        if target.startswith('http'):
            url = target
        else:
            base = 'http://' + target
            found = ssdp_discover()
            match = [d for d in found if target in d['url']]
            if match:
                url = match[0]['control']
            else:
                xml = urllib.request.urlopen(base + '/', timeout=5).read().decode('utf-8', 'ignore')
                sm = re.search(r'<serviceType>\s*' + re.escape(NS) + r'\s*</serviceType>.*?<controlURL>(.*?)</controlURL>', xml, re.S)
                url = urllib.parse.urljoin(base, sm.group(1).strip())
        open(MANUAL, 'w').write(url)
        try: os.remove(CACHE)
        except OSError: pass
        print('SET:', url)
        return

    url = args[0]
    title = args[1] if len(args) > 1 and args[1] not in ('play', 'stop') else 'MCP 播放'
    mode = args[2] if len(args) > 2 else (args[1] if len(args) > 1 and args[1] in ('play', 'stop') else 'play')

    control, name = pick_renderer()
    if mode == 'stop':
        soap(control, 'Stop', '<InstanceID>0</InstanceID>')
        print('STOPPED:', name)
        return

    meta = ('<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/"><item id="0" parentID="-1" restricted="1">'
            '<dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">%s</dc:title><res>%s</res></item></DIDL-Lite>' % (esc(title), esc(url)))
    soap(control, 'SetAVTransportURI',
         '<InstanceID>0</InstanceID><CurrentURI>%s</CurrentURI><CurrentURIMetaData>%s</CurrentURIMetaData>' % (esc(url), esc(meta)))
    soap(control, 'Play', '<InstanceID>0</InstanceID><Speed>1</Speed>')
    print('PLAYING:', title, '|', name)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print('ERROR:', type(e).__name__, e)
        sys.exit(1)
