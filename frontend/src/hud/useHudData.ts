/** Polling hooks that feed the HUD panels with live data from the local server. */
import { useEffect, useRef, useState } from 'react';
import {
  apiFetch,
  fetchAvailableTools,
  fetchManagedAgents,
  fetchPendingApprovals,
  fetchTemplates,
  type AgentTemplate,
  type ManagedAgent,
} from '../lib/api';
import { listConnectors } from '../lib/connectors-api';

export interface SystemMetrics {
  timestamp: number;
  cpu: { percent: number; freq_ghz: number; cores: number; threads: number };
  memory: { percent: number; used_gb: number; total_gb: number };
  disk: { percent: number; used_gb: number; total_gb: number };
  gpu: { name: string; percent: number; mem_used_gb: number; mem_total_gb: number; temp_c: number } | null;
  network: { down_mbps: number; up_mbps: number };
  battery: { percent: number; plugged: boolean } | null;
  processes: number;
  uptime_s: number;
  server_uptime_s: number;
}

export interface MetricsHistory {
  cpu: number[];
  gpu: number[];
  ram: number[];
  net: number[];
  temp: number[];
}

export const METRICS_INTERVAL_MS = 2000;
export const HISTORY_POINTS = 90; // 3 minutes at one sample every 2 s

const emptyHistory = (): MetricsHistory => ({ cpu: [], gpu: [], ram: [], net: [], temp: [] });

export function useSystemMetrics() {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [history, setHistory] = useState<MetricsHistory>(emptyHistory);
  const [available, setAvailable] = useState<boolean | null>(null);
  const failures = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const push = (list: number[], value: number) => [...list, value].slice(-HISTORY_POINTS);

    const poll = async () => {
      // A hidden HUD does not need fresh gauges.
      if (document.hidden) return;
      try {
        const res = await apiFetch('/v1/system/metrics');
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as SystemMetrics;
        if (cancelled) return;
        failures.current = 0;
        setAvailable(true);
        setMetrics(data);
        setHistory((h) => ({
          cpu: push(h.cpu, data.cpu.percent),
          gpu: push(h.gpu, data.gpu?.percent ?? 0),
          ram: push(h.ram, data.memory.percent),
          net: push(h.net, data.network.down_mbps + data.network.up_mbps),
          temp: push(h.temp, data.gpu?.temp_c ?? 0),
        }));
      } catch {
        if (cancelled) return;
        failures.current += 1;
        if (failures.current >= 2) setAvailable(false);
      }
    };

    void poll();
    const timer = window.setInterval(poll, METRICS_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return { metrics, history, available };
}

export interface HudData {
  agents: ManagedAgent[];
  templates: AgentTemplate[];
  toolCount: number | null;
  connectorsLinked: number | null;
  connectorsTotal: number | null;
  approvals: number | null;
}

export function useHudData(): HudData {
  const [data, setData] = useState<HudData>({
    agents: [],
    templates: [],
    toolCount: null,
    connectorsLinked: null,
    connectorsTotal: null,
    approvals: null,
  });

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      if (document.hidden) return;
      const [agents, templates, tools, connectors, approvals] = await Promise.all([
        fetchManagedAgents().catch(() => null),
        fetchTemplates().catch(() => null),
        fetchAvailableTools().catch(() => null),
        listConnectors().catch(() => null),
        fetchPendingApprovals().catch(() => null),
      ]);
      if (cancelled) return;
      setData((prev) => ({
        agents: agents ?? prev.agents,
        templates: templates ?? prev.templates,
        toolCount: tools ? tools.length : prev.toolCount,
        connectorsLinked: connectors ? connectors.filter((c) => c.connected).length : prev.connectorsLinked,
        connectorsTotal: connectors ? connectors.length : prev.connectorsTotal,
        approvals: approvals ? approvals.length : prev.approvals,
      }));
    };
    void refresh();
    const timer = window.setInterval(refresh, 20000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return data;
}
