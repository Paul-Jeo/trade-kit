import {createServer} from 'node:http';
import {once} from 'node:events';
import type {TestContext} from 'node:test';

type Reply = (url: string, options: {headers: {Authorization?: string}; body: string}) => Promise<Response>;

export async function mockTranslationProxy(t: TestContext, reply: Reply) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await reply(req.url!, {
      headers: {Authorization: req.headers.authorization}, body: Buffer.concat(chunks).toString('utf8'),
    });
    res.writeHead(response.status).end(await response.text());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test proxy port');
  const previous = process.env.QUOTE_CHAT_OPENAI_PROXY_URL;
  process.env.QUOTE_CHAT_OPENAI_PROXY_URL = 'http://127.0.0.1:' + address.port;
  process.env.QUOTE_TRANSLATION_BASE_URL = 'http://translation.invalid/v1';
  t.after(() => {
    server.close();
    if (previous === undefined) delete process.env.QUOTE_CHAT_OPENAI_PROXY_URL;
    else process.env.QUOTE_CHAT_OPENAI_PROXY_URL = previous;
    delete process.env.QUOTE_TRANSLATION_BASE_URL;
  });
}
