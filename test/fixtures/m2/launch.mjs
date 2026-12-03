import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const root = await realpath(fileURLToPath(new URL('../../../', import.meta.url)));
const fixture = join(root, 'test', 'fixtures', 'm2');
const pinned = '0.2.2-rc.5';
const endpoint = '/api/dsh-memory-fixture/m2';
const launchPattern = /^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?\S+)$/m;

export function redact(message) {
  return message.replace(/https?:\/\/[^\s'"<>]+/gi, '<url>').replace(/(?:Cookie|Authorization):[^\r\n]+/gi, '<credential header>');
}

export async function withScratchWeb(run, { memoryConfig, extraOverlay } = {}) {
  process.umask(0o077);
  const parent = join(root, '.scratch');
  await mkdir(parent, { mode: 0o700, recursive: true });
  assert.equal(await realpath(parent), parent, 'refuse a symlinked scratch parent');
  const scratch = await mkdtemp(join(parent, 'm2.'));
  assert.equal(await realpath(scratch), scratch);
  const project = join(scratch, 'project');
  const env = {
    PATH: process.env.PATH,
    HOME: join(scratch, 'home'), TMPDIR: join(scratch, 'tmp'),
    DSH_HOME: scratch, DSH_AGENTS_HOME: join(scratch, 'agents-home'), DSH_MEMORY_M2_SCRATCH: scratch,
    DSH_TELEMETRY_DISABLED: '1', XDG_CACHE_HOME: join(scratch, 'xdg-cache'),
    XDG_DATA_HOME: join(scratch, 'xdg-data'), XDG_CONFIG_HOME: join(scratch, 'xdg-config'),
    npm_config_offline: 'true', npm_config_registry: 'http://127.0.0.1:9/',
    npm_config_cache: join(scratch, 'npm-cache'), npm_config_userconfig: join(scratch, 'home', '.npmrc'),
    npm_config_globalconfig: join(scratch, 'home', 'global.npmrc'),
    npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
    COREPACK_ENABLE_NETWORK: '0', COREPACK_HOME: join(scratch, 'corepack'),
    LANG: 'C.UTF-8', TZ: 'UTC', NO_COLOR: '1',
  };
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('M2 fixture interrupted'));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  let server;
  let serverExit;
  const signal = ms => AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]);
  let launchCount = 0;
  const stopServer = async () => {
    if (!server) return;
    server.kill('SIGTERM');
    if (!await Promise.race([serverExit, delay(4000, null, { ref: false })])) {
      server.kill('SIGKILL');
      await serverExit;
    }
    server = undefined;
  };
  const command = async (file, args, cwd = project) => {
    try {
      return (await exec(file, args, { env, cwd, signal: signal(45000), maxBuffer: 4 * 1024 * 1024 })).stdout;
    } catch (error) {
      throw new Error(redact(
        file + ' ' + args[0] + ' failed: ' + (error.stderr?.trim().slice(-3000) || error.message),
      ));
    }
  };
  const pack = async (source, { expectYaml = false } = {}) => {
    const [manifest] = JSON.parse(await command('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', scratch, source]));
    assert.equal(basename(manifest.filename), manifest.filename);
    if (expectYaml) {
      assert.ok(manifest.files.some(file => file.path === 'node_modules/yaml/package.json'), 'offline pack omitted YAML');
    }
    return join(scratch, manifest.filename);
  };
  try {
    for (const dir of [project, env.HOME, env.TMPDIR, env.DSH_AGENTS_HOME, env.XDG_CACHE_HOME, env.XDG_DATA_HOME, env.XDG_CONFIG_HOME]) {
      await mkdir(dir, { mode: 0o700 });
    }
    assert.equal((await command('dsh', ['--version'])).trim(), pinned, 'unexpected installed DSH version');

    // Pack exactly the published file list. If the bundle has an npm runtime
    // dependency, re-pack its identical files with the locally installed,
    // lockfile-pinned dependency included, so DSH's pnpm does not use a registry.
    const original = await pack(root);
    let production = original;
    const stage = join(scratch, 'stage');
    await mkdir(stage, { mode: 0o700 });
    await command('tar', ['-xzf', original, '-C', stage]);
    const pkg = join(stage, 'package');
    const manifestFile = join(pkg, 'package.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    const dependencies = Object.keys(manifest.dependencies ?? {});
    if (dependencies.length) {
      assert.deepEqual(dependencies, ['yaml'], 'update fixture packaging for new runtime dependencies');
      const yaml = join(root, 'node_modules', 'yaml');
      const localVersion = JSON.parse(await readFile(join(yaml, 'package.json'), 'utf8')).version;
      const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
      assert.equal(localVersion, lock.packages['node_modules/yaml'].version, 'use lockfile-installed YAML, not a download');
      await mkdir(join(pkg, 'node_modules'), { mode: 0o700 });
      await cp(yaml, join(pkg, 'node_modules', 'yaml'), { recursive: true, dereference: true });
      manifest.bundleDependencies = dependencies;
      await writeFile(manifestFile, JSON.stringify(manifest));
      production = await pack(pkg, { expectYaml: true });
    }
    const adapter = await pack(fixture);
    const install = async profile => {
      await command('dsh', ['--profile', profile, '--from-default-profile', 'web', '--dump-config']);
      for (const archive of [production, adapter]) {
        await command('dsh', ['plugin', '--profile', profile, 'add', 'file:' + archive]);
      }
    };
    const patches = ['--patch', join(fixture, 'scratch.patch.yml')];
    if (memoryConfig !== undefined || extraOverlay !== undefined) {
      const custom = join(scratch, 'test-overlay.yml');
      const text = memoryConfig === undefined ? '' : '- id: dsh-memory\n  config: '+JSON.stringify(memoryConfig)+'\n';
      await writeFile(custom, text+(extraOverlay??''), {mode:0o600,flag:'wx'});
      patches.push('--patch',custom);
    }
    const start = async profile => {
      await stopServer();
      const config = await command('dsh', ['--profile', profile, ...patches, '--dump-config']);
      assert.match(config, /name:\s*['"]?@local\/dsh-memory-m2-fixture/, 'scratch composition did not select the fixture bundle');
      const logPath = join(scratch, 'server-' + ++launchCount + '.log');
      const log = await open(logPath, 'wx', 0o600);
      try {
        server = spawn('dsh', ['--profile', profile, ...patches, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
          cwd: project, env: { ...env, NODE_OPTIONS: '--import=' + new URL('./loopback-only.mjs', import.meta.url).href },
          stdio: ['ignore', log.fd, log.fd],
        });
        serverExit = new Promise(resolve => {
          server.once('exit', (code, signal) => resolve({ code, signal }));
          server.once('error', () => resolve({ code: 'spawn failure' }));
        });
      } finally { await log.close(); }
      let url;
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const printed = (await readFile(logPath, 'utf8')).match(launchPattern)?.[1];
        if (printed) { url = new URL(printed); break; }
        const state = await Promise.race([serverExit, delay(100, null, { signal: controller.signal })]);
        if (state !== null) throw new Error('scratch Web exited during startup (' + (state.code ?? state.signal) + ')');
      }
      assert.ok(url, 'scratch Web did not publish a loopback owner URL');
      assert.equal(url.hostname, '127.0.0.1');
      assert.ok(url.port && url.port !== '3080', 'refuse active Web port');
      assert.equal(url.username + url.password, '');
      const base = url.origin + endpoint;
      const anonymous = await fetch(base, { redirect: 'manual', signal: signal(5000) });
      assert.equal(anonymous.status, 401);
      const anonymousMutation = await fetch(base + '/control', { method: 'POST', body: '{}', redirect: 'manual', signal: signal(5000) });
      assert.equal(anonymousMutation.status, 401);
      const login = await fetch(url, { redirect: 'manual', signal: signal(5000) });
      const cookie = login.headers.getSetCookie()[0]?.split(';')[0];
      assert.ok(cookie, 'scratch owner login did not mint a cookie');
      const readyDeadline = Date.now() + 5000;
      let ready = false;
      do {
        const ping = await fetch(base, { headers: { Cookie: cookie }, redirect: 'manual', signal: signal(5000) });
        if (ping.body) await ping.body.cancel();
        ready = ping.status === 200;
        if (!ready) await delay(100, null, { signal: controller.signal });
      } while (!ready && Date.now() < readyDeadline);
      assert.ok(ready, 'scratch fixture owner route never mounted');
      const request = async data => {
        const response = await fetch(data ? base + '/control' : base, {
          method: data ? 'POST' : 'GET',
          headers: { Cookie: cookie, ...(data ? { 'Content-Type': 'application/json' } : {}) },
          body: data ? JSON.stringify(data) : undefined,
          redirect: 'manual', signal: signal(12000),
        });
        const type = response.headers.get('content-type');
        const result = type?.includes('application/json') ? await response.json() : undefined;
        assert.equal(response.status, 200, 'M2 fixture HTTP ' + response.status + (result?.error ? ': ' + result.error : ''));
        assert.ok(result, 'M2 fixture must return a JSON body');
        return result;
      };
      const http = async (path, options = {}, {anonymous: guest = false} = {}) => {
        assert.ok(typeof path==='string' && path.startsWith('/api/dsh-memory/'), 'refuse non-Memory URL');
        const target=new URL(path,url.origin);
        assert.equal(target.origin,url.origin);
        assert.ok(target.pathname.startsWith('/api/dsh-memory/'));
        const headers=new Headers(options.headers);
        if (!guest) headers.set('Cookie',cookie);
        return fetch(target,{...options,headers,redirect:'manual',signal:signal(12000)});
      };
      // Kept private within the acceptance driver; never log a launch credential.
      return { request, http, launchUrl: url.toString(), scratch, project, profile, memoryRoot: join(scratch, 'profiles', profile, 'memories') };
    };
    const primary = 'memory-m2';
    const secondary = 'memory-m2-secondary';
    await install(primary);
    return await run(await start(primary), {
      restart: () => start(primary),
      async secondProfile() {
        await stopServer();
        await install(secondary);
        return start(secondary);
      },
      async uninstall() {
        await stopServer();
        await command('dsh', ['plugin', '--profile', primary, 'remove', manifest.name]);
        return start(primary);
      },
    });
  } finally {
    try {
      await stopServer();
      if (process.env.M2_KEEP_SCRATCH === '1') console.error('kept scratch:', scratch);
      else await rm(scratch, { recursive: true, force: true });
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
}
