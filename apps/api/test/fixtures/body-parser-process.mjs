// A real child process: an uncaught Gunzip error must fail the regression.
import express from 'express';
import http from 'node:http';
import { deflateSync, gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { requireAuth } from '../../src/auth/middleware.ts';
import { jsonBody } from '../../src/security/json-body.ts';
import { captureRawBody } from '../../src/git/webhook.ts';

const require = createRequire(import.meta.url);
const parserVersion = createRequire(require.resolve('express'))('body-parser/package.json').version;
const app = express();
app.use('/small', jsonBody({ limit: 256 }));
app.use('/webhook', jsonBody({ limit: 5 * 1024 * 1024, verify: captureRawBody }));
app.use(jsonBody({ limit: 5 * 1024 * 1024 }));
app.post('/protected', requireAuth, (_req, res) => res.json({ ok: true }));
app.post('/json', (req, res) => res.json(req.body));
app.post('/small', (req, res) => res.json(req.body));
app.post('/webhook', (req, res) => res.json({ raw: req.rawBody.toString(), body: req.body, encoding: req.headers['content-encoding'] }));
app.use((err, _req, res, _next) => {
  res.status(err.status || 500).json({ error: 'Некорректное тело запроса' });
});

const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const { port } = server.address();

function request(body, encoding, path = '/json', contentType = 'application/json') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path, method: 'POST',
      headers: {
        'content-type': contentType,
        'content-length': body.length,
        ...(encoding ? { 'content-encoding': encoding } : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
      res.on('error', reject);
    });
    req.setTimeout(3000, () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

try {
  const json = Buffer.from(JSON.stringify({ ok: true }));
  // Exact upstream repro, including the zero before the large trailing chunk.
  // The wrapper must reject the tail; 1.20.9 alone accepts the first frame.
  const trailing = Buffer.concat([gzipSync(json), Buffer.from([0]), Buffer.alloc(100 * 1024, 0x58)]);
  const corrupt = gzipSync(json);
  corrupt[0] ^= 0xff;
  const result = {
    parserVersion,
    trailing: await request(trailing, 'gzip'),
    deflateTrailing: await request(Buffer.concat([deflateSync(json), Buffer.from([0, 0x58])]), 'deflate'),
    gzipPadding: await request(Buffer.concat([gzipSync(json), Buffer.alloc(32)]), 'gzip'),
    corrupt: await request(corrupt, 'gzip'),
    gzip: await request(gzipSync(json), 'gzip'),
    deflate: await request(deflateSync(json), 'deflate'),
    json: await request(json),
    unauthorized: await request(gzipSync(json), 'gzip', '/protected'),
    unknownEncoding: await request(json, 'br'),
    invalidJson: await request(gzipSync(Buffer.from('{bad')), 'gzip'),
    scalarJson: await request(gzipSync(Buffer.from('true')), 'gzip'),
    unsupportedCharset: await request(gzipSync(json), 'gzip', '/json', 'application/json; charset=iso-8859-1'),
    utf16: await request(gzipSync(Buffer.from('{"ok":true}', 'utf16le')), 'gzip', '/json', 'application/json; charset=utf-16le'),
    smallValid: await request(gzipSync(json), 'gzip', '/small'),
    inflatedLimit: await request(gzipSync(Buffer.from(JSON.stringify({ text: 'x'.repeat(300) }))), 'gzip', '/small'),
    encodedLimit: await request(Buffer.concat([gzipSync(json), Buffer.alloc(300)]), 'gzip', '/small'),
    webhook: await request(gzipSync(json), 'gzip', '/webhook'),
    plainWebhook: await request(json, undefined, '/webhook'),
  };
  // A response alone did not prove survival in the original reproduction.
  await new Promise(resolve => setTimeout(resolve, 100));
  result.after = await request(json);
  console.log(JSON.stringify(result));
} finally {
  await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
}
