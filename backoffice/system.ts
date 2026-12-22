import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Machine specs and capacity for the System tab.
 *
 * Read-only, and spawns nothing: everything comes from node:os, statfs(2) and
 * two files under /proc and /etc. ops.ts stays the only module that runs a
 * process, and a status screen has no business shelling out to `df` or `free`
 * for numbers the kernel hands over directly.
 *
 * Linux is the target (the droplet). On anything else the /proc and
 * /etc/os-release reads miss and the fallbacks below take over, so `yarn dev`
 * on a laptop still renders the tab, with memory marked as approximate.
 */

const REPO_ROOT = path.join(__dirname, '..');

export interface Volume {
  /** The paths that resolved to this filesystem, in the order they were probed. */
  paths: string[];
  totalBytes: number;
  usedBytes: number;
  /** What an unprivileged process can still write. Excludes root's reserve. */
  availableBytes: number;
  /** Space only root can use (ext4 keeps ~5% back). Zero where there is none. */
  reservedBytes: number;
}

export interface SystemInfo {
  hostname: string;
  os: string;
  kernel: string;
  arch: string;
  cpu: { model: string; cores: number; speedMHz: number | null };
  /** 1, 5 and 15 minute averages. Meaningful beside `cpu.cores`, not alone. */
  loadAverage: [number, number, number];
  uptimeSeconds: number;
  node: string;
  memory: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    /**
     * True when the figure came from os.freemem() rather than MemAvailable.
     * freemem counts page cache as used, so it overstates pressure badly.
     */
    approximate: boolean;
  };
  swap: { totalBytes: number; usedBytes: number } | null;
  volumes: Volume[];
  /** Per-volume failures, reported rather than thrown so one bad path can't blank the tab. */
  errors: string[];
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** PRETTY_NAME from /etc/os-release, e.g. "Ubuntu 24.04.1 LTS". */
async function osName(): Promise<string> {
  const text = await readText('/etc/os-release');
  const match = text?.match(/^PRETTY_NAME="?([^"\n]*)"?$/m);
  return match?.[1] || `${os.type()} ${os.release()}`;
}

/** /proc/meminfo values are in kB; returns bytes, keyed by field name. */
function parseMeminfo(text: string): Map<string, number> {
  const fields = new Map<string, number>();
  for (const line of text.split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)\s*kB/);
    if (match) fields.set(match[1], Number(match[2]) * 1024);
  }
  return fields;
}

async function memory(): Promise<Pick<SystemInfo, 'memory' | 'swap'>> {
  const text = await readText('/proc/meminfo');
  const info = text ? parseMeminfo(text) : null;
  const total = info?.get('MemTotal');
  const available = info?.get('MemAvailable');

  if (info && total !== undefined && available !== undefined) {
    const swapTotal = info.get('SwapTotal') ?? 0;
    const swapFree = info.get('SwapFree') ?? 0;
    return {
      memory: {
        totalBytes: total,
        usedBytes: total - available,
        availableBytes: available,
        approximate: false,
      },
      // A droplet ships with no swap by default; null says "none", not "unknown".
      swap: swapTotal > 0 ? { totalBytes: swapTotal, usedBytes: swapTotal - swapFree } : null,
    };
  }

  const totalBytes = os.totalmem();
  const availableBytes = os.freemem();
  return {
    memory: { totalBytes, usedBytes: totalBytes - availableBytes, availableBytes, approximate: true },
    swap: null,
  };
}

/**
 * The filesystems this router actually depends on: the root, the repo (apps,
 * builds, node_modules) and wherever the SQLite files live. On the droplet these
 * are usually one disk and collapse to one row; they are told apart by device
 * id, since two paths on one filesystem report identical statfs numbers.
 */
function probePaths(): string[] {
  const candidates = [
    '/',
    REPO_ROOT,
    path.dirname(process.env.AUTH_DB_PATH || path.join(REPO_ROOT, 'data', 'auth.db')),
    path.dirname(process.env.BICING_DB_PATH || path.join(REPO_ROOT, 'data', 'bicing.db')),
  ];
  return [...new Set(candidates.map((p) => path.resolve(REPO_ROOT, p)))];
}

async function volumes(): Promise<{ volumes: Volume[]; errors: string[] }> {
  const byDevice = new Map<number, Volume>();
  const errors: string[] = [];

  for (const target of probePaths()) {
    try {
      const { dev } = await fs.stat(target);
      const existing = byDevice.get(dev);
      if (existing) {
        existing.paths.push(target);
        continue;
      }

      const s = await fs.statfs(target);
      const totalBytes = s.blocks * s.bsize;
      const freeBytes = s.bfree * s.bsize;
      const availableBytes = s.bavail * s.bsize;
      byDevice.set(dev, {
        paths: [target],
        totalBytes,
        usedBytes: totalBytes - freeBytes,
        availableBytes,
        reservedBytes: freeBytes - availableBytes,
      });
    } catch (err) {
      // A data dir that does not exist yet is ordinary (bicing.db is created on
      // first save), so ENOENT is skipped silently; anything else is reported.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        errors.push(`${target}: ${(err as Error).message}`);
      }
    }
  }

  return { volumes: [...byDevice.values()], errors };
}

export async function systemInfo(): Promise<SystemInfo> {
  const cpus = os.cpus();
  const [name, mem, disk] = await Promise.all([osName(), memory(), volumes()]);
  const [one, five, fifteen] = os.loadavg();

  return {
    hostname: os.hostname(),
    os: name,
    kernel: os.release(),
    arch: os.arch(),
    cpu: {
      model: cpus[0]?.model.trim() || 'unknown',
      cores: os.availableParallelism(),
      // Some virtualised CPUs report 0; that is "unknown", not a 0 MHz chip.
      speedMHz: cpus[0]?.speed || null,
    },
    loadAverage: [one, five, fifteen],
    uptimeSeconds: os.uptime(),
    node: process.version,
    ...mem,
    volumes: disk.volumes,
    errors: disk.errors,
  };
}
