"""Live host metrics for the HUD dashboard: CPU, GPU, memory, disk, network.

Everything here is read locally with psutil (plus ``nvidia-smi`` when an NVIDIA
GPU is present). Nothing leaves the machine.
"""

from __future__ import annotations

import asyncio
import logging
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional

import psutil
from fastapi import APIRouter

logger = logging.getLogger(__name__)

system_router = APIRouter(prefix="/v1/system", tags=["system"])

_GB = 1024**3
_SERVER_STARTED = time.time()

_lock = threading.Lock()
_net_last: Optional[tuple[float, int, int]] = None
_gpu_cache: tuple[float, Optional[Dict[str, Any]]] = (0.0, None)
_GPU_TTL_SECONDS = 3.0

# cpu_percent(interval=None) reports usage since the previous call; prime it so
# the first request does not return a meaningless 0.0.
psutil.cpu_percent(interval=None)


def _query_gpu() -> Optional[Dict[str, Any]]:
    """Return NVIDIA GPU stats, cached briefly; None when unavailable."""
    global _gpu_cache
    now = time.time()
    cached_at, cached = _gpu_cache
    if now - cached_at < _GPU_TTL_SECONDS:
        return cached

    result: Optional[Dict[str, Any]] = None
    exe = shutil.which("nvidia-smi")
    if exe:
        try:
            flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
            out = subprocess.run(
                [
                    exe,
                    "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
                    "--format=csv,noheader,nounits",
                ],
                capture_output=True,
                text=True,
                timeout=3,
                creationflags=flags,
                check=False,
            )
            line = out.stdout.strip().splitlines()[0] if out.stdout.strip() else ""
            parts = [p.strip() for p in line.split(",")]
            if len(parts) == 5:
                result = {
                    "name": parts[0],
                    "percent": float(parts[1]),
                    "mem_used_gb": round(float(parts[2]) / 1024, 2),
                    "mem_total_gb": round(float(parts[3]) / 1024, 2),
                    "temp_c": float(parts[4]),
                }
        except (OSError, ValueError, subprocess.SubprocessError):
            logger.debug("nvidia-smi query failed", exc_info=True)

    _gpu_cache = (now, result)
    return result


def _network_rates() -> Dict[str, float]:
    """Return down/up throughput in Mbps since the previous call."""
    global _net_last
    counters = psutil.net_io_counters()
    now = time.time()
    down = up = 0.0
    if _net_last is not None:
        last_at, last_recv, last_sent = _net_last
        elapsed = now - last_at
        if elapsed > 0:
            down = max(0.0, (counters.bytes_recv - last_recv) * 8 / elapsed / 1e6)
            up = max(0.0, (counters.bytes_sent - last_sent) * 8 / elapsed / 1e6)
    _net_last = (now, counters.bytes_recv, counters.bytes_sent)
    return {"down_mbps": round(down, 2), "up_mbps": round(up, 2)}


def collect_metrics() -> Dict[str, Any]:
    """Snapshot the host. Blocking; call from a worker thread."""
    with _lock:
        memory = psutil.virtual_memory()
        disk = psutil.disk_usage(Path.home().anchor or "/")

        freq_ghz = 0.0
        try:
            freq = psutil.cpu_freq()
            if freq is not None:
                freq_ghz = round(freq.current / 1000, 2)
        except (OSError, NotImplementedError):
            pass

        battery = None
        try:
            sensor = psutil.sensors_battery()
            if sensor is not None:
                battery = {
                    "percent": round(sensor.percent),
                    "plugged": bool(sensor.power_plugged),
                }
        except (AttributeError, OSError, NotImplementedError):
            pass

        now = time.time()
        return {
            "timestamp": now,
            "cpu": {
                "percent": psutil.cpu_percent(interval=None),
                "freq_ghz": freq_ghz,
                "cores": psutil.cpu_count(logical=False) or 0,
                "threads": psutil.cpu_count(logical=True) or 0,
            },
            "memory": {
                "percent": memory.percent,
                "used_gb": round(memory.used / _GB, 1),
                "total_gb": round(memory.total / _GB, 1),
            },
            "disk": {
                "percent": disk.percent,
                "used_gb": round(disk.used / _GB),
                "total_gb": round(disk.total / _GB),
            },
            "gpu": _query_gpu(),
            "network": _network_rates(),
            "battery": battery,
            "processes": len(psutil.pids()),
            "uptime_s": round(now - psutil.boot_time()),
            "server_uptime_s": round(now - _SERVER_STARTED),
        }


@system_router.get("/metrics")
async def system_metrics() -> Dict[str, Any]:
    """Current CPU, GPU, memory, disk and network usage of this machine."""
    return await asyncio.to_thread(collect_metrics)


__all__ = ["collect_metrics", "system_router"]
