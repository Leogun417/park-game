'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

async function main() {
  const archive = process.argv[2];
  if (!archive) throw new Error('用法：node scripts/check-release.js <发布包>');
  const dir = mkdtempSync(path.join(tmpdir(), 'park-release-check-'));
  let server;
  try {
    execFileSync('tar', ['-xzf', path.resolve(archive), '-C', dir]);
    execFileSync(process.execPath, ['--check', path.join(dir, 'public', 'generated', 'app.bundle.js')]);
    server = spawn(process.execPath, ['server.js'], {
      cwd: dir,
      env: { ...process.env, DATA_DIR: path.join(dir, 'scratch-data'), HOST: '127.0.0.1', PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    server.stderr.resume();
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('发布包启动超时')), 8000);
      let output = '';
      server.stdout.on('data', chunk => {
        output += chunk;
        const match = /已启动，端口 (\d+)/.exec(output);
        if (match) {
          clearTimeout(timeout);
          resolve(Number(match[1]));
        }
      });
      server.once('error', error => { clearTimeout(timeout); reject(error); });
      server.once('exit', code => { clearTimeout(timeout); reject(new Error('发布包启动失败，退出码 ' + code)); });
    });

    const seen = new Set();
    async function checkModule(url) {
      if (seen.has(url.href)) return;
      seen.add(url.href);
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
      assert.equal(response.status, 200, url.pathname);
      assert.match(response.headers.get('content-type') || '', /javascript/, url.pathname);
      const source = await response.text();
      for (const match of source.matchAll(/^import\s+(?:(?:[^'";]+?)\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm)) {
        await checkModule(new URL(match[1], url));
      }
    }

    const base = 'http://127.0.0.1:' + port;
    const page = await fetch(base, { signal: AbortSignal.timeout(4000) });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /src="\/generated\/app\.bundle\.js(?:\?[^"]*)?"/);
    const bundle = await fetch(new URL('/generated/app.bundle.js', base), { signal: AbortSignal.timeout(4000) });
    assert.equal(bundle.status, 200, '/generated/app.bundle.js');
    assert.match(bundle.headers.get('content-type') || '', /javascript/, '/generated/app.bundle.js');
    assert.ok((await bundle.text()).length > 10000);
    const style = await fetch(new URL('/style.css', base), { signal: AbortSignal.timeout(4000) });
    assert.equal(style.status, 200, '/style.css');
    assert.match(style.headers.get('content-type') || '', /css/, '/style.css');
    await checkModule(new URL('/app.js', base));
    const cars = await fetch(base + '/api/cars', { signal: AbortSignal.timeout(4000) });
    assert.equal(cars.status, 401);
    console.log('发布包独立启动通过，已检查单文件打包产物、' + seen.size + ' 个浏览器源码模块和 API 登录校验。');
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'exit');
      server.kill();
      await closed;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
