// 実行環境の値を読むだけの特権の読み取り。引数なしの readSystem 1 つだけ。
// 子プロセスは起こさず、読めない項目は null を返す。
import { readFileSync, statfsSync } from "node:fs";
import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";

// 契約の zod は、ここだけで閉じた形で書く（ビルドがこの部分を取り出すため）
export const privileged = definePrivilegedContracts({
  readSystem: {
    request: z.object({}),
    response: z.object({
      source: z.string(),
      capturedAt: z.number(),
      cpu: z.object({ totalPercent: z.number(), perCorePercent: z.array(z.number()) }).nullable(),
      load: z.tuple([z.number(), z.number(), z.number()]).nullable(),
      memory: z
        .object({
          totalBytes: z.number(),
          freeBytes: z.number(),
          availableBytes: z.number(),
          buffersBytes: z.number(),
          cachedBytes: z.number(),
          swapTotalBytes: z.number(),
          swapFreeBytes: z.number(),
        })
        .nullable(),
      uptimeSeconds: z.number().nullable(),
      disk: z.object({ totalBytes: z.number(), freeBytes: z.number(), availableBytes: z.number() }).nullable(),
    }),
  },
});

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** /proc/stat の cpu の行。先頭は全体、続きはコアごと */
function cpuTimes(): { busy: number; total: number }[] | null {
  const text = read("/proc/stat");
  if (!text) return null;
  const rows = text
    .split("\n")
    .filter((line) => /^cpu\d*\s/.test(line))
    .map((line) => {
      const v = line.trim().split(/\s+/).slice(1, 9).map(Number);
      const total = v.reduce((a, b) => a + b, 0);
      return { busy: total - (v[3] ?? 0) - (v[4] ?? 0), total };
    });
  return rows.length ? rows : null;
}

async function cpuUsage(): Promise<{ totalPercent: number; perCorePercent: number[] } | null> {
  const first = cpuTimes();
  if (!first) return null;
  await new Promise((resolve) => setTimeout(resolve, 250));
  const second = cpuTimes();
  if (!second || second.length !== first.length) return null;
  const percents = second.map((now, i) => {
    const before = first[i]!;
    const total = now.total - before.total;
    return total > 0 ? Math.min(100, Math.max(0, ((now.busy - before.busy) / total) * 100)) : 0;
  });
  return { totalPercent: percents[0] ?? 0, perCorePercent: percents.slice(1) };
}

function memory() {
  const text = read("/proc/meminfo");
  if (!text) return null;
  const kib = (key: string): number | null => {
    const m = text.match(new RegExp(`^${key}:\\s+(\\d+)`, "m"));
    return m ? Number(m[1]) * 1024 : null;
  };
  const totalBytes = kib("MemTotal");
  const freeBytes = kib("MemFree");
  const availableBytes = kib("MemAvailable");
  if (totalBytes === null || freeBytes === null || availableBytes === null) return null;
  return {
    totalBytes,
    freeBytes,
    availableBytes,
    buffersBytes: kib("Buffers") ?? 0,
    cachedBytes: kib("Cached") ?? 0,
    swapTotalBytes: kib("SwapTotal") ?? 0,
    swapFreeBytes: kib("SwapFree") ?? 0,
  };
}

function load(): [number, number, number] | null {
  const parts = read("/proc/loadavg")?.split(/\s+/).slice(0, 3).map(Number);
  if (!parts || parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return [parts[0]!, parts[1]!, parts[2]!];
}

function uptime(): number | null {
  const text = read("/proc/uptime");
  const seconds = text ? Number(text.split(/\s+/)[0]) : Number.NaN;
  return Number.isFinite(seconds) ? seconds : null;
}

function disk() {
  try {
    const s = statfsSync("/");
    if (!s.blocks) return null;
    return {
      totalBytes: s.blocks * s.bsize,
      freeBytes: s.bfree * s.bsize,
      availableBytes: s.bavail * s.bsize,
    };
  } catch {
    return null;
  }
}

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  async readSystem() {
    return {
      source: "実行環境（/proc と statfs）",
      capturedAt: Date.now(),
      cpu: await cpuUsage(),
      load: load(),
      memory: memory(),
      uptimeSeconds: uptime(),
      disk: disk(),
    };
  },
});
