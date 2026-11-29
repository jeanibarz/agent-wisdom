#!/usr/bin/env node
// `wisdom` entry point: a thin wrapper over the library in ./wisdom.ts.
import { runWisdomCli } from './wisdom.js';

process.exitCode = runWisdomCli(process.argv.slice(2));
