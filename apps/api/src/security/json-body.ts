import express, { type Request, type RequestHandler, type Response } from 'express';
import { Readable } from 'node:stream';
import { gunzip, inflate } from 'node:zlib';

type ParsedRequest = Request & { _body?: boolean };
type Verify = (req: Request, res: Response, body: Buffer, encoding: string) => void;

function badEncoding(): Error {
  return Object.assign(new Error('Повреждено сжатое тело запроса: проверьте отправляемые данные'), {
    status: 400,
    type: 'encoding.invalid',
  });
}

function tooLarge(): Error {
  return Object.assign(new Error('Тело запроса слишком велико'), { status: 413, type: 'entity.too.large' });
}

/** Decode the complete bounded input, including bytes after the first frame. */
function decode(body: Buffer, encoding: 'gzip' | 'deflate', limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const decompress = encoding === 'gzip' ? gunzip : inflate;
    decompress(body, { maxOutputLength: limit, info: true }, (error, result) => {
      if (error) {
        reject((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? tooLarge() : badEncoding());
        return;
      }
      // Node's info:true result includes the decoder; @types/node types it as Buffer.
      const { buffer, engine } = result as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
      // zlib accepts zero padding, but can stop at its first zero and ignore garbage
      // after it. Reject that garbage before any application handler sees the JSON.
      if (body.subarray(engine.bytesWritten).some(byte => byte !== 0)) {
        reject(badEncoding());
        return;
      }
      resolve(buffer);
    });
  });
}

/**
 * Keep Express's JSON/charset/verify behavior, but fully validate compressed bodies.
 * body-parser 1.20.9 prevents a crash yet can accept a frame before its corrupt tail.
 * Both the encoded request and decoded output are bounded by the route's limit.
 */
export function jsonBody({ limit, verify }: { limit: number; verify?: Verify }): RequestHandler {
  const json = express.json({ limit, verify });
  const raw = express.raw({ limit, type: 'application/json', inflate: false });
  return (req: ParsedRequest, res, next) => {
    const encoding = req.headers['content-encoding']?.toLowerCase();
    if (req._body || (encoding !== 'gzip' && encoding !== 'deflate') || !req.is('application/json')) {
      json(req, res, next);
      return;
    }

    // Express reads the original encoded stream with its existing length/abort/
    // limit handling. Restore the header before verify, errors, or other routes.
    const originalEncoding = req.headers['content-encoding'];
    req.headers['content-encoding'] = 'identity';
    raw(req, res, error => {
      req.headers['content-encoding'] = originalEncoding;
      if (error) { next(error); return; }
      void decode(req.body as Buffer, encoding, limit).then(body => {
        // Reuse Express's strict JSON parser and charset support over decoded bytes.
        // Never replace the original request: auth, logging and webhook verification
        // retain its URL, headers, socket, and identity.
        const input = Object.assign(Readable.from([body]), {
          headers: { ...req.headers, 'content-encoding': 'identity', 'content-length': String(body.length) },
          method: req.method,
          url: req.url,
          httpVersion: req.httpVersion,
          socket: req.socket,
        }) as unknown as Request;
        const parse = verify ? express.json({ limit, verify: (_input, _response, bytes, charset) => verify(req, res, bytes, charset) }) : json;
        parse(input, res, parseError => {
          input.destroy();
          if (!parseError) req.body = input.body;
          next(parseError);
        });
      }, next).catch(next);
    });
  };
}
