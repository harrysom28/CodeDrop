import { createServer } from 'node:http';
import { config } from './config.js';
import { connectDb } from './db.js';
import { createApp } from './app.js';
import { buildRegistry } from './services/resolvers.js';

await connectDb();
const app = createApp({ registry: buildRegistry() });
const server = createServer(app);
server.listen(config.PORT, () => {
  console.log(`CodeDrop API on :${config.PORT} (backend: supabase, auth: ${config.AUTH_MODE})`);
});
