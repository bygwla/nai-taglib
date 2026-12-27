/**
 * NAI 出图传输层：自己走 HTTP CONNECT 隧道 + OpenSSL，不依赖 curl/schannel。
 *
 * 背景：这台机器上 curl.exe 走代理能建隧道，但 schannel 报
 * SEC_E_NO_CREDENTIALS（沙箱/受限令牌下拿不到客户端凭据），所有 HTTPS 都是 000。
 * Node 自己的 tls 用自带 OpenSSL + 内置 CA，没有这个毛病；
 * 但 Node 的 fetch 不读系统代理，所以这里手写 CONNECT。
 */
import net from 'node:net';
import tls from 'node:tls';

/** 建一条经代理的 TLS 连接 */
function tlsOverProxy(host, port, proxyUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    if (!proxyUrl) {
      const t = tls.connect({ host, port, servername: host }, () => {
        if (settled) return;
        settled = true;
        resolve(t);
      });
      t.setTimeout(timeoutMs, () => { t.destroy(); fail(new Error('TLS 握手超时')); });
      t.once('error', fail);
      return;
    }
    const pu = new URL(proxyUrl);
    const sock = net.connect({ host: pu.hostname, port: Number(pu.port) || 80 });
    sock.setTimeout(timeoutMs, () => { sock.destroy(); fail(new Error('连代理超时')); });
    sock.once('error', fail);
    sock.once('connect', () => {
      sock.write('CONNECT ' + host + ':' + port + ' HTTP/1.1\r\nHost: ' + host + ':' + port + '\r\n\r\n');
      let buf = Buffer.alloc(0);
      const onData = (d) => {
        buf = Buffer.concat([buf, d]);
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        sock.removeListener('data', onData);
        sock.setTimeout(0);
        const head = buf.subarray(0, idx).toString('latin1');
        const m = /^HTTP\/1\.[01] (\d{3})/.exec(head);
        if (!m || m[1] !== '200') return fail(new Error('代理隧道失败：' + head.split('\r\n')[0]));
        const rest = buf.subarray(idx + 4);
        const t = tls.connect({ socket: sock, servername: host }, () => {
          if (settled) return;
          settled = true;
          resolve(t);
        });
        t.once('error', fail);
        if (rest.length) t.unshift ? t.unshift(rest) : null;
      };
      sock.on('data', onData);
    });
  });
}

/** 解 chunked */
function dechunk(buf) {
  const out = [];
  let p = 0;
  while (p < buf.length) {
    const nl = buf.indexOf('\r\n', p);
    if (nl < 0) break;
    const size = parseInt(buf.subarray(p, nl).toString('latin1').trim(), 16);
    if (!Number.isFinite(size)) break;
    if (size === 0) break;
    out.push(buf.subarray(nl + 2, nl + 2 + size));
    p = nl + 2 + size + 2;
  }
  return Buffer.concat(out);
}

/**
 * POST 一个 JSON，返回 { status, body: Buffer }
 * proxyUrl 形如 http://127.0.0.1:7897
 */
export function postJsonNoCurl(url, headers, bodyStr, proxyUrl, timeoutMs = 300000) {
  const u = new URL(url);
  const host = u.hostname;
  const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  const path = u.pathname + (u.search || '');
  const payload = Buffer.from(bodyStr, 'utf8');
  return tlsOverProxy(host, port, proxyUrl, Math.min(timeoutMs, 60000)).then((t) => new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { t.destroy(); } catch { /* ignore */ }
      reject(err);
    };
    const chunks = [];
    t.setTimeout(timeoutMs, () => fail(new Error('请求超时')));
    t.once('error', fail);
    t.on('data', (d) => chunks.push(d));
    t.on('end', () => {
      if (settled) return;
      settled = true;
      const all = Buffer.concat(chunks);
      const idx = all.indexOf('\r\n\r\n');
      if (idx < 0) return reject(new Error('响应没有头部：' + all.subarray(0, 200).toString('utf8')));
      const head = all.subarray(0, idx).toString('latin1');
      let body = all.subarray(idx + 4);
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(head);
      const status = m ? Number(m[1]) : 0;
      if (/transfer-encoding:\s*chunked/i.test(head)) body = dechunk(body);
      resolve({ status, body });
    });
    const reqHead = [
      'POST ' + path + ' HTTP/1.1',
      'Host: ' + host,
      'Accept: */*',
      'Content-Type: application/json',
      'Content-Length: ' + payload.length,
      ...Object.entries(headers || {}).map(([k, v]) => k + ': ' + v),
      'Connection: close',
      '', '',
    ].join('\r\n');
    t.write(reqHead);
    t.write(payload);
  }));
}
