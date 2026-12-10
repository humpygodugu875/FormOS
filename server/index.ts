import { createServer } from 'node:http';
import { loadServerEnv, HealthResponseSchema } from './env.js';

const env = loadServerEnv(process.env);

const server = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', env.CLIENT_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && req.url === '/api/health') {
    const payload = HealthResponseSchema.parse({
      status: 'ok',
      service: 'formos-server',
      geminiConfigured: env.GEMINI_API_KEY.trim().length > 0,
      timestamp: new Date().toISOString(),
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(env.PORT, () => {
  console.log(`[formos-server] listening on http://localhost:${env.PORT}`);
});
