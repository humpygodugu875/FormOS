import { createServer } from 'node:http';
import { loadServerEnv } from './env.js';
import { handleFormosHttpRequest } from './trainingProfileRoute.js';
import { attachVoiceWebSocketServer } from './voiceSocket.js';

const env = loadServerEnv(process.env, { loadDotEnv: true });

export function createFormosServer(serverEnv = env) {
  const server = createServer((req, res) => {
    void handleFormosHttpRequest(req, res, serverEnv);
  });
  attachVoiceWebSocketServer(server, serverEnv);
  return server;
}

const server = createFormosServer(env);

server.listen(env.PORT, () => {
  console.log(`[formos-server] listening on http://localhost:${env.PORT}`);
});
