#!/usr/bin/env node
import { loadSources, saveSources } from './lib/sources.mjs';
import { runSource } from './lib/runner.mjs';
import { exportPool } from './lib/export.mjs';
import { LANE_COUNTRIES } from './lib/export-map.mjs';

function argValue(args, name, fallback = '') {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? (args[index + 1] ?? fallback) : fallback;
}

function flag(args, name) {
  return args.includes(`--${name}`);
}

async function run(args) {
  const sources = loadSources();
  const id = argValue(args, 'source', 'fiata');
  const source = sources.find(item => item.id === id);
  if (!source) throw new Error(`未知采集源：${id}`);

  const lane = argValue(args, 'lane');
  const countries = argValue(args, 'countries') || (LANE_COUNTRIES[lane] ?? []).join(',');
  if (countries) source.countries = countries;
  if (flag(args, 'full')) source.full = true;
  source.shardDays = 1;

  const dry = flag(args, 'dry-run');
  const result = await runSource(source, { dry });
  if (!dry) {
    source.lastRunAt = new Date().toISOString();
    source.lastResult = {
      at: source.lastRunAt,
      ok: result.ok,
      mode: 'run',
      fetched: result.fetched ?? 0,
      written: result.written ?? 0,
      inserted: result.inserted ?? 0,
      updated: result.updated ?? 0,
      withEmail: result.withEmail ?? 0,
      withPerson: result.withPerson ?? 0,
      ms: result.ms,
      error: result.error ?? null,
    };
    if (result.nextCursor !== undefined) source.cursor = result.nextCursor;
    saveSources(sources);
  }
  return { source: id, lane, countries, dry, result };
}

async function main() {
  const [, , command = 'help', ...args] = process.argv;
  if (command === 'help') {
    console.log('commands: run | pull | export');
    console.log('pull: node tools/source-hub/cli.mjs pull --source fiata --lane latam --countries PE,CL --out path.xlsx');
    console.log('export: node tools/source-hub/cli.mjs export --lane eu --out path.xlsx');
    return;
  }
  if (command === 'export') {
    console.log(JSON.stringify(await exportPool({
      lane: argValue(args, 'lane'),
      source: argValue(args, 'source'),
      country: argValue(args, 'country'),
      search: argValue(args, 'search'),
      hasEmail: flag(args, 'has-email'),
      out: argValue(args, 'out'),
    }), null, 2));
    return;
  }
  if (command !== 'run' && command !== 'pull') throw new Error('commands: run | pull | export');

  const collected = await run(args);
  console.log(JSON.stringify(collected, null, 2));
  if (collected.dry || !collected.result.ok || command === 'run') return;
  console.log(JSON.stringify(await exportPool({
    lane: argValue(args, 'lane'),
    source: argValue(args, 'source', 'fiata'),
    out: argValue(args, 'out'),
  }), null, 2));
}

main().catch(error => {
  console.error(`ERROR ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
