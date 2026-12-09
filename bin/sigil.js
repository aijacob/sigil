#!/usr/bin/env node
import { main } from '../src/cli.js';

// Exit quietly when output is piped into something that closes early (sigil runs | head).
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err) => {
    if (err.code === 'EPIPE') process.exit(process.exitCode || 0);
    throw err;
  });
}

await main(process.argv.slice(2));
