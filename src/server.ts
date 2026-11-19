import { loadConfig } from './config.js';
import { loadDotEnv } from './env.js';
import { createApp } from './app.js';
import { createLlmProvider } from './llm/factory.js';
import { createStore } from './services/create-store.js';

loadDotEnv();
const config = loadConfig();
const store = createStore(config);
const llm = createLlmProvider(config);
const app = createApp({ config, store, llm });

const server = app.listen(config.port, config.host, () => {
  const mode = config.llm.provider === 'stub' ? ' (MODE STUB: output bukan hasil model nyata)' : '';
  console.log(`job-seeker berjalan di http://${config.host}:${config.port} — LLM: ${llm.name}/${llm.model}${mode}`);
});

function shutdown(signal: string): void {
  console.log(`Menerima ${signal}, menutup server.`);
  server.close(() => {
    void store.close().finally(() => process.exit(0));
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
